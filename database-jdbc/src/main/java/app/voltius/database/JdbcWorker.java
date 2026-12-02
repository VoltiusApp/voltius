package app.voltius.database;

import com.google.gson.*;
import java.io.*;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.KeyStore;
import java.security.cert.CertificateFactory;
import java.sql.*;
import java.util.*;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.atomic.AtomicReference;

/** One local process and one JDBC connection per Voltius tab. No listening socket. */
public final class JdbcWorker {
  static final int DEFAULT_ROWS = 500, MAX_ROWS = 10_000;
  /** Largest single value, also the per-row export budget. */
  static final int MAX_BYTES = 4 * 1024 * 1024;
  /** Largest result payload per request. Voltius reads at most 16 MiB per reply line. */
  static final int MAX_RESULT_BYTES = 12 * 1024 * 1024;
  // Budgets count the bytes Gson writes, so HTML escaping (6 bytes for '<') must stay off.
  static final Gson JSON = new GsonBuilder().serializeNulls().disableHtmlEscaping().create();

  static String field(JsonObject object, String key) {
    return object.has(key) && !object.get(key).isJsonNull() ? object.get(key).getAsString() : "";
  }

  /** Only a JSON true counts; a missing value or a string never enables an option. */
  static boolean flag(JsonObject object, String key) {
    return new JsonPrimitive(true).equals(object.get(key));
  }

  static int bounded(JsonObject object, String key, int fallback, int min, int max) {
    if (!object.has(key) || object.get(key).isJsonNull())
      return fallback;
    return Math.max(min, Math.min(max, object.get(key).getAsInt()));
  }

  // Only messages constructed here may be included verbatim in a login error.
  static final class ProfileError extends Exception {
    ProfileError(String message) { super(message); }
  }

  /** "verify-full", "require" (encrypted, unverified) or "disable". */
  static String tlsMode(JsonObject request) throws ProfileError {
    String mode = field(request, "tlsMode");
    // A missing value (legacy profile) or a string is never a TLS opt-out.
    if (mode.isEmpty())
      return flag(request, "disableTls") ? "disable" : "verify-full";
    if (!List.of("verify-full", "require", "disable").contains(mode))
      throw new ProfileError("Choose a valid TLS mode.");
    return mode;
  }

  /** Reported to the server; printable ASCII without MariaDB attribute separators. */
  static String applicationName(JsonObject request) {
    String name = field(request, "applicationName").replaceAll("[^ -~]|[,:]", "").strip();
    return name.isEmpty() ? "Voltius" : name;
  }

  static Connection connect(JsonObject request) throws Exception {
    String engine = field(request, "engine"), host = field(request, "host");
    int port = request.get("port").getAsInt();
    boolean tunnel = flag(request, "tunnel");
    String tls = tlsMode(request);
    boolean verifyTls = tls.equals("verify-full");
    if (port < 1 || port > 65535)
      throw new ProfileError(tunnel ? "The SSH tunnel returned an invalid local port."
          : "Enter a database port between 1 and 65535.");
    if (!validHost(host))
      throw new ProfileError("Enter a server name or IP address and specify the port separately.");
    String certifiedName = field(request, "tlsServerName");
    String peer = verifyTls && tunnel && !certifiedName.isBlank() ? certifiedName : host;
    if (!validHost(peer))
      throw new ProfileError("Enter a valid server name from the database TLS certificate.");
    boolean numeric = peer.contains(":") || peer.matches("[0-9.]+");
    if (verifyTls && tunnel && numeric && !peer.equals("127.0.0.1") && !engine.equals("sqlserver"))
      throw new ProfileError("For this SSH target, enter the database certificate's DNS name under TLS server name.");
    // The local TCP endpoint and the verified TLS identity can differ on an SSH route.
    String jdbcHost = tunnel && (!verifyTls || engine.equals("sqlserver")) ? "127.0.0.1" : peer;
    String database = field(request, "database");
    if (database.isBlank() || database.indexOf(0) >= 0)
      throw new ProfileError("Enter a database name.");
    int timeout = bounded(request, "connectTimeout", 10, 1, 120);
    boolean readOnly = flag(request, "readOnly");
    ClientTls.Identity identity =
        ClientTls.identity(field(request, "clientCertPem"), field(request, "clientKeyPem"));
    if (identity != null && tls.equals("disable"))
      throw new ProfileError("Client certificates require TLS.");
    if (identity != null && engine.equals("sqlserver"))
      throw new ProfileError("SQL Server connections do not support client certificates.");
    Properties props = new Properties();
    props.setProperty("user", field(request, "user"));
    props.setProperty("password", field(request, "password"));
    String url = driverUrl(props, engine, jdbcHost, port, database, tls, peer, timeout,
        applicationName(request), readOnly);
    DriverManager.setLoginTimeout(timeout + 2);
    String caPem = verifyTls ? field(request, "caPem") : "";
    KeyStore anchors = trustAnchors(caPem);
    Path hosts = null, trust = null;
    try {
      switch (engine) {
        case "postgresql" -> {
          if (!tls.equals("disable")) {
            PgSslFactory.context = ClientTls.context(identity, anchors, verifyTls);
            props.setProperty("sslfactory", PgSslFactory.class.getName());
          }
        }
        case "mysql", "mariadb" -> {
          // Kept in memory, not in temp files: cancel (KILL QUERY) opens a second login later
          // that rebuilds TLS from these options.
          if (anchors != null)
            props.setProperty("serverSslCert", caPem.substring(caPem.indexOf("-----BEGIN")));
          if (identity != null) {
            props.setProperty("keyStore", ClientTls.memoryUrl(identity));
            props.setProperty("keyStorePassword", new String(identity.password()));
            props.setProperty("keyStoreType", "PKCS12");
          }
        }
        default -> {
          if (anchors != null)
            trust = useTrustStore(anchors);
        }
      }
      if (verifyTls && tunnel && !numeric && !engine.equals("sqlserver")) {
        hosts = Files.createTempFile("voltius-db-", ".hosts");
        Files.writeString(hosts, "127.0.0.1 " + peer + "\n");
        // Only this JVM resolves the certified database name to the forwarded port.
        System.setProperty("jdk.net.hosts.file", hosts.toString());
      }
      Connection db = DriverManager.getConnection(url, props);
      try {
        prepareSession(db, engine, readOnly, field(request, "defaultSchema"));
        return db;
      } catch (Exception e) {
        try {
          db.close();
        } catch (SQLException closing) {
          e.addSuppressed(closing);
        }
        throw e;
      }
    } finally {
      props.clear();
      if (hosts != null)
        Files.deleteIfExists(hosts);
      if (trust != null)
        Files.deleteIfExists(trust);
    }
  }

  /** Fills driver properties for the engine and returns the JDBC URL. */
  static String driverUrl(Properties props, String engine, String host, int port, String database,
      String tls, String peer, int timeout, String application, boolean readOnly) throws Exception {
    switch (engine) {
      case "postgresql" -> {
        props.setProperty("sslmode", tls);
        props.setProperty("stringtype", "unspecified");
        props.setProperty("maxResultBuffer", "32M");
        props.setProperty("connectTimeout", Integer.toString(timeout));
        props.setProperty("loginTimeout", Integer.toString(timeout));
        props.setProperty("ApplicationName", application);
        // "always" makes a read-only session apply in auto-commit mode too.
        props.setProperty("readOnly", Boolean.toString(readOnly));
        props.setProperty("readOnlyMode", "always");
        return networkUrl("postgresql", host, port, database);
      }
      case "mysql", "mariadb" -> {
        props.setProperty("sslMode", tls.equals("require") ? "trust" : tls);
        props.setProperty("deferCertificateValidation", "false");
        props.setProperty("fallbackToSystemTrustStore", "true");
        props.setProperty("allowLocalInfile", "false");
        props.setProperty("connectTimeout", Integer.toString(timeout * 1000));
        props.setProperty("connectionAttributes", "program_name:" + application);
        return networkUrl("mariadb", host, port, database);
      }
      case "sqlserver" -> {
        props.setProperty("serverName", host);
        props.setProperty("portNumber", Integer.toString(port));
        props.setProperty("databaseName", database);
        props.setProperty("encrypt", Boolean.toString(!tls.equals("disable")));
        props.setProperty("trustServerCertificate", Boolean.toString(tls.equals("require")));
        if (tls.equals("verify-full"))
          props.setProperty("hostNameInCertificate", peer);
        props.setProperty("loginTimeout", Integer.toString(timeout));
        props.setProperty("applicationName", application);
        return "jdbc:sqlserver://";
      }
      default -> throw new ProfileError("Unsupported database system.");
    }
  }

  /** Trust anchors from the selected CA PEM, or null to use the JVM trust store. */
  static KeyStore trustAnchors(String pem) throws Exception {
    if (pem.isBlank())
      return null;
    if (pem.length() > 131072 || pem.contains("PRIVATE KEY") || !pem.contains("-----BEGIN"))
      throw new ProfileError("Select a public PEM certificate file.");
    var certs = CertificateFactory.getInstance("X.509").generateCertificates(
        new ByteArrayInputStream(pem.getBytes(StandardCharsets.US_ASCII)));
    if (certs.isEmpty())
      throw new ProfileError("No public certificate was found in the PEM file.");
    KeyStore store = KeyStore.getInstance("PKCS12");
    store.load(null, null);
    int i = 0;
    for (var cert : certs) store.setCertificateEntry("anchor-" + (++i), cert);
    return store;
  }

  /** Points the JVM trust store at the anchors (SQL Server). Returns the temp file to delete. */
  static Path useTrustStore(KeyStore anchors) throws Exception {
    Path trust = Files.createTempFile("voltius-ca-", ".p12");
    try (var out = Files.newOutputStream(trust)) {
      anchors.store(out, "changeit".toCharArray());
    }
    System.setProperty("javax.net.ssl.trustStore", trust.toString());
    System.setProperty("javax.net.ssl.trustStorePassword", "changeit");
    System.setProperty("javax.net.ssl.trustStoreType", "PKCS12");
    return trust;
  }

  /** Session settings applied once after login, before any user SQL. */
  static void prepareSession(Connection db, String engine, boolean readOnly, String schema)
      throws SQLException {
    // MariaDB/MySQL send SET SESSION TRANSACTION READ ONLY. SQL Server treats it as a hint;
    // Voltius reports such sessions as read-only so the UI guard applies there.
    if (readOnly)
      db.setReadOnly(true);
    if (engine.equals("postgresql") && !schema.isBlank()) {
      try (PreparedStatement put = db.prepareStatement("SELECT set_config('search_path', "
               + "concat_ws(', ', quote_ident(?), nullif(current_setting('search_path'), '')), false)")) {
        put.setString(1, schema);
        put.execute();
      }
    }
  }

  static JsonObject serverInfo(Connection db) {
    String version;
    try {
      var meta = db.getMetaData();
      version = (meta.getDatabaseProductName() + " " + meta.getDatabaseProductVersion()).strip();
    } catch (SQLException e) {
      // The version is informational; a working connection must not fail over it.
      version = "";
    }
    JsonObject info = new JsonObject();
    info.addProperty("version", version.length() > 200 ? version.substring(0, 200) : version);
    return info;
  }

  private static boolean validHost(String name) {
    return name.matches("[A-Za-z0-9][A-Za-z0-9.-]{0,252}")
        || (name.contains(":") && name.matches("[A-Fa-f0-9:]{2,45}"));
  }

  private static String networkUrl(String protocol, String host, int port, String database)
      throws Exception {
    if (database.contains("/") || database.contains(";") || database.contains("\\"))
      throw new ProfileError("The database name contains an unsupported character.");
    // Encode path input independently of JDBC attributes. Credentials travel only as properties.
    return "jdbc:"
        + new URI(protocol, null, host, port, "/" + database, null, null).toASCIIString();
  }

  static JsonObject cell(String type, String value) {
    JsonObject cell = new JsonObject();
    cell.addProperty("type", type);
    if (value != null)
      cell.addProperty("value", value);
    return cell;
  }

  static JsonObject readCell(ResultSet rs, int index, int type, int remaining) throws Exception {
    if (remaining < 64)
      throw new SQLException("Result exceeds the display budget");
    boolean binary = switch (type) {
      case Types.BINARY, Types.VARBINARY, Types.LONGVARBINARY, Types.BLOB -> true;
      default -> false;
    };
    if (binary) {
      try (InputStream input = rs.getBinaryStream(index)) {
        if (input == null)
          return cell("null", null);
        int limit = Math.min(remaining / 4 * 3, MAX_BYTES / 2);
        byte[] bytes = input.readNBytes(limit + 1);
        if (bytes.length > limit)
          throw new SQLException("Binary value exceeds the display budget");
        return cell("blob", Base64.getEncoder().encodeToString(bytes));
      }
    }
    String text;
    if (type == Types.CLOB || type == Types.NCLOB || type == Types.LONGVARCHAR
        || type == Types.LONGNVARCHAR) {
      try (Reader reader = rs.getCharacterStream(index)) {
        if (reader == null)
          return cell("null", null);
        StringBuilder buf = new StringBuilder();
        char[] block = new char[4096];
        int n;
        while ((n = reader.read(block)) != -1) {
          if (buf.length() + n > remaining / 2)
            throw new SQLException("Text exceeds the display budget");
          buf.append(block, 0, n);
        }
        text = buf.toString();
      }
    } else {
      text = rs.getString(index);
    }
    if (text == null)
      return cell("null", null);
    if (text.length() > remaining / 2)
      throw new SQLException("Text exceeds the display budget");
    String tag = switch (type) {
      case Types.INTEGER, Types.SMALLINT, Types.BIGINT, Types.TINYINT -> "integer";
      default -> "text"; // Preserve decimals, exact timestamps and vendor-specific representations.
    };
    return cell(tag, text);
  }

  static JsonObject result(ResultSet rs, int[] budget, int maxRows) throws Exception {
    ResultSetMetaData meta = rs.getMetaData();
    int count = meta.getColumnCount();
    JsonArray columns = new JsonArray(), rows = new JsonArray();
    if (count > 2048)
      throw new SQLException("Too many result columns");
    for (int c = 1; c <= count; c++) {
      String label = meta.getColumnLabel(c);
      budget[0] -= label.getBytes(StandardCharsets.UTF_8).length + 3;
      columns.add(label);
    }
    boolean truncated = false;
    while (rs.next()) {
      if (rows.size() == maxRows) {
        truncated = true;
        break;
      }
      JsonArray row = new JsonArray();
      for (int c = 1; c <= count; c++) {
        JsonObject cell = readCell(rs, c, meta.getColumnType(c), budget[0]);
        budget[0] -= cell.toString().getBytes(StandardCharsets.UTF_8).length + 1;
        if (budget[0] < 0)
          throw new SQLException("Result exceeds the display budget. Select fewer rows or smaller columns.");
        row.add(cell);
      }
      rows.add(row);
    }
    JsonObject out = new JsonObject();
    out.add("columns", columns);
    out.add("rows", rows);
    out.add("affected", JsonNull.INSTANCE);
    out.addProperty("truncated", truncated);
    return out;
  }

  /** Request whose statement is executing, so a cancel line can reach it. */
  record Running(long seq, Statement statement) {}

  static final AtomicReference<Running> RUNNING = new AtomicReference<>();
  /** Latest request a cancel line named; covers a cancel that arrives before execution. */
  static volatile long cancelled;

  static long sequence(JsonObject request) {
    try {
      return request.has("seq") ? request.get("seq").getAsLong() : 0;
    } catch (RuntimeException e) {
      return 0;
    }
  }

  /** Registers the statement of request `seq`. Fails if that request was already cancelled. */
  static void track(long seq, Statement statement) throws SQLException {
    if (seq <= 0)
      return;
    RUNNING.set(new Running(seq, statement));
    if (cancelled == seq)
      throw new SQLException("Query cancelled", "57014");
  }

  /** Called on the reader thread. Finished or later requests are not affected. */
  static void cancel(long seq) {
    cancelled = seq;
    Running running = RUNNING.get();
    if (running == null || running.seq() != seq)
      return;
    try {
      running.statement().cancel();
    } catch (SQLException ignored) {
      // Cancel lines are never answered; the running request reports its own outcome.
    }
  }

  static void bind(PreparedStatement bound, JsonArray parameters) throws Exception {
    int i = 0;
    for (JsonElement arg : parameters) {
      JsonObject cell = arg.getAsJsonObject();
      String s = field(cell, "value");
      switch (field(cell, "type")) {
        case "null" -> bound.setObject(++i, null);
        case "integer" -> {
          java.math.BigInteger n = new java.math.BigInteger(s);
          if (n.bitLength() <= 63)
            bound.setLong(++i, n.longValueExact());
          else
            bound.setBigDecimal(++i, new java.math.BigDecimal(n));
        }
        case "real" -> bound.setDouble(++i, Double.parseDouble(s));
        case "text" -> bound.setString(++i, s);
        case "blob" -> bound.setBytes(++i, Base64.getDecoder().decode(s));
        default -> throw new SQLException("Invalid parameter type");
      }
    }
  }

  static JsonArray query(Connection db, JsonObject request) throws Exception {
    String sql = field(request, "sql");
    if (sql.isBlank() || sql.length() > 1024 * 1024)
      throw new SQLException("Invalid SQL length");
    int maxRows = bounded(request, "maxRows", DEFAULT_ROWS, 1, MAX_ROWS);
    int[] budget = {bounded(request, "maxBytes", MAX_BYTES, 1024, MAX_RESULT_BYTES)};
    JsonArray sets = new JsonArray();
    JsonArray parameters = request.getAsJsonArray("parameters");
    try (Statement stmt = parameters.isEmpty() ? db.createStatement() : db.prepareStatement(sql)) {
      try {
        track(sequence(request), stmt);
        stmt.setQueryTimeout(60);
        // Some drivers implement setMaxRows with SET ROWCOUNT, which also truncates writes.
        // Limit preview rows in result() while leaving SQL execution semantics intact.
        stmt.setFetchSize(100);
        if (stmt instanceof PreparedStatement bound)
          bind(bound, parameters);
        boolean rows = stmt instanceof PreparedStatement bound ? bound.execute() : stmt.execute(sql);
        while (true) {
          if (rows) {
            try (ResultSet rs = stmt.getResultSet()) {
              sets.add(result(rs, budget, maxRows));
            }
          } else {
            long affected = stmt.getLargeUpdateCount();
            if (affected == -1)
              break;
            JsonObject update = new JsonObject();
            update.add("columns", new JsonArray());
            update.add("rows", new JsonArray());
            update.addProperty("affected", affected);
            update.addProperty("truncated", false);
            sets.add(update);
          }
          rows = stmt.getMoreResults();
          if (sets.size() >= 32 && (rows || stmt.getLargeUpdateCount() != -1))
            throw new SQLException("Too many result sets");
        }
      } finally {
        RUNNING.set(null);
      }
    }
    return sets;
  }

  // SQL typed in the editor can open a transaction independently of JDBC's auto-commit flag.
  static boolean transactionActive(Connection db) throws SQLException {
    if (!db.getAutoCommit())
      return true;
    if (db instanceof org.postgresql.core.BaseConnection pg)
      return pg.getTransactionState() != org.postgresql.core.TransactionState.IDLE;
    if (db instanceof org.mariadb.jdbc.Connection maria)
      return (maria.getContext().getServerStatus()
                 & org.mariadb.jdbc.util.constants.ServerStatus.IN_TRANSACTION)
          != 0;
    try (Statement probe = db.createStatement();
        ResultSet result = probe.executeQuery("SELECT @@TRANCOUNT")) {
      return !result.next() || result.getInt(1) != 0;
    }
  }

  static String csvText(String value) {
    String s = value.stripLeading();
    boolean formula = (!s.isEmpty() && "=+-@".indexOf(s.charAt(0)) >= 0)
        || (!value.isEmpty() && "\t\r\n".indexOf(value.charAt(0)) >= 0);
    return "\"" + (formula ? "'" : "") + value.replace("\"", "\"\"") + "\"";
  }

  static JsonElement exportTable(Connection db, JsonObject request) throws Exception {
    String quote = db.getMetaData().getIdentifierQuoteString().trim();
    if (quote.isEmpty())
      throw new SQLException("Driver cannot quote identifiers");
    String schema = field(request, "schema"), table = field(request, "table");
    String target = quote + schema.replace(quote, quote + quote) + quote + "." + quote
        + table.replace(quote, quote + quote) + quote;
    boolean csv = field(request, "format").equals("csv");
    // PostgreSQL uses a server cursor with a positive fetch size inside a transaction.
    boolean ownTransaction =
        db instanceof org.postgresql.core.BaseConnection && !transactionActive(db);
    if (ownTransaction)
      db.setAutoCommit(false);
    long count = 0;
    try (var writer = Files.newBufferedWriter(Path.of(field(request, "path")),
             StandardCharsets.UTF_8, StandardOpenOption.WRITE, StandardOpenOption.TRUNCATE_EXISTING,
             LinkOption.NOFOLLOW_LINKS);
        Statement stmt =
            db.createStatement(ResultSet.TYPE_FORWARD_ONLY, ResultSet.CONCUR_READ_ONLY)) {
      stmt.setFetchSize(100);
      track(sequence(request), stmt);
      try (ResultSet rows = stmt.executeQuery("SELECT * FROM " + target)) {
        var meta = rows.getMetaData();
        int n = meta.getColumnCount();
        var columns = new JsonArray();
        var names = new StringJoiner(",");
        for (int i = 1; i <= n; i++) {
          columns.add(meta.getColumnLabel(i));
          names.add(csvText(meta.getColumnLabel(i)));
        }
        var header = new JsonObject();
        header.add("columns", columns);
        writer.write(csv ? names + "\r\n" : JSON.toJson(header) + "\n");
        while (rows.next()) {
          var cells = new JsonArray();
          var fields = new StringJoiner(",");
          int remaining = MAX_BYTES;
          for (int i = 1; i <= n; i++) {
            var c = readCell(rows, i, meta.getColumnType(i), remaining);
            remaining -= c.toString().getBytes(StandardCharsets.UTF_8).length + 1;
            if (remaining < 0)
              throw new SQLException("Export row exceeds 4 MiB");
            if (!csv) {
              cells.add(c);
              continue;
            }
            String value = field(c, "value");
            fields.add(switch (field(c, "type")) {
              case "null" -> "";
              case "integer", "real" -> value;
              case "blob" -> csvText(HexFormat.of().formatHex(Base64.getDecoder().decode(value)));
              default -> csvText(value);
            });
          }
          writer.write(csv ? fields + "\r\n" : JSON.toJson(cells) + "\n");
          count++;
        }
      }
    } finally {
      RUNNING.set(null);
      if (ownTransaction) {
        db.rollback();
        db.setAutoCommit(true);
      }
    }
    return new JsonPrimitive(count);
  }

  static JsonElement perform(Connection db, JsonObject request) throws Exception {
    switch (field(request, "op")) {
      case "query":
        return query(db, request);
      case "export":
        return exportTable(db, request);
      case "begin":
        if (transactionActive(db))
          throw new SQLException("Transaction already open");
        db.setAutoCommit(false);
        break;
      case "commit":
        db.commit();
        db.setAutoCommit(true);
        break;
      case "rollback":
        db.rollback();
        db.setAutoCommit(true);
        break;
      default:
        throw new SQLException("Unknown operation");
    }
    return JsonNull.INSTANCE;
  }

  static void send(PrintWriter out, String key, JsonElement value) {
    JsonObject reply = new JsonObject();
    reply.add(key, value);
    out.println(JSON.toJson(reply));
    out.flush();
  }

  static String connectionError(Exception failure, boolean tunnel) {
    return connectionError(failure, tunnel, false);
  }

  static String connectionError(Exception failure, boolean tunnel, boolean clientCertificate) {
    String state = "";
    int code = 0;
    boolean auth = false, missingDb = false, invalidCert = false, wrongName = false, trust = false,
        serverWithoutTls = false, tls = false, dns = false, timeout = false, refused = false, interrupted = false;
    Set<Throwable> seen = Collections.newSetFromMap(new IdentityHashMap<>());
    for (Throwable cause = failure; cause != null && seen.add(cause); cause = cause.getCause()) {
      if (cause instanceof ProfileError) return "Connection failed. " + cause.getMessage();
      String msg = Objects.toString(cause.getMessage(), "").toLowerCase(Locale.ROOT);
      if (cause instanceof SQLException sql) {
        String sqlState = sql.getSQLState();
        if (state.isEmpty() && sqlState != null && sqlState.matches("[A-Z0-9]{5}"))
          state = sqlState;
        if (code == 0) code = sql.getErrorCode();
        auth |= (sqlState != null && sqlState.startsWith("28"))
            || sql.getErrorCode() == 18456 || sql.getErrorCode() == 1045;
        missingDb |= "3D000".equals(sqlState) || sql.getErrorCode() == 1049 || sql.getErrorCode() == 4060;
      }
      wrongName |= msg.contains("hostname") && (msg.contains("verif") || msg.contains("match"))
          || msg.contains("no subject alternative") || msg.contains("no name matching")
          || msg.contains("failed to validate the server name") || msg.contains("doesn't correspond");
      invalidCert |= cause instanceof java.security.cert.CertificateExpiredException
          || cause instanceof java.security.cert.CertificateNotYetValidException;
      trust |= cause instanceof java.security.cert.CertPathValidatorException
          || cause instanceof java.security.cert.CertPathBuilderException
          || msg.contains("pkix path") || msg.contains("unable to find valid certification path");
      // PostgreSQL / MariaDB when the server has no TLS configured at all.
      serverWithoutTls |= msg.contains("does not support ssl") || msg.contains("ssl not enabled in the server");
      tls |= cause instanceof javax.net.ssl.SSLException || msg.contains("does not support ssl")
          || msg.contains("ssl is required") || msg.contains("tls handshake");
      dns |= cause instanceof java.net.UnknownHostException;
      timeout |= cause instanceof java.net.SocketTimeoutException || cause instanceof SQLTimeoutException
          || msg.contains("timed out");
      refused |= cause instanceof java.net.ConnectException || msg.contains("connection refused");
      interrupted |= cause instanceof EOFException || cause instanceof java.net.SocketException;
    }
    String reason;
    if (wrongName) reason = tunnel ? "The database certificate does not match the TLS server name. Enter the certified name for this SSH route."
        : "The certificate does not match the database server name.";
    else if (invalidCert) reason = "The database certificate has expired or is not yet valid.";
    else if (trust) reason = "The database certificate is not trusted. Select its public CA certificate in Transport.";
    else if (serverWithoutTls) reason = "The database server does not offer TLS. If the connection runs over a trusted network or an SSH route, choose \"No TLS\" in Transport.";
    else if (tls && clientCertificate) reason = "The TLS handshake failed. Check the client certificate and key, TLS support and the database certificate.";
    else if (tls) reason = "The verified TLS handshake failed. Check TLS support and the database certificate.";
    else if (failure instanceof java.security.cert.CertificateException) reason = "The selected PEM file does not contain a readable certificate.";
    else if (missingDb) reason = "The requested database does not exist or this login cannot open it.";
    else if (auth) reason = "The database server rejected the database login. Check its user, password and authentication method.";
    else if (dns) reason = "The database host name could not be resolved.";
    else if (tunnel && (timeout || refused || interrupted || state.startsWith("08")))
      reason = "The database did not complete the connection through SSH. Check forwarding and the database address and port as seen by the SSH host.";
    else if (refused) reason = "The database host refused the TCP connection. Check the listening address and port.";
    else if (timeout) reason = "The connection timed out. Check the database address, port and network access.";
    else if (interrupted) reason = "The database connection closed during login.";
    else reason = "The database driver could not complete the connection.";
    return "Connection failed. " + reason + (state.isEmpty() ? "" : " SQL state " + state + ".")
        + (code == 0 ? "" : " Driver code " + code + ".");
  }

  /** Marks the end of the request stream for the executor loop. */
  static final JsonObject END = new JsonObject();

  static boolean isCancel(JsonElement request) {
    try {
      return request.isJsonObject() && "cancel".equals(field(request.getAsJsonObject(), "op"));
    } catch (RuntimeException malformed) {
      return false; // Queued and answered with an error, keeping replies aligned.
    }
  }

  /**
   * Reads request lines on a separate thread so a cancel line reaches the statement that is
   * executing. Cancel lines are handled here and never answered; every other line is queued
   * and answered in order, keeping replies aligned with requests.
   */
  static void readRequests(BufferedReader in, BlockingQueue<JsonElement> queue) {
    try {
      for (String line; (line = in.readLine()) != null;) {
        JsonElement request;
        try {
          request = JsonParser.parseString(line);
        } catch (JsonParseException e) {
          request = JsonNull.INSTANCE; // Answered with an error by the executor.
        }
        if (isCancel(request))
          cancel(sequence(request.getAsJsonObject()));
        else
          queue.add(request);
      }
    } catch (IOException e) {
      // A broken pipe ends the session like end of input.
    } finally {
      queue.add(END);
    }
  }

  public static void main(String[] args) throws Exception {
    BufferedReader in =
        new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
    PrintWriter out = new PrintWriter(new OutputStreamWriter(System.out, StandardCharsets.UTF_8));
    String first = in.readLine();
    if (first == null)
      return;
    Connection db;
    boolean tunnel = false, clientCertificate = false;
    try {
      JsonObject profile = JsonParser.parseString(first).getAsJsonObject();
      tunnel = flag(profile, "tunnel");
      clientCertificate = !field(profile, "clientCertPem").isBlank();
      db = connect(profile);
    } catch (Exception e) {
      send(out, "error", new JsonPrimitive(connectionError(e, tunnel, clientCertificate)));
      return;
    }
    try (db) {
      send(out, "ok", serverInfo(db));
      BlockingQueue<JsonElement> queue = new LinkedBlockingQueue<>();
      Thread reader = new Thread(() -> readRequests(in, queue), "voltius-requests");
      reader.setDaemon(true);
      reader.start();
      for (JsonElement next; (next = queue.take()) != END;) {
        try {
          if (!next.isJsonObject())
            throw new SQLException("Invalid request");
          send(out, "ok", perform(db, next.getAsJsonObject()));
        } catch (Exception e) {
          send(out, "error",
              new JsonPrimitive(Objects.toString(e.getMessage(), "Database operation failed")));
        }
      }
    }
  }
}
