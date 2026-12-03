import { describe, expect, it } from "vitest";
import type { Connection } from "@/types";
import { discoveredHost, discoveryRows, importable, isDuplicate, type DiscoveredDatabase } from "./discovery";

const found = (over: Partial<DiscoveredDatabase> = {}): DiscoveredDatabase => ({
  containerId: "c1",
  container: "shop-db",
  image: "postgres:16",
  engine: "postgres",
  tlsMode: "disable",
  label: null,
  target: { host: "127.0.0.1", port: 15432, via: "published", network: null },
  database: "shop",
  username: "app",
  password: "s3cret",
  passwordFile: null,
  ...over,
});

const dbHost = (over: Partial<Connection> = {}): Connection => ({
  id: "d1",
  host: "127.0.0.1",
  port: 15432,
  username: "app",
  auth_type: "password",
  tags: [],
  created_at: "",
  last_used_at: null,
  vault_id: "personal",
  updated_at: "",
  clocks: {},
  connection_type: "database",
  jump_hosts: [{ id: "j", connection_id: "ssh1" }],
  database: { engine: "postgres", database: "shop" },
  ...over,
});

describe("database discovery", () => {
  it("maps a found container to a database host reached through the SSH host", () => {
    const host = discoveredHost(found(), { selected: true, name: "  Orders  ", environment: "production", read_only: true }, { id: "ssh1", vault_id: "team-1" });
    expect(host?.password).toBe("s3cret");
    expect(host?.data).toMatchObject({
      name: "Orders",
      host: "127.0.0.1",
      port: 15432,
      username: "app",
      auth_type: "password",
      vault_id: "team-1",
      connection_type: "database",
      database: { engine: "postgres", database: "shop", tls_mode: "disable", read_only: true, environment: "production" },
    });
    expect(host?.data.jump_hosts).toEqual([{ id: expect.any(String), connection_id: "ssh1" }]);
  });

  it("falls back to the container name and leaves out what was not found", () => {
    const host = discoveredHost(
      found({ engine: "mssql", tlsMode: "no_verify", database: null, password: null, username: null, target: { host: "172.18.0.4", port: 1433, via: "container", network: "app" } }),
      { selected: true, name: " ", read_only: false },
      { id: "ssh1", vault_id: "personal" },
    );
    expect(host?.password).toBeNull();
    expect(host?.data).toMatchObject({ name: "shop-db", host: "172.18.0.4", port: 1433, username: "" });
    expect(host?.data.database).toEqual({ engine: "mssql", database: undefined, tls_mode: "no_verify", ca_pem: undefined, read_only: undefined, environment: undefined });
  });

  it("builds nothing for a container with no reachable address", () => {
    expect(discoveredHost(found({ target: null }), { selected: true, name: "x", read_only: true }, { id: "ssh1", vault_id: "personal" })).toBeNull();
  });

  it("calls a host a duplicate on the same jump host, address and database", () => {
    const existing = [dbHost()];
    expect(isDuplicate(found(), "ssh1", existing)).toBe(true);
    expect(isDuplicate(found({ database: "other" }), "ssh1", existing)).toBe(false);
    expect(isDuplicate(found(), "ssh2", existing)).toBe(false);
    expect(isDuplicate(found({ target: { host: "127.0.0.1", port: 5432, via: "published", network: null } }), "ssh1", existing)).toBe(false);
    expect(isDuplicate(found(), "ssh1", [dbHost({ connection_type: "ssh" })])).toBe(false);
    expect(isDuplicate(found({ database: null }), "ssh1", [dbHost({ database: { engine: "postgres" } })])).toBe(true);
    expect(isDuplicate(found(), "ssh1", [dbHost({ jump_hosts: [{ id: "a", connection_id: "bastion" }, { id: "b", connection_id: "ssh1" }] })])).toBe(true);
  });

  it("preselects importable rows, read-only on, named after Coolify when it can", () => {
    const rows = discoveryRows(
      [found(), found({ containerId: "c2", database: "blog" }), found({ containerId: "c3", target: null }), found({ containerId: "c4", label: "Shop / orders-db", database: "orders" })],
      "ssh1",
      [dbHost()],
    );
    expect(rows.map((r) => [r.duplicate, r.choice.selected, importable(r)])).toEqual([
      [true, false, false],
      [false, true, true],
      [false, false, false],
      [false, true, true],
    ]);
    expect(rows.every((r) => r.choice.read_only)).toBe(true);
    expect(rows[3].choice.name).toBe("Shop / orders-db");
    expect(rows[1].choice.name).toBe("shop-db");
    expect(importable({ ...rows[0], choice: { ...rows[0].choice, selected: true } })).toBe(false);
  });
});
