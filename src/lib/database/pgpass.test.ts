import { describe, expect, it } from "vitest";
import { pgpassConnection, pgpassLabel, pgpassMatchesSocket, type PgpassEntry } from "./pgpass";

const exact: PgpassEntry = { host: "db.internal", port: 5433, database: "orders", user: "app" };
const wild: PgpassEntry = { host: null, port: null, database: null, user: "admin" };

describe("pgpassConnection", () => {
  it("fills every field of an exact entry, password included", () => {
    expect(pgpassConnection(exact, "s3cret")).toEqual({
      engine: "postgres", host: "db.internal", port: 5433, database: "orders", user: "app", password: "s3cret",
    });
  });

  it("leaves wildcard fields empty and the port to the engine default", () => {
    expect(pgpassConnection(wild, "pw")).toEqual({ engine: "postgres", host: "", database: "", user: "admin", password: "pw" });
  });

  it("carries no password when the line has none", () => {
    expect(pgpassConnection(exact, "")).not.toHaveProperty("password");
    expect(pgpassConnection(exact, null)).not.toHaveProperty("password");
  });
});

describe("pgpass on a Unix socket", () => {
  const at = (host: string | null, port: number | null = null): PgpassEntry => ({ host, port, database: null, user: "app" });

  it("matches localhost only for libpq's default socket directories", () => {
    expect(pgpassMatchesSocket(at("localhost"), "/var/run/postgresql")).toBe(true);
    expect(pgpassMatchesSocket(at("localhost"), "/run/postgresql/.s.PGSQL.5432")).toBe(true);
    expect(pgpassMatchesSocket(at("localhost"), "/tmp/")).toBe(true);
    expect(pgpassMatchesSocket(at("localhost"), "/srv/pg")).toBe(false);
  });

  it("matches a directory entry for the socket directory or the socket file inside it", () => {
    expect(pgpassMatchesSocket(at("/srv/pg"), "/srv/pg/.s.PGSQL.5433")).toBe(true);
    expect(pgpassMatchesSocket(at("/srv/pg/"), "/srv/pg")).toBe(true);
    expect(pgpassMatchesSocket(at("/srv/other"), "/srv/pg")).toBe(false);
    expect(pgpassMatchesSocket(at("db.internal"), "/var/run/postgresql")).toBe(false);
    expect(pgpassMatchesSocket(at(null), "/srv/pg")).toBe(true);
  });

  it("checks the port a socket file names", () => {
    expect(pgpassMatchesSocket(at("localhost", 5433), "/var/run/postgresql/.s.PGSQL.5432")).toBe(false);
    expect(pgpassMatchesSocket(at("localhost", 5432), "/var/run/postgresql/.s.PGSQL.5432")).toBe(true);
    expect(pgpassMatchesSocket(at("localhost", 5433), "/var/run/postgresql")).toBe(true);
  });

  it("keeps the socket path for an entry that applies to it, and takes the entry's host otherwise", () => {
    expect(pgpassConnection(at("localhost", 5433), "pw", "/var/run/postgresql")).toMatchObject({ host: "/var/run/postgresql", port: 5433 });
    expect(pgpassConnection(exact, "pw", "/var/run/postgresql")).toMatchObject({ host: "db.internal" });
    expect(pgpassConnection(at("localhost"), "pw")).toMatchObject({ host: "localhost" });
  });
});

describe("pgpassLabel", () => {
  it("shows wildcards as * and never a password", () => {
    expect(pgpassLabel(exact)).toEqual({ name: "app@db.internal", sub: "db.internal:5433/orders" });
    expect(pgpassLabel(wild)).toEqual({ name: "admin@*", sub: "*:*/*" });
    expect(pgpassLabel({ ...exact, host: "fd00::5" }).sub).toBe("[fd00::5]:5433/orders");
  });
});
