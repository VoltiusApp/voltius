import assert from "node:assert/strict";
import { test } from "node:test";
import { buildConnectionUrl, parseConnectionUrl, parsePgpass } from "../../src/lib/database/connectionUrl.ts";

const parse = parseConnectionUrl;

test("PostgreSQL URLs: credentials, decoding, defaults and libpq parameters", () => {
  assert.deepEqual(parse("postgres://app%40corp:p%40ss%2Fw@db.example.com:6543/shop%20db?sslmode=require&application_name=Voltius&connect_timeout=15"), {
    engine: "postgresql",
    host: "db.example.com",
    port: 6543,
    database: "shop db",
    user: "app@corp",
    password: "p@ss/w",
    tlsMode: "require",
    applicationName: "Voltius",
    connectTimeout: 15,
  });
  assert.deepEqual(parse("postgresql://localhost"), { engine: "postgresql", host: "localhost", port: 5432, database: "", user: "" });
  assert.equal(parse("postgres://u:raw@pa:ss/w@h/db").password, "raw@pa:ss/w");
  assert.equal(parse("postgres://u:@h/db").password, "");
  assert.equal(parse("postgres://u@h/db").password, undefined);
  assert.deepEqual(parse("postgresql:///mydb?host=/var/run/postgresql&user=me&port=5433"), {
    engine: "postgresql", host: "localhost", port: 5433, database: "mydb", user: "me",
  });
  assert.equal(parse("postgres://a:1,b:2/db").host, "a");
  assert.equal(parse("postgres://[::1]:5433/db").host, "::1");
  assert.equal(parse("postgres://[::1]:5433/db").port, 5433);
  assert.equal(parse("postgres://h/db?dbname=other").database, "db");
  assert.equal(parse("postgres://h?dbname=other").database, "other");
  assert.equal(parse("postgres://h/db?connect_timeout=0").connectTimeout, undefined);
  assert.equal(parse("postgres://h/db?connect_timeout=999").connectTimeout, 120);
  assert.equal(parse("postgres://h/db?sslmode=disable#frag").tlsMode, "disable");
});

test("PostgreSQL sslmode and JDBC ssl flags map to TLS modes", () => {
  const modes = { disable: "disable", allow: "disable", prefer: "require", require: "require", "verify-ca": "verify-full", "verify-full": "verify-full" };
  for (const [mode, expected] of Object.entries(modes)) assert.equal(parse("postgres://h/d?sslmode=" + mode).tlsMode, expected, mode);
  assert.equal(parse("jdbc:postgresql://h/d?ssl=true").tlsMode, "verify-full");
  assert.equal(parse("jdbc:postgresql://h/d?ssl=false").tlsMode, "disable");
  assert.equal(parse("postgres://h/d?sslmode=bogus").tlsMode, undefined);
  const jdbc = parse("jdbc:postgresql://h:5444/d?user=u&password=p&ApplicationName=X&loginTimeout=7");
  assert.deepEqual(jdbc, { engine: "postgresql", host: "h", port: 5444, database: "d", user: "u", password: "p", applicationName: "X", connectTimeout: 7 });
});

test("MySQL and MariaDB URLs including Connector/J options", () => {
  assert.deepEqual(parse("mysql://root:secret@127.0.0.1/app?ssl-mode=VERIFY_IDENTITY&connectTimeout=5000"), {
    engine: "mysql", host: "127.0.0.1", port: 3306, database: "app", user: "root", password: "secret", tlsMode: "verify-full", connectTimeout: 5,
  });
  assert.equal(parse("mariadb://h/d?sslMode=trust").tlsMode, "require");
  assert.equal(parse("jdbc:mariadb://h:3307/d?sslMode=verify-full").port, 3307);
  assert.equal(parse("jdbc:mysql://h/d?useSSL=false").tlsMode, "disable");
  assert.equal(parse("jdbc:mysql://h/d?useSSL=true").tlsMode, "require");
  assert.equal(parse("jdbc:mysql://h/d?useSSL=true&verifyServerCertificate=true").tlsMode, "verify-full");
  assert.equal(parse("jdbc:mariadb://h/d?useSsl=true").tlsMode, "verify-full");
  assert.equal(parse("jdbc:mariadb://h/d?useSsl=true&trustServerCertificate=true").tlsMode, "require");
  assert.equal(parse("mysql://h/d?tls=skip-verify").tlsMode, "require");
  assert.equal(parse("mysql://h/d?tls=false").tlsMode, "disable");
  assert.equal(parse("mysql://h/d?sslmode=PREFERRED").tlsMode, "require");
  assert.equal(parse("mysql://h/d?connect_timeout=9").connectTimeout, 9);
  assert.equal(parse("mysql://h/d?connectionAttributes=program_name%3Atool%2Cx%3Ay").applicationName, "tool");
});

test("SQL Server JDBC, sqlserver:// and ADO.NET strings", () => {
  assert.deepEqual(
    parse("jdbc:sqlserver://db.local:14330;databaseName=Sales;user=sa;password={p;w}}d};encrypt=true;trustServerCertificate=true;applicationName=V;loginTimeout=20"),
    { engine: "sqlserver", host: "db.local", port: 14330, database: "Sales", user: "sa", password: "p;w}d", tlsMode: "require", applicationName: "V", connectTimeout: 20 },
  );
  assert.deepEqual(parse("jdbc:sqlserver://;serverName=srv;instanceName=SQLEXPRESS;database=x;encrypt=false"), {
    engine: "sqlserver", host: "srv\\SQLEXPRESS", port: 1433, database: "x", user: "", tlsMode: "disable",
  });
  assert.deepEqual(parse("sqlserver://sa:pw@host:1444/inst?database=Db&encrypt=true"), {
    engine: "sqlserver", host: "host\\inst", port: 1444, database: "Db", user: "sa", password: "pw", tlsMode: "verify-full",
  });
  assert.deepEqual(
    parse("Server=tcp:myserver.database.windows.net,1433;Initial Catalog=mydb;User ID=me;Password='a;b''c';Encrypt=True;TrustServerCertificate=False;Connection Timeout=30;Application Name=Tool"),
    {
      engine: "sqlserver", host: "myserver.database.windows.net", port: 1433, database: "mydb", user: "me",
      password: "a;b'c", tlsMode: "verify-full", applicationName: "Tool", connectTimeout: 30,
    },
  );
  assert.equal(parse("Data Source=(local);Database=x;Integrated Security=true").host, "localhost");
  assert.equal(parse("Data Source=.\\SQLEXPRESS;Database=x").host, ".\\SQLEXPRESS");
  assert.deepEqual(parse("Host=pg.local;Port=5433;Database=app;Username=u;Password=p;SSL Mode=Require"), {
    engine: "postgresql", host: "pg.local", port: 5433, database: "app", user: "u", password: "p", tlsMode: "require",
  });
  assert.equal(parse("Server=my.local;Port=3306;Database=a;Uid=u;Pwd=p").engine, "mysql");
  assert.equal(parse("Driver={PostgreSQL Unicode};Server=s;Port=5432;Database=d;Uid=u").engine, "postgresql");
});

test("SQLite URLs carry the file path", () => {
  assert.deepEqual(parse("sqlite:///home/me/app.db"), { engine: "sqlite", host: "", port: 0, database: "/home/me/app.db", user: "" });
  assert.equal(parse("sqlite:///C:/data/app%20x.db").database, "C:/data/app x.db");
  assert.equal(parse("sqlite:relative.db").database, "relative.db");
});

test("parseConnectionUrl rejects unsupported or malformed input readably", () => {
  assert.throws(() => parse(""), /Paste/);
  assert.throws(() => parse("mongodb://h/db"), /Unsupported connection URL "mongodb:"/);
  assert.throws(() => parse("redis://h"), /Unsupported/);
  assert.throws(() => parse("just text"), /Unsupported/);
  assert.throws(() => parse("postgres:h/db"), /Expected "\/\/"/);
  assert.throws(() => parse("postgres://h:99999/db"), /Invalid port/);
  assert.throws(() => parse("postgres://h:abc/db"), /Invalid port/);
  assert.throws(() => parse("x".repeat(5000)), /too long/);
  assert.throws(() => parse("sqlite://"), /file path/);
});

test("buildConnectionUrl never includes a password and round-trips for every engine", () => {
  const cases = [
    { engine: "postgresql", host: "db.example.com", port: 5432, database: "my db", user: "a@b", tlsMode: "require", applicationName: "V x", connectTimeout: 12 },
    { engine: "mysql", host: "::1", port: 3307, database: "app", user: "root", tlsMode: "verify-full", applicationName: "tool", connectTimeout: 5 },
    { engine: "mariadb", host: "maria", port: 3306, database: "d", user: "u", tlsMode: "require" },
    { engine: "mariadb", host: "maria", port: 3306, database: "d", user: "u", tlsMode: "disable" },
    { engine: "sqlserver", host: "srv", port: 1433, database: "Sales;x", user: "sa", tlsMode: "require", applicationName: "App", connectTimeout: 30 },
    { engine: "sqlserver", host: "srv", port: 1433, database: "Sales", user: "sa", tlsMode: "verify-full" },
    { engine: "sqlserver", host: "srv", port: 1433, database: "", user: "", tlsMode: "disable" },
    { engine: "postgresql", host: "h", port: 5432, database: "", user: "" },
  ];
  for (const connection of cases) {
    const url = buildConnectionUrl({ ...connection, password: "secret" });
    assert.ok(!url.includes("secret"), url);
    assert.deepEqual(parse(url), connection, url);
  }
  assert.equal(buildConnectionUrl({ engine: "mysql", host: "h", port: 0, database: "d", user: "" }), "mysql://h:3306/d");
  assert.equal(buildConnectionUrl({ engine: "sqlite", host: "", port: 0, database: "/tmp/a.db", user: "" }), "sqlite:/tmp/a.db");
  assert.equal(parse("sqlite:/tmp/a.db").database, "/tmp/a.db");
});

test("parsePgpass reads escaped fields, keeps wildcards and skips junk", () => {
  const text = [
    "# comment",
    "",
    "db.example.com:5432:shop:app:s3cr\\:et",
    "*:*:*:admin:pw:with:colons",
    "localhost:6543:db\\\\name:u\\:ser:x\r",
    "/var/run/postgresql:5432:d:u:p",
    "bad-port:99999:d:u:p",
    "too:few:fields",
    "  # indented comment",
    ":5432:d:u:p",
  ].join("\n");
  assert.deepEqual(parsePgpass("\uFEFF" + text), [
    { engine: "postgresql", host: "db.example.com", port: 5432, database: "shop", user: "app", password: "s3cr:et" },
    { engine: "postgresql", host: "*", port: 0, database: "*", user: "admin", password: "pw:with:colons" },
    { engine: "postgresql", host: "localhost", port: 6543, database: "db\\name", user: "u:ser", password: "x" },
    { engine: "postgresql", host: "localhost", port: 5432, database: "d", user: "u", password: "p" },
  ]);
  assert.deepEqual(parsePgpass(""), []);
});
