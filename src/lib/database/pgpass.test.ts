import { describe, expect, it } from "vitest";
import { pgpassConnection, pgpassLabel, type PgpassEntry } from "./pgpass";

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

describe("pgpassLabel", () => {
  it("shows wildcards as * and never a password", () => {
    expect(pgpassLabel(exact)).toEqual({ name: "app@db.internal", sub: "db.internal:5433/orders" });
    expect(pgpassLabel(wild)).toEqual({ name: "admin@*", sub: "*:*/*" });
  });
});
