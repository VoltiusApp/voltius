// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { Connection } from "@/types";
import i18n from "@/i18n";
import { discoveredHost, discoveryFooter, discoveryFootnote, discoveryRows, importable, importRows, isDuplicate, type DiscoveredDatabase } from "./discovery";

const found = (over: Partial<DiscoveredDatabase> = {}): DiscoveredDatabase => ({
  id: "c1",
  kind: "container",
  container: "shop-db",
  image: "postgres:16",
  runtime: "docker",
  rootless: false,
  process: null,
  engine: "postgres",
  tlsMode: "disable",
  label: null,
  target: { host: "127.0.0.1", port: 15432, via: "published", network: null },
  database: "shop",
  username: "app",
  password: "s3cret",
  passwordFile: null,
  uncertain: false,
  ...over,
});

const at = (port: number, via: "published" | "native" = "published") => ({ target: { host: "127.0.0.1", port, via, network: null } });

const installed = (over: Partial<DiscoveredDatabase> = {}): DiscoveredDatabase => found({
  id: "native:mariadb:127.0.0.1:3306",
  kind: "native",
  container: null,
  image: null,
  runtime: null,
  process: "mariadbd",
  engine: "mariadb",
  target: { host: "127.0.0.1", port: 3306, via: "native", network: null },
  database: null,
  username: null,
  password: null,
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
      database: { engine: "postgres", database: "shop", tls_mode: "disable", read_only: true, environment: "production", show_all_databases: true },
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
    expect(host?.data).toMatchObject({ name: "shop-db", host: "shop-db", port: 1433, username: "" });
    expect(host?.data.database).toEqual({
      engine: "mssql", database: undefined, tls_mode: "no_verify", ca_pem: undefined, read_only: undefined, environment: undefined, show_all_databases: true, shown_databases: undefined,
      container: { name: "shop-db", runtime: "docker", port: 1433 },
    });
  });

  it("builds nothing for a container with no reachable address", () => {
    expect(discoveredHost(found({ target: null }), { selected: true, name: "x", read_only: true }, { id: "ssh1", vault_id: "personal" })).toBeNull();
  });

  it("calls a host a duplicate on the same jump host, engine and address, whatever its default database", () => {
    const existing = [dbHost()];
    expect(isDuplicate(found(), "ssh1", existing)).toBe(true);
    expect(isDuplicate(found({ database: "other" }), "ssh1", existing)).toBe(true);
    expect(isDuplicate(found({ database: null }), "ssh1", existing)).toBe(true);
    expect(isDuplicate(found({ engine: "mssql" }), "ssh1", existing)).toBe(false);
    expect(isDuplicate(found(), "ssh2", existing)).toBe(false);
    expect(isDuplicate(found({ target: { host: "127.0.0.1", port: 5432, via: "published", network: null } }), "ssh1", existing)).toBe(false);
    expect(isDuplicate(found(), "ssh1", [dbHost({ connection_type: "ssh" })])).toBe(false);
    expect(isDuplicate(found({ database: null }), "ssh1", [dbHost({ database: { engine: "postgres" } })])).toBe(true);
    expect(isDuplicate(found(), "ssh1", [dbHost({ jump_hosts: [{ id: "a", connection_id: "bastion" }, { id: "b", connection_id: "ssh1" }] })])).toBe(true);
  });

  it("knows a container target by its jump host, container name and port, whatever its address now", () => {
    const now = found({ runtime: "podman", target: { host: "10.0.1.9", port: 5432, via: "container", network: "coolify" } });
    const saved = dbHost({ host: "shop-db", port: 5432, database: { engine: "postgres", database: "shop", container: { name: "shop-db", runtime: "podman", port: 5432 } } });
    expect(isDuplicate(now, "ssh1", [saved])).toBe(true);
    expect(isDuplicate({ ...now, database: "reports" }, "ssh1", [saved])).toBe(true);
    expect(isDuplicate({ ...now, target: { ...now.target!, port: 5433 } }, "ssh1", [saved])).toBe(false);
    expect(isDuplicate(now, "ssh2", [saved])).toBe(false);
    expect(isDuplicate(found({ container: "other", target: now.target }), "ssh1", [saved])).toBe(false);
    expect(isDuplicate(found({ target: { host: "shop-db", port: 5432, via: "published", network: null } }), "ssh1", [saved])).toBe(false);
    expect(isDuplicate(now, "ssh1", [dbHost({ host: "10.0.1.9", port: 5432 })])).toBe(false);
  });

  it("offers container targets unchecked and published ports checked", () => {
    const rows = discoveryRows(
      [found({ id: "a" }), found({ id: "b", target: { host: "10.0.1.9", port: 5432, via: "container", network: "x" } })],
      "ssh1",
      [],
    );
    expect(rows.map((r) => r.choice.selected)).toEqual([true, false]);
    expect(importable({ ...rows[1], choice: { ...rows[1].choice, selected: true } })).toBe(true);
  });

  it("marks each saved row, keeps the failed ones chosen with their reason, and a retry saves only those", async () => {
    const rows = discoveryRows(
      [found({ id: "a", database: "one", ...at(1) }), found({ id: "b", database: "two", ...at(2) }), found({ id: "c", database: "three", ...at(3) })],
      "ssh1",
      [],
    );
    const saved: string[] = [];
    const seen: number[] = [];
    const failing = async (host: { data: { database?: { database?: string } } }) => {
      if (host.data.database?.database === "two") throw new Error("vault is locked");
      saved.push(host.data.database!.database!);
    };
    const first = await importRows(rows, { id: "ssh1", vault_id: "personal" }, [], failing, (r) => seen.push(r.filter((x) => x.saved).length));
    expect(saved).toEqual(["one", "three"]);
    expect(seen).toEqual([1, 1, 2]);
    expect(first.map((r) => [r.saved ?? false, r.error ?? null, r.duplicate, importable(r)])).toEqual([
      [true, null, false, false],
      [false, "vault is locked", false, true],
      [true, null, false, false],
    ]);

    const again = await importRows(first, { id: "ssh1", vault_id: "personal" }, [], async (host) => { saved.push(host.data.database!.database!); });
    expect(saved).toEqual(["one", "three", "two"]);
    expect(again.every((r) => r.saved && !r.error)).toBe(true);
  });

  it("a row saved during the import makes a later row with the same target a duplicate", async () => {
    const rows = discoveryRows([found({ id: "a" }), found({ id: "b" })], "ssh1", []);
    const save = vi.fn(async () => {});
    const out = await importRows(rows, { id: "ssh1", vault_id: "personal" }, [], save);
    expect(save).toHaveBeenCalledTimes(1);
    expect(out.map((r) => [r.saved ?? false, r.duplicate])).toEqual([[true, false], [false, true]]);
  });

  it("preselects importable rows, read-only on, named after Coolify when it can", () => {
    const rows = discoveryRows(
      [found(), found({ id: "c2", database: "blog", ...at(2) }), found({ id: "c3", target: null }), found({ id: "c4", label: "Shop / orders-db", database: "orders", ...at(4) })],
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

  it("offers the import footer only once there are rows, and only a retry after a failed or empty search", () => {
    const rows = discoveryRows([found()], "ssh1", []);
    expect(discoveryFooter("loading", [])).toBe("cancel");
    expect(discoveryFooter("error", [])).toBe("retry");
    expect(discoveryFooter("ready", [])).toBe("retry");
    expect(discoveryFooter("ready", rows)).toBe("import");
  });

  it("words the footnote from what the import did", async () => {
    const t = i18n.getFixedT("en");
    const existing = [dbHost({ port: 4, database: { engine: "postgres", database: "four" } })];
    const rows = discoveryRows(
      [found({ id: "a", database: "one", ...at(1) }), found({ id: "b", database: "two", ...at(2) }), found({ id: "c", database: "three", ...at(3) }), found({ id: "d", database: "four", ...at(4) })],
      "ssh1",
      existing,
    );
    expect(discoveryFootnote(rows, "bastion", t)).toBe(
      "Nothing is saved until you import. Each database connects through bastion and is saved in its vault. Already imported, skipped: 1.",
    );

    const fail = (names: string[]) => async (host: { data: { database?: { database?: string } } }) => {
      if (names.includes(host.data.database!.database!)) throw new Error("disk full");
    };
    const one = await importRows(rows, { id: "ssh1", vault_id: "personal" }, existing, fail(["two"]));
    expect(discoveryFootnote(one, "bastion", t)).toBe("Imported: 2. Not imported: disk full. Import tries it again. Already imported, skipped: 1.");
    expect(one.filter(importable).map((r) => r.found.database)).toEqual(["two"]);

    const two = await importRows(rows, { id: "ssh1", vault_id: "personal" }, existing, fail(["two", "three"]));
    expect(discoveryFootnote(two, "bastion", t)).toBe(
      "Imported: 1. Not imported: 2. Each row says why; Import tries them again. Already imported, skipped: 1.",
    );
  });

  describe("installed on the host", () => {
    const port = (p: number) => ({ id: `native:mariadb:127.0.0.1:${p}`, ...at(p, "native") });

    it("a server row becomes one host on its address that shows every database", () => {
      const row = discoveryRows([installed()], "ssh1", [])[0];
      const host = discoveredHost(row.found, row.choice, { id: "ssh1", vault_id: "personal" })!;
      expect(host.data).toMatchObject({ host: "127.0.0.1", port: 3306, name: "MariaDB 3306" });
      expect(host.data.database).toMatchObject({ engine: "mariadb", database: undefined, container: undefined, show_all_databases: true });
      expect(host.data.jump_hosts?.[0].connection_id).toBe("ssh1");
    });

    it("a server row is named after its engine and port, not its default database", () => {
      const pg = installed({ engine: "postgres", database: "app", ...port(5433) });
      expect(discoveryRows([pg], "ssh1", [])[0].choice.name).toBe("PostgreSQL 5433");
    });

    it("server rows are chosen unless already imported", () => {
      const saved = dbHost({ port: 3306, database: { engine: "mariadb" } });
      const rows = discoveryRows([installed(), installed(port(3307))], "ssh1", [saved]);
      expect(rows.map((r) => [r.duplicate, r.choice.selected])).toEqual([[true, false], [false, true]]);
    });

    it("isDuplicate matches a saved server by engine, host and port, not by its default database", () => {
      const saved = dbHost({ port: 3306, database: { engine: "mariadb", database: "shop" } });
      expect(isDuplicate(installed(), "ssh1", [saved])).toBe(true);
      expect(isDuplicate(installed({ database: "blog" }), "ssh1", [saved])).toBe(true);
      expect(isDuplicate(installed({ engine: "mysql" }), "ssh1", [saved])).toBe(true);
      expect(isDuplicate(installed({ engine: "postgres" }), "ssh1", [saved])).toBe(false);
      expect(isDuplicate(installed(port(3307)), "ssh1", [saved])).toBe(false);
      expect(isDuplicate(installed(), "ssh2", [saved])).toBe(false);
      const pg = dbHost({ port: 5432, database: { engine: "postgres", database: "app" } });
      expect(isDuplicate(installed({ engine: "postgres", database: "postgres", ...at(5432, "native") }), "ssh1", [pg])).toBe(true);
    });

    it("a server that may be a container's port is offered but not chosen", () => {
      const rows = discoveryRows([installed(), installed({ ...port(5432), engine: "postgres", process: null, uncertain: true })], "ssh1", []);
      expect(rows.map((r) => [r.duplicate, r.choice.selected])).toEqual([[false, true], [false, false]]);
      expect(importable({ ...rows[1], choice: { ...rows[1].choice, selected: true } })).toBe(true);
    });
  });

  it("the native route line does not repeat the row's subtitle, in any language", () => {
    const files = import.meta.glob("../../../i18n/locales/*/database.json", { eager: true }) as Record<string, { default: Record<string, unknown> }>;
    expect(Object.keys(files).length).toBeGreaterThanOrEqual(10);
    for (const [lng, { default: text }] of Object.entries(files)) {
      const find = (o: Record<string, unknown>): Record<string, unknown> | undefined =>
        (o.discover as Record<string, unknown>) ?? Object.values(o).filter((v) => v && typeof v === "object").map((v) => find(v as Record<string, unknown>)).find(Boolean);
      const discover = find(text)!;
      const subtitle = String(discover.native).toLowerCase();
      const route = String((discover.via as Record<string, string>).native).toLowerCase();
      expect(route.includes(subtitle), `${lng}: ${route}`).toBe(false);
      expect(discover.containersSkipped, lng).toBeTypeOf("string");
      expect(discover.nativeUncertain, lng).toBeTypeOf("string");
    }
  });
});
