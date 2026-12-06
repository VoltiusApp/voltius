import { describe, expect, it } from "vitest";
import { shownDatabases } from "@/lib/database/engines";
import { NEW_DATABASE, databaseSettingsForSave, defaultPortOf, followDefaultPort, initialProtocol } from "./hostFormDefaults";

describe("initialProtocol", () => {
  it("keeps every protocol the form edits, database included", () => {
    expect(initialProtocol("database")).toBe("database");
    expect(initialProtocol("web")).toBe("web");
    expect(initialProtocol("ftp")).toBe("ftp");
    expect(initialProtocol("webdav")).toBe("webdav");
    expect(initialProtocol("ssh")).toBe("ssh");
    expect(initialProtocol("serial")).toBe("ssh");
    expect(initialProtocol(undefined)).toBe("ssh");
  });
});

describe("default ports", () => {
  it("give each protocol and engine its port, SQLite none", () => {
    expect(defaultPortOf("ssh", "postgres")).toBe(22);
    expect(defaultPortOf("database", "postgres")).toBe(5432);
    expect(defaultPortOf("database", "mssql")).toBe(1433);
    expect(defaultPortOf("database", "sqlite")).toBe("");
  });

  it("follow an engine switch unless the port was typed", () => {
    expect(followDefaultPort(5432, defaultPortOf("database", "mysql"))).toBe(3306);
    expect(followDefaultPort(3306, defaultPortOf("database", "mssql"))).toBe(1433);
    expect(followDefaultPort(6543, defaultPortOf("database", "mysql"))).toBe(6543);
    expect(followDefaultPort(5432, defaultPortOf("database", "sqlite"))).toBe("");
    expect(followDefaultPort("", defaultPortOf("database", "mariadb"))).toBe(3306);
  });

  it("follow a protocol switch from SSH to a database", () => {
    expect(followDefaultPort(22, defaultPortOf("database", "postgres"))).toBe(5432);
    expect(followDefaultPort(5432, defaultPortOf("ssh", "postgres"))).toBe(22);
    expect(followDefaultPort(2222, defaultPortOf("database", "postgres"))).toBe(2222);
  });
});

describe("databaseSettingsForSave", () => {
  it("keeps only the server fields for a server engine", () => {
    expect(databaseSettingsForSave({
      engine: "postgres", database: " orders ", tls_mode: "verify", ca_pem: "  -----BEGIN CERTIFICATE-----\n ", read_only: true,
      environment: "production", sqlite_path: "/tmp/x.db",
    })).toEqual({ engine: "postgres", database: "orders", tls_mode: "verify", ca_pem: "-----BEGIN CERTIFICATE-----", read_only: true, environment: "production" });
  });

  it("keeps the client certificate only for an engine that can use it", () => {
    const cert = "-----BEGIN CERTIFICATE-----";
    expect(databaseSettingsForSave({ engine: "mysql", client_cert_pem: ` ${cert}\n` }).client_cert_pem).toBe(cert);
    expect(databaseSettingsForSave({ engine: "mssql", client_cert_pem: cert }).client_cert_pem).toBeUndefined();
    expect(databaseSettingsForSave({ engine: "sqlite", client_cert_pem: cert }).client_cert_pem).toBeUndefined();
    expect(databaseSettingsForSave({ engine: "postgres", client_cert_pem: "  " }).client_cert_pem).toBeUndefined();
  });

  it("keeps only the file for SQLite and drops blanks", () => {
    expect(databaseSettingsForSave({
      engine: "sqlite", database: "orders", tls_mode: "verify", ca_pem: "-----BEGIN CERTIFICATE-----", read_only: false, sqlite_path: " ~/cache.db ",
    })).toEqual({ engine: "sqlite", sqlite_path: "~/cache.db", read_only: undefined, environment: undefined });
    expect(databaseSettingsForSave({ engine: "mysql", database: "  " }).database).toBeUndefined();
  });
});

describe("which databases a host shows", () => {
  it("a new database host shows every database", () => {
    expect(NEW_DATABASE.show_all_databases).toBe(true);
    expect(shownDatabases(NEW_DATABASE)).toBeNull();
  });

  it("a host saved before the setting shows only its own database", () => {
    expect(shownDatabases({ engine: "postgres", database: "shop" })).toEqual([]);
    expect(shownDatabases({ engine: "sqlite", show_all_databases: true })).toEqual([]);
  });

  it("save keeps the list trimmed and drops it when all are shown", () => {
    expect(databaseSettingsForSave({ engine: "postgres", show_all_databases: false, shown_databases: [" billing ", "", "billing"] }).shown_databases).toEqual(["billing"]);
    const all = databaseSettingsForSave({ engine: "postgres", show_all_databases: true, shown_databases: ["x"] });
    expect(all.shown_databases).toBeUndefined();
    expect(all.show_all_databases).toBe(true);
  });

  it("sqlite drops both fields", () => {
    const saved = databaseSettingsForSave({ engine: "sqlite", show_all_databases: true, shown_databases: ["x"] });
    expect(saved.show_all_databases).toBeUndefined();
    expect(saved.shown_databases).toBeUndefined();
  });
});
