package app.voltius.database;

import com.google.gson.*;
import java.sql.*;
import java.util.Objects;

/** Run against a disposable database provided by the integration workflow. */
public final class DriverCheck {
  static JsonArray query(Connection db, String sql, JsonObject... values) throws Exception {
    JsonObject request = new JsonObject();
    request.addProperty("op", "query");
    request.addProperty("sql", sql);
    JsonArray parameters = new JsonArray();
    for (var v : values) parameters.add(v);
    request.add("parameters", parameters);
    return JdbcWorker.query(db, request);
  }

  static void check(boolean value, String message) {
    if (!value)
      throw new AssertionError(message);
  }

  /** A read-only session must refuse writes on engines that enforce it at the server. */
  static void readOnly(JsonObject profile, String engine) throws Exception {
    JsonObject writable = profile.deepCopy();
    writable.remove("readOnly");
    try (Connection owner = JdbcWorker.connect(writable);
        Connection db = JdbcWorker.connect(profile)) {
      check(!JdbcWorker.serverInfo(db).get("version").getAsString().isBlank(), "Missing server version");
      // The SQL Server driver ignores setReadOnly; Voltius reports such sessions read-only.
      if (engine.equals("sqlserver")) {
        System.out.println("SQL Server read-only is enforced by Voltius, not the driver");
        return;
      }
      check(db.isReadOnly(), "Session not marked read-only");
      query(owner, "CREATE TABLE voltius_read_only_check (id INT)");
      try {
        query(db, "INSERT INTO voltius_read_only_check (id) VALUES (1)");
        throw new AssertionError("Read-only session accepted a write");
      } catch (SQLException expected) {
        System.out.println("Read-only session refused writes");
      } finally {
        query(owner, "DROP TABLE voltius_read_only_check");
      }
    }
  }

  /** Wording of connection failures that need no server: run with mode "messages". */
  static void messages() {
    String noTls = JdbcWorker.connectionError(new SQLException("The server does not support SSL.", "08004"), false);
    check(noTls.contains("does not offer TLS") && noTls.contains("No TLS"), "Missing hint for a server without TLS: " + noTls);
    String mariaNoTls = JdbcWorker.connectionError(
        new SQLException("Trying to connect with ssl, but ssl not enabled in the server", "08000"), false);
    check(mariaNoTls.contains("does not offer TLS"), "Missing hint for MariaDB without TLS: " + mariaNoTls);
    String handshake = JdbcWorker.connectionError(
        new SQLException("SSL error", "08006", new javax.net.ssl.SSLHandshakeException("handshake_failure")), false);
    check(handshake.contains("verified TLS handshake failed"), "Handshake failure lost its own wording: " + handshake);
    System.out.println("Connection messages ok");
  }

  public static void main(String[] args) throws Exception {
    boolean local = args[0].equals("sqlite");
    String mode = args.length > 1 ? args[1] : "";
    if (mode.equals("messages")) {
      messages();
      return;
    }
    boolean noTls = mode.equals("plain");
    JsonObject p = new JsonObject();
    p.addProperty("engine", args[0]);
    p.addProperty("host", args.length > 2 ? args[2] : "localhost");
    p.addProperty("port", local ? 0 : Integer.parseInt(System.getenv("DB_PORT")));
    p.addProperty("database", System.getenv("DB_NAME"));
    p.addProperty("user", System.getenv("DB_USER"));
    p.addProperty("password", Objects.toString(System.getenv("DB_PASSWORD"), ""));
    p.addProperty("tunnel", args.length > 2);
    if (noTls) p.addProperty("disableTls", true);
    // "require" encrypts without trusting the certificate: the JVM trust store lacks the test CA.
    if (mode.equals("require")) p.addProperty("tlsMode", "require");
    if (mode.equals("readonly")) p.addProperty("readOnly", true);
    if (args.length > 3) p.addProperty("tlsServerName", args[3]);
    if (mode.equals("readonly")) {
      readOnly(p, args[0]);
      return;
    }
    if (mode.equals("reject")) {
      try (Connection db = JdbcWorker.connect(p)) {
        throw new AssertionError("Verified connection unexpectedly succeeded");
      } catch (SQLException expected) {
        String message = JdbcWorker.connectionError(expected, args.length > 2);
        check(!message.contains(System.getenv("DB_PASSWORD")), "Credential in connection error");
        check(!message.endsWith("SQL state "), "Empty diagnostic code");
        System.out.println("Connection rejected");
      }
      return;
    }
    try (Connection db =
             local ? DriverManager.getConnection("jdbc:sqlite::memory:") : JdbcWorker.connect(p)) {
      if (!local) {
        String checkTls = switch (args[0]) {
          case "postgresql" -> "SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()";
          case "sqlserver" -> "SELECT encrypt_option FROM sys.dm_exec_connections WHERE session_id = @@SPID";
          default -> "SHOW SESSION STATUS LIKE 'Ssl_cipher'";
        };
        try (Statement statement = db.createStatement(); ResultSet result = statement.executeQuery(checkTls)) {
          check(result.next(), "Missing database session encryption status");
          boolean encrypted = switch (args[0]) {
            case "postgresql" -> result.getBoolean(1);
            case "sqlserver" -> "TRUE".equalsIgnoreCase(result.getString(1));
            default -> !Objects.toString(result.getString(2), "").isEmpty();
          };
          check(encrypted == !noTls, "Database reported unexpected session encryption");
        }
      }
      query(db, "CREATE TABLE voltius_driver_check (id BIGINT PRIMARY KEY, label VARCHAR(100))");
      try {
        db.setAutoCommit(false);
        var big = JdbcWorker.cell("integer", "9007199254740993");
        var text = JdbcWorker.cell("text", "Ada's test");
        var updated =
            query(db, "INSERT INTO voltius_driver_check(id,label) VALUES(?,?)", big, text);
        check(updated.get(0).getAsJsonObject().get("affected").getAsLong() == 1,
            "Wrong update count");
        var row = query(db, "SELECT id,label FROM voltius_driver_check WHERE id=?", big)
                      .get(0)
                      .getAsJsonObject()
                      .getAsJsonArray("rows")
                      .get(0)
                      .getAsJsonArray();
        check(row.get(0).getAsJsonObject().get("value").getAsString().equals("9007199254740993"),
            "Integer precision lost");
        check(row.get(1).getAsJsonObject().get("value").getAsString().equals("Ada's test"),
            "Text mismatch");
        db.rollback();
        db.setAutoCommit(true);
        check(query(db, "SELECT id FROM voltius_driver_check")
                  .get(0)
                  .getAsJsonObject()
                  .getAsJsonArray("rows")
                  .isEmpty(),
            "Rollback failed");
      } finally {
        if (!db.getAutoCommit())
          db.rollback();
        db.setAutoCommit(true);
        query(db, "DROP TABLE voltius_driver_check");
      }
    }
    System.out.println("Driver round trip and rollback passed");
  }
}
