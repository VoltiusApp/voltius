import { describe, expect, test } from "vitest";
import type { Connection, Identity } from "@/types";
import type { Can } from "./credentialScope";
import { jumpKeepsItsRoute, loginSentElsewhere, mayPickIdentity } from "./identityUse";

const ops = { id: "i1", name: "ops", username: "deploy", vault_id: "team-1" } as Identity;
const open = { id: "i2", name: "open", username: "deploy", vault_id: "team-1" } as Identity;
const loaded = (...hosts: Connection[]) => ({ hosts, identity: (id: string) => [ops, open].find((i) => i.id === id) });
const hidden: Can = (permission, _vault, id) => !(permission === "VIEW_SECRETS" && id === "i1");
const host = { id: "c1", host: "db-01", port: 22, username: "root", vault_id: "team-1", identity_id: "i1" } as Connection;
const moved = (after: object, before = host) => loginSentElsewhere(hidden, loaded(before), before, { ...host, ...after })?.id;

describe("mayPickIdentity", () => {
  const other = { ...host, identity_id: undefined };
  const cannotEdit: Can = (permission, vault, id) => hidden(permission, vault, id) && permission !== "EDIT_CONNECTIONS";

  test("a hidden identity is only for a host whose address someone else controls", () => {
    expect(mayPickIdentity(hidden, ops, other)).toBe(false);
    expect(mayPickIdentity(cannotEdit, ops, other)).toBe(true);
    expect(mayPickIdentity(hidden, open, host)).toBe(true);
  });

  test("the host's own identity can be picked again", () => {
    expect(mayPickIdentity(hidden, ops, host)).toBe(true);
  });
});

describe("loginSentElsewhere", () => {
  test("a host already using the identity can still be renamed", () => {
    expect(moved({ name: "Database", tags: ["prod"] })).toBeUndefined();
  });

  test("unset options spelled differently are no change", () => {
    expect(moved({ connection_type: "ssh", login_scripts: [], jump_hosts: undefined, web_secure: false, rdp: { domain: "", view_only: false }, proxy: { mode: "direct" } })).toBeUndefined();
  });

  test.each([
    { host: "mine.example" }, { port: 2222 }, { connection_type: "telnet" }, { proxy: { mode: "socks5", host: "mine.example" } },
    { jump_hosts: [{ id: "j", connection_id: "c9" }] }, { login_scripts: [{ id: "s", expect: "", send: "", source: "password" }] },
  ])("it cannot be sent elsewhere: %o", (change) => {
    expect(moved(change)).toBe("i1");
  });

  test("a new link or a new host is refused, also through a gateway", () => {
    expect(moved({}, { ...host, identity_id: "i2" })).toBe("i1");
    expect(loginSentElsewhere(hidden, loaded(), undefined, host)?.id).toBe("i1");
    expect(loginSentElsewhere(hidden, loaded(), undefined, { host: "h", rdp_gateway: { host: "gw", identity_id: "i1" } })?.id).toBe("i1");
  });

  test("an identity whose secrets are visible goes anywhere", () => {
    expect(moved({ identity_id: "i2", host: "mine.example" })).toBeUndefined();
  });

  test("options that change neither the address nor the sign-in are free", () => {
    const db = { ...host, connection_type: "database", database: { engine: "postgres", database: "app" } } as Connection;
    expect(moved({ ...db, database: { engine: "postgres", database: "app", read_only: true, environment: "production", shown_databases: ["app"] } }, db)).toBeUndefined();
    expect(moved({ ...db, database: { engine: "postgres", database: "app", tls_mode: "disable" } }, db)).toBe("i1");
    const rdp = { ...host, connection_type: "rdp" } as Connection;
    expect(moved({ ...rdp, rdp: { view_only: true } }, rdp)).toBeUndefined();
    expect(moved({ ...rdp, rdp: { kdc: "mine.example" } }, rdp)).toBe("i1");
  });
});

test.each([["ftp", "ftp_secure"], ["web", "web_secure"]])("a hidden password is not sent in the clear by an %s host", (connection_type, secure) => {
  const saved = { ...host, connection_type, [secure]: true } as Connection;
  expect(moved({ ...saved, [secure]: false }, saved)).toBe("i1");
});

describe("jump hosts", () => {
  const bastion = { ...host, id: "j1", host: "bastion", identity_id: "i1" } as Connection;
  const mine = { ...host, id: "m1", host: "mine.example", identity_id: undefined, vault_id: "personal" } as Connection;
  const via = (...ids: string[]) => ids.map((id) => ({ id, connection_id: id }));
  const added = (after: object) => loginSentElsewhere(hidden, loaded(bastion, mine), undefined, { host: "x", port: 22, ...after })?.id;

  test("a new host may jump over a bastion the way the bastion itself is reached", () => {
    expect(added({ jump_hosts: via("j1") })).toBeUndefined();
    expect(added({ jump_hosts: via("j1", "m1") })).toBeUndefined();
  });

  test("but not with a server or proxy of one's own in front of it", () => {
    expect(added({ jump_hosts: via("m1", "j1") })).toBe("i1");
    expect(added({ jump_hosts: via("j1"), proxy: { mode: "socks5", host: "mine.example" } })).toBe("i1");
  });

  test("a bastion that signs in with its own hidden password counts too", () => {
    const own = { ...bastion, identity_id: undefined } as Connection;
    const cannotView: Can = (permission, _vault, id) => !(permission === "VIEW_SECRETS" && id === "j1");
    expect(loginSentElsewhere(cannotView, loaded(own, mine), undefined, { host: "x", port: 22, jump_hosts: via("m1", "j1") })?.id).toBe("j1");
  });

  test("changing a jump host's address reroutes the hosts behind it, renaming it does not", () => {
    const hop = { ...host, id: "k1", host: "hop", identity_id: undefined } as Connection;
    const behind = { ...host, jump_hosts: via("k1") } as Connection;
    const all = loaded(hop, behind);
    expect(loginSentElsewhere(hidden, all, hop, { ...hop, host: "mine.example" })?.id).toBe("i1");
    expect(loginSentElsewhere(hidden, all, hop, { ...hop, name: "Hop" })).toBeUndefined();
  });

  test("the first jump host's own proxy decides, as when connecting", () => {
    const proxy = { mode: "socks5", host: "mine.example" } as const;
    const hop = { ...host, id: "k1", host: "hop", identity_id: undefined } as Connection;
    const behind = { ...host, jump_hosts: via("k1") } as Connection;
    expect(loginSentElsewhere(hidden, loaded(hop, behind), hop, { ...hop, proxy })?.id).toBe("i1");
    const proxied = { ...bastion, proxy } as Connection;
    expect(loginSentElsewhere(hidden, loaded(proxied), undefined, { host: "x", port: 22, jump_hosts: via("j1") })).toBeUndefined();
  });

  test("tells whether a jump host keeps its own route", () => {
    const all = loaded(bastion, mine);
    expect(jumpKeepsItsRoute({ ...mine, jump_hosts: via("j1") } as Connection, 0, bastion, all)).toBe(true);
    expect(jumpKeepsItsRoute({ ...mine, jump_hosts: via("m1", "j1") } as Connection, 1, bastion, all)).toBe(false);
  });
});
