import { describe, expect, test } from "vitest";
import type { Connection, Identity } from "@/types";
import type { Can } from "./credentialScope";
import { identitySentElsewhere, mayPickIdentity } from "./identityUse";

const ops = { id: "i1", name: "ops", username: "deploy", vault_id: "team-1" } as Identity;
const open = { id: "i2", name: "open", username: "deploy", vault_id: "team-1" } as Identity;
const find = (id: string) => [ops, open].find((i) => i.id === id);
const hidden: Can = (permission, _vault, id) => !(permission === "VIEW_SECRETS" && id === "i1");
const host = { id: "c1", host: "db-01", port: 22, username: "root", vault_id: "team-1", identity_id: "i1" } as Connection;
const moved = (after: object, before: object | undefined = host) => identitySentElsewhere(hidden, find, before, { ...host, ...after })?.id;

describe("mayPickIdentity", () => {
  const cannotEdit: Can = (permission, vault, id) => hidden(permission, vault, id) && permission !== "EDIT_CONNECTIONS";

  test("a hidden identity is only for a host whose address someone else controls", () => {
    expect(mayPickIdentity(hidden, ops, host)).toBe(false);
    expect(mayPickIdentity(cannotEdit, ops, host)).toBe(true);
    expect(mayPickIdentity(hidden, open, host)).toBe(true);
  });
});

describe("identitySentElsewhere", () => {
  test("a host already using the identity can still be renamed", () => {
    expect(moved({ name: "Database", tags: ["prod"] })).toBeUndefined();
  });

  test("unset options spelled differently are no change", () => {
    expect(moved({ connection_type: "ssh", login_scripts: [], jump_hosts: undefined, web_secure: false, rdp: { domain: "", view_only: false } })).toBeUndefined();
  });

  test.each([
    { host: "mine.example" }, { port: 2222 }, { connection_type: "telnet" }, { proxy: { mode: "socks5", host: "mine.example" } },
    { jump_hosts: [{ id: "j", connection_id: "c9" }] }, { login_scripts: [{ id: "s", expect: "", send: "", source: "password" }] },
  ])("it cannot be sent elsewhere: %o", (change) => {
    expect(moved(change)).toBe("i1");
  });

  test("a new link or a new host is refused, also through a gateway", () => {
    expect(moved({}, { ...host, identity_id: "i2" })).toBe("i1");
    expect(identitySentElsewhere(hidden, find, undefined, host)?.id).toBe("i1");
    expect(identitySentElsewhere(hidden, find, undefined, { host: "h", rdp_gateway: { host: "gw", identity_id: "i1" } })?.id).toBe("i1");
  });

  test("an identity whose secrets are visible goes anywhere", () => {
    expect(moved({ identity_id: "i2", host: "mine.example" })).toBeUndefined();
  });
});
