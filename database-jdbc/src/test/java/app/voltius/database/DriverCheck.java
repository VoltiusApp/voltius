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

  public static void main(String[] args) throws Exception {
    boolean local = args[0].equals("sqlite");
    boolean noTls = args.length > 1 && args[1].equals("plain");
    JsonObject p = new JsonObject();
    p.addProperty("engine", args[0]);
    p.addProperty("host", args.length > 2 ? args[2] : "localhost");
    p.addProperty("port", local ? 0 : Integer.parseInt(System.getenv("DB_PORT")));
    p.addProperty("database", System.getenv("DB_NAME"));
    p.addProperty("user", System.getenv("DB_USER"));
    p.addProperty("password", Objects.toString(System.getenv("DB_PASSWORD"), ""));
    p.addProperty("tunnel", args.length > 2);
    if (noTls) p.addProperty("disableTls", true);
    if (args.length > 3) p.addProperty("tlsServerName", args[3]);
    if (args.length > 1 && args[1].equals("reject")) {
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
