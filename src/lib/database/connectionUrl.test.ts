import { describe, expect, it } from "vitest";
import { databasePatchOf, parseConnectionUrl } from "./connectionUrl";

describe("parseConnectionUrl", () => {
  it("reads a PostgreSQL URL with its TLS mode", () => {
    expect(parseConnectionUrl("postgres://app:s3cret@db.internal:5433/orders?sslmode=require")).toEqual({
      engine: "postgres", host: "db.internal", port: 5433, database: "orders", user: "app", password: "s3cret", tlsMode: "no_verify",
    });
  });

  it("maps the libpq sslmodes that force a mode and leaves allow and prefer to the form", () => {
    const mode = (m: string) => (parseConnectionUrl(`postgresql://h/db?sslmode=${m}`) as { tlsMode?: string }).tlsMode;
    expect(["disable", "allow", "prefer", "require", "verify-ca", "verify-full"].map(mode))
      .toEqual(["disable", undefined, undefined, "no_verify", "verify", "verify"]);
    expect(mode("bogus")).toBeUndefined();
  });

  it("reads ssl=true like sslmode=require", () => {
    expect(parseConnectionUrl("jdbc:postgresql://h/db?ssl=true")).toMatchObject({ tlsMode: "no_verify" });
    expect(parseConnectionUrl("postgresql://h/db?ssl=false")).toMatchObject({ tlsMode: "disable" });
  });

  it("leaves port, password and TLS out when the URL has none", () => {
    expect(parseConnectionUrl("postgresql://app@db/orders")).toEqual({ engine: "postgres", host: "db", database: "orders", user: "app" });
  });

  it("decodes percent-escapes and keeps unescaped @ and / in the password", () => {
    expect(parseConnectionUrl("postgres://us%40er:p@ss/w:rd@h:5432/my%20db")).toMatchObject({
      user: "us@er", password: "p@ss/w:rd", host: "h", database: "my db",
    });
  });

  it("keeps an empty password apart from none", () => {
    expect(parseConnectionUrl("postgres://app:@h/db")).toMatchObject({ user: "app", password: "" });
  });

  it("takes the first of several hosts and reads IPv6 literals", () => {
    expect(parseConnectionUrl("postgres://a:5432,b:5433/db")).toMatchObject({ host: "a", port: 5432 });
    expect(parseConnectionUrl("postgres://[::1]:6432/db")).toMatchObject({ host: "::1", port: 6432 });
  });

  it("reads the host, user and database from query parameters", () => {
    expect(parseConnectionUrl("postgresql:///orders?host=db.internal&port=5434&user=app&password=pw")).toEqual({
      engine: "postgres", host: "db.internal", port: 5434, database: "orders", user: "app", password: "pw",
    });
  });

  it("reads a Unix socket as the host", () => {
    expect(parseConnectionUrl("postgresql:///orders?host=/var/run/postgresql")).toEqual({
      engine: "postgres", host: "/var/run/postgresql", database: "orders", user: "",
    });
    expect(parseConnectionUrl("postgresql://app@%2Fvar%2Frun%2Fpostgresql/orders")).toMatchObject({ host: "/var/run/postgresql", user: "app" });
    expect(parseConnectionUrl("mysql+mysqldb://app@localhost/orders?unix_socket=/run/mysqld/mysqld.sock")).toMatchObject({
      engine: "mysql", host: "/run/mysqld/mysqld.sock", database: "orders",
    });
    expect(parseConnectionUrl("sqlserver:///orders?host=/run/mssql.sock")).toBe("unreadable");
  });

  it("lets the host query parameter win over the URL's host, as libpq does", () => {
    expect(parseConnectionUrl("postgresql://localhost:5433/orders?host=/var/run/postgresql")).toMatchObject({ host: "/var/run/postgresql", port: 5433 });
    expect(parseConnectionUrl("postgresql://a.internal/orders?host=b.internal")).toMatchObject({ host: "b.internal", database: "orders" });
    expect(parseConnectionUrl("postgresql://a.internal:5433/orders?host=b.internal:6432")).toMatchObject({ host: "b.internal", port: 6432 });
  });

  it("refuses an empty host", () => {
    expect(parseConnectionUrl("postgresql://app@/orders")).toBe("unreadable");
    expect(parseConnectionUrl("postgres://")).toBe("unreadable");
  });

  it("refuses an out-of-range or non-numeric port", () => {
    expect(parseConnectionUrl("postgres://h:70000/db")).toBe("unreadable");
    expect(parseConnectionUrl("mysql://h:abc/db")).toBe("unreadable");
  });

  it("reads driver-suffixed and jdbc: schemes", () => {
    expect(parseConnectionUrl("postgresql+psycopg2://u:p@h/db")).toMatchObject({ engine: "postgres", host: "h", user: "u" });
    expect(parseConnectionUrl("jdbc:postgresql://h:5432/db")).toMatchObject({ engine: "postgres", port: 5432 });
    expect(parseConnectionUrl("mysql+pymysql://u@h/db")).toMatchObject({ engine: "mysql" });
  });

  it("drops a fragment", () => {
    expect(parseConnectionUrl("postgres://h/db#notes")).toMatchObject({ database: "db" });
    expect(parseConnectionUrl("postgres://h/db?sslmode=disable#x")).toMatchObject({ tlsMode: "disable" });
  });

  it("reads MySQL and MariaDB URLs and their TLS options", () => {
    expect(parseConnectionUrl("mysql://root:pw@db:3307/shop?ssl-mode=VERIFY_IDENTITY")).toEqual({
      engine: "mysql", host: "db", port: 3307, database: "shop", user: "root", password: "pw", tlsMode: "verify",
    });
    expect(parseConnectionUrl("mysql://db/shop?sslMode=REQUIRED")).toMatchObject({ tlsMode: "no_verify" });
    expect(parseConnectionUrl("mysql://db/shop?ssl-mode=PREFERRED")).not.toHaveProperty("tlsMode");
    expect(parseConnectionUrl("mysql://db/shop?tls=skip-verify")).toMatchObject({ tlsMode: "no_verify" });
    expect(parseConnectionUrl("mysql://db/shop?tls=false")).toMatchObject({ tlsMode: "disable" });
    expect(parseConnectionUrl("mysql://db/shop?useSSL=true")).toMatchObject({ tlsMode: "no_verify" });
    expect(parseConnectionUrl("mysql://db/shop?useSSL=true&verifyServerCertificate=true")).toMatchObject({ tlsMode: "verify" });
    expect(parseConnectionUrl("mariadb://u@db/shop?sslMode=verify-full")).toMatchObject({ engine: "mariadb", tlsMode: "verify" });
    expect(parseConnectionUrl("jdbc:mariadb://db/shop?sslMode=disable")).toMatchObject({ engine: "mariadb", tlsMode: "disable" });
  });

  it("reads a SQL Server URL", () => {
    expect(parseConnectionUrl("sqlserver://sa:Pa55@sql.internal:1434?database=crm&encrypt=true&trustServerCertificate=true")).toEqual({
      engine: "mssql", host: "sql.internal", port: 1434, database: "crm", user: "sa", password: "Pa55", tlsMode: "no_verify",
    });
    expect(parseConnectionUrl("mssql://sa@sql/crm?encrypt=false")).toMatchObject({ engine: "mssql", database: "crm", tlsMode: "disable" });
  });

  it("reads the semicolon form of SQL Server, braces included", () => {
    expect(parseConnectionUrl("sqlserver://sql.internal:1433;databaseName=crm;user=sa;password={a;b}}c};encrypt=true")).toEqual({
      engine: "mssql", host: "sql.internal", port: 1433, database: "crm", user: "sa", password: "a;b}c", tlsMode: "verify",
    });
    expect(parseConnectionUrl("jdbc:sqlserver://sql;database=crm;userName=sa")).toEqual({
      engine: "mssql", host: "sql", database: "crm", user: "sa",
    });
    expect(parseConnectionUrl("sqlserver://;serverName=sql;portNumber=1500;databaseName=crm")).toMatchObject({ host: "sql", port: 1500 });
  });

  it("refuses a SQL Server named instance without a port, and drops it with one", () => {
    expect(parseConnectionUrl("jdbc:sqlserver://sql\\SQLEXPRESS;databaseName=crm")).toBe("namedInstance");
    expect(parseConnectionUrl("sqlserver://sa@sql%5CSQLEXPRESS?database=crm")).toBe("namedInstance");
    expect(parseConnectionUrl("sqlserver://sql\\SQLEXPRESS:1500;databaseName=crm")).toMatchObject({ host: "sql", port: 1500 });
    expect(parseConnectionUrl("sqlserver://sql\\SQLEXPRESS;portNumber=1501")).toMatchObject({ host: "sql", port: 1501 });
    expect(parseConnectionUrl("postgres://a\\b/db")).toBe("unreadable");
  });

  it("reads SQLite URLs and file paths", () => {
    const path = (text: string) => (parseConnectionUrl(text) as { sqlitePath?: string } | null)?.sqlitePath;
    expect(path("sqlite:///var/lib/app.db")).toBe("/var/lib/app.db");
    expect(path("sqlite:////var/lib/app.db")).toBe("/var/lib/app.db");
    expect(path("sqlite://data/app.db")).toBe("data/app.db");
    expect(path("sqlite:app.db?mode=ro")).toBe("app.db");
    expect(path("jdbc:sqlite:C:/data/app.sqlite")).toBe("C:/data/app.sqlite");
    expect(path("sqlite:///C:/data/app.db")).toBe("C:/data/app.db");
    expect(path("file:///home/me/my%20app.db")).toBe("/home/me/my app.db");
    expect(path("~/data/app.sqlite3")).toBe("~/data/app.sqlite3");
    expect(path("C:\\data\\app.db")).toBe("C:\\data\\app.db");
    expect(parseConnectionUrl("sqlite:")).toBe("unreadable");
  });

  it("takes a file: URL only for a database file", () => {
    expect(parseConnectionUrl("file:///srv/app.sqlite?mode=ro")).toEqual({ engine: "sqlite", sqlitePath: "/srv/app.sqlite" });
    expect(parseConnectionUrl("file:///etc/passwd")).toBeNull();
    expect(parseConnectionUrl("file:notes.txt")).toBeNull();
  });

  it("is null for host names and other URLs, which stay the field's", () => {
    expect(parseConnectionUrl(" MYSQL://h ")).toMatchObject({ engine: "mysql", host: "h" });
    expect(parseConnectionUrl("db.internal")).toBeNull();
    expect(parseConnectionUrl("postgres")).toBeNull();
    expect(parseConnectionUrl("postgres:5432")).toBeNull();
    expect(parseConnectionUrl("app.db")).toBeNull();
    expect(parseConnectionUrl("https://example.com")).toBeNull();
    expect(parseConnectionUrl("redis://h:6379")).toBeNull();
    expect(parseConnectionUrl("/var/run/postgresql")).toBeNull();
  });
});

describe("databasePatchOf", () => {
  it("replaces the target and keeps the TLS mode when the URL sets none", () => {
    expect(databasePatchOf({ engine: "mysql", host: "h", database: "shop", user: "u" }))
      .toEqual({ engine: "mysql", database: "shop", container: undefined });
    expect(databasePatchOf({ engine: "postgres", host: "h", database: "", user: "", tlsMode: "disable" }))
      .toMatchObject({ tls_mode: "disable" });
    expect(databasePatchOf({ engine: "sqlite", sqlitePath: "/a.db" })).toEqual({ engine: "sqlite", sqlite_path: "/a.db" });
  });
});
