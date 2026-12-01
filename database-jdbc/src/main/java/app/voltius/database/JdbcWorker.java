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

/** One local process and one JDBC connection per Voltius tab. No listening socket. */
public final class JdbcWorker {
  static final int MAX_ROWS = 500;
  static final int MAX_BYTES = 4 * 1024 * 1024;
  static final Gson JSON = new GsonBuilder().serializeNulls().create();

  static String field(JsonObject object, String key) {
    return object.has(key) && !object.get(key).isJsonNull() ? object.get(key).getAsString() : "";
  }

  static Connection connect(JsonObject request) throws Exception {
    String engine = field(request, "engine"), host = field(request, "host");
    int port = request.get("port").getAsInt();
    if (!host.matches("[A-Za-z0-9][A-Za-z0-9.:-]{0,252}") || port < 1 || port > 65535)
      throw new IllegalArgumentException("Invalid address");
    String database = field(request, "database");
    if (database.isBlank() || database.indexOf(0) >= 0)
      throw new IllegalArgumentException("Database required");
    Properties props = new Properties();
    props.setProperty("user", field(request, "user"));
    props.setProperty("password", field(request, "password"));
    String url;
    switch (engine) {
      case "postgresql" -> {
        url = networkUrl("postgresql", host, port, database);
        props.setProperty("sslmode", "verify-full");
        props.setProperty("sslfactory", "org.postgresql.ssl.DefaultJavaSSLFactory");
        props.setProperty("stringtype", "unspecified");
        props.setProperty("maxResultBuffer", "32M");
        props.setProperty("connectTimeout", "10");
      }
      case "mysql", "mariadb" -> {
        url = networkUrl("mariadb", host, port, database);
        props.setProperty("sslMode", "verify-full");
        props.setProperty("deferCertificateValidation", "false");
        props.setProperty("fallbackToSystemTrustStore", "true");
        props.setProperty("allowLocalInfile", "false");
        props.setProperty("connectTimeout", "10000");
      }
      case "sqlserver" -> {
        url = "jdbc:sqlserver://";
        props.setProperty("serverName", host);
        props.setProperty("portNumber", Integer.toString(port));
        props.setProperty("databaseName", database);
        props.setProperty("encrypt", "true");
        props.setProperty("trustServerCertificate", "false");
        props.setProperty("hostNameInCertificate", host);
        props.setProperty("loginTimeout", "10");
      }
      default -> throw new IllegalArgumentException("Unsupported engine");
    }
    DriverManager.setLoginTimeout(12);
    Path hosts = null, trust = null;
    try {
      String pem = field(request, "caPem");
      if (!pem.isBlank()) {
        if (pem.length() > 131072 || pem.contains("PRIVATE KEY"))
          throw new IllegalArgumentException("Expected public certificates");
        var certs = CertificateFactory.getInstance("X.509").generateCertificates(
            new ByteArrayInputStream(pem.getBytes(StandardCharsets.US_ASCII)));
        if (certs.isEmpty())
          throw new IllegalArgumentException("No certificates");
        KeyStore store = KeyStore.getInstance("PKCS12");
        store.load(null, null);
        int i = 0;
        for (var cert : certs) store.setCertificateEntry("anchor-" + (++i), cert);
        trust = Files.createTempFile("voltius-ca-", ".p12");
        try (var out = Files.newOutputStream(trust)) {
          store.store(out, "changeit".toCharArray());
        }
        System.setProperty("javax.net.ssl.trustStore", trust.toString());
        System.setProperty("javax.net.ssl.trustStorePassword", "changeit");
        System.setProperty("javax.net.ssl.trustStoreType", "PKCS12");
      }
      if (request.has("tunnel") && request.get("tunnel").getAsBoolean()) {
        if (host.matches("[0-9.]+") || host.contains(":"))
          throw new IllegalArgumentException("Use the database DNS name through SSH");
        hosts = Files.createTempFile("voltius-db-", ".hosts");
        Files.writeString(hosts, "127.0.0.1 localhost " + host + "\n");
        // Only this JVM resolves the certified database name to the forwarded port.
        System.setProperty("jdk.net.hosts.file", hosts.toString());
      }
      return DriverManager.getConnection(url, props);
    } finally {
      props.clear();
      if (hosts != null)
        Files.deleteIfExists(hosts);
      if (trust != null)
        Files.deleteIfExists(trust);
    }
  }

  private static String networkUrl(String protocol, String host, int port, String database)
      throws Exception {
    if (database.contains("/") || database.contains(";") || database.contains("\\"))
      throw new IllegalArgumentException("Unsupported database name");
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

  static JsonObject result(ResultSet rs, int[] budget) throws Exception {
    ResultSetMetaData meta = rs.getMetaData();
    int count = meta.getColumnCount();
    JsonArray columns = new JsonArray(), rows = new JsonArray();
    if (count > 2048)
      throw new SQLException("Too many result columns");
    for (int c = 1; c <= count; c++) columns.add(meta.getColumnLabel(c));
    boolean truncated = false;
    while (rs.next()) {
      if (rows.size() == MAX_ROWS) {
        truncated = true;
        break;
      }
      JsonArray row = new JsonArray();
      for (int c = 1; c <= count; c++) {
        JsonObject cell = readCell(rs, c, meta.getColumnType(c), budget[0]);
        budget[0] -= cell.toString().getBytes(StandardCharsets.UTF_8).length + 1;
        if (budget[0] < 0)
          throw new SQLException("Result exceeds the display budget");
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

  static JsonArray query(Connection db, JsonObject request) throws Exception {
    String sql = field(request, "sql");
    if (sql.isBlank() || sql.length() > 1024 * 1024)
      throw new SQLException("Invalid SQL length");
    JsonArray sets = new JsonArray();
    JsonArray parameters = request.getAsJsonArray("parameters");
    try (Statement stmt = parameters.isEmpty() ? db.createStatement() : db.prepareStatement(sql)) {
      stmt.setQueryTimeout(60);
      // Some drivers implement setMaxRows with SET ROWCOUNT, which also truncates writes.
      // Limit preview rows in result() while leaving SQL execution semantics intact.
      stmt.setFetchSize(100);
      int i = 0;
      for (JsonElement arg : parameters) {
        PreparedStatement bound = (PreparedStatement) stmt;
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
      boolean rows = stmt instanceof PreparedStatement bound ? bound.execute() : stmt.execute(sql);
      int[] budget = {MAX_BYTES};
      while (true) {
        if (rows) {
          try (ResultSet rs = stmt.getResultSet()) {
            sets.add(result(rs, budget));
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

  public static void main(String[] args) throws Exception {
    BufferedReader in =
        new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
    PrintWriter out = new PrintWriter(new OutputStreamWriter(System.out, StandardCharsets.UTF_8));
    String first = in.readLine();
    if (first == null)
      return;
    Connection db;
    try {
      db = connect(JsonParser.parseString(first).getAsJsonObject());
    } catch (Exception e) {
      // Driver login diagnostics can include connection strings. Only expose SQL state.
      String state = e instanceof SQLException ex ? ex.getSQLState() : "";
      send(out, "error",
          new JsonPrimitive(
              "Connection failed. Check host, credentials, driver and TLS trust. SQL state "
              + Objects.toString(state, "")));
      return;
    }
    try (db) {
      send(out, "ok", JsonNull.INSTANCE);
      for (String line; (line = in.readLine()) != null;) {
        try {
          send(out, "ok", perform(db, JsonParser.parseString(line).getAsJsonObject()));
        } catch (Exception e) {
          send(out, "error",
              new JsonPrimitive(Objects.toString(e.getMessage(), "Database operation failed")));
        }
      }
    }
  }
}
