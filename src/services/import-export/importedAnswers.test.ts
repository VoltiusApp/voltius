// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection, LoginScript } from "@/types";
import { findDupes } from "./context";
import { fromJSON, type ConnectionExport } from "./formats";
import { addAnswers, answersTargets } from "./importedAnswers";

const storeSecret = vi.hoisted(() => vi.fn(async (_key: string, _value: string) => {}));
vi.mock("@/services/vault", () => ({ storeSecret }));

const answer: LoginScript = { id: "a", expect: "assword:", send: "", source: "secret" };
const host = (over: Partial<Connection>) =>
  ({ id: "h1", host: "192.0.2.1", port: 23, username: "", connection_type: "telnet", tags: [], ...over }) as Connection;
const session = (over: Partial<ConnectionExport> = {}) =>
  ({ host: "192.0.2.1", port: 23, username: "", connection_type: "telnet", tags: [], _match_address: true, login_steps: [answer], login_secrets: "sealed", ...over }) as ConnectionExport;

const dupes = (hosts: Connection[]) => findDupes(
  { existingConnections: hosts, existingKeys: [], existingIdentities: [], existingSnippets: [], existingPfRules: [] }, "personal",
);
const target = (hosts: Connection[], ...sessions: ConnectionExport[]) => [...answersTargets(sessions, dupes(hosts)).values()];

beforeEach(() => {
  storeSecret.mockReset().mockResolvedValue(undefined);
});

describe("a session with Logon Actions", () => {
  it("is found again although the host got a user name since", () => {
    const h = host({ username: "admin" });
    expect(dupes([h]).connection(session())).toBe("h1");
    expect(target([h], session())).toEqual([{ host: h }]);
  });

  it.each([
    ["another port", { port: 2323 }],
    ["another protocol", { connection_type: "ssh" as const }],
    ["another vault", { vault_id: "team" }],
    ["a deleted host", { deleted_at: "2026-12-30T00:00:00Z", username: "admin" }],
  ])("is new next to a host with %s", (_what, over) => {
    expect(dupes([host(over)]).connection(session())).toBeUndefined();
    expect(target([host(over)], session())).toEqual([]);
  });

  it("matches an SSH host saved without a protocol", () => {
    const h = host({ connection_type: undefined, port: 22, username: "admin" });
    expect(target([h], session({ connection_type: "ssh", port: 22 }))).toEqual([{ host: h }]);
  });

  it("is listed, not guessed, when several hosts or sessions have the address", () => {
    const two = [host({ username: "a" }), host({ id: "h2", username: "b" })];
    expect(target(two, session())).toEqual([{ notice: "logonActionsHosts" }]);
    // A duplicate, but without an id that could be replaced or linked to.
    expect(dupes(two).hasConnection(session())).toBe(true);
    expect(dupes(two).connection(session())).toBeUndefined();
    expect(target([host({})], session(), session())).toEqual([{ notice: "logonActionsHosts" }, { notice: "logonActionsHosts" }]);
  });

  it("with another user name is another login", () => {
    const h = host({ username: "admin" });
    expect(dupes([h]).hasConnection(session({ username: "root" }))).toBe(false);
    expect(target([h], session({ username: "admin" }), session({ username: "root" }))).toEqual([{ host: h }]);
  });

  it("on a serial port matches only when the port is known", () => {
    const h = host({ connection_type: "serial", serial_port: "COM1" });
    expect(target([h], session({ connection_type: "serial", serial_port: "COM1" }))).toEqual([{ host: h }]);
    const blank = host({ connection_type: "serial", serial_port: "" });
    expect(target([blank], session({ connection_type: "serial", serial_port: "" }))).toEqual([]);
  });

  it("never replaces answers the host already has", () => {
    expect(target([host({ login_scripts: [{ id: "x", expect: "", send: "ls" }] })], session())).toEqual([{ notice: "logonActionsKept" }]);
  });
});

it("other imports still tell hosts apart by user name", () => {
  expect(dupes([host({ username: "admin" })]).connection(session({ _match_address: undefined }))).toBeUndefined();
});

describe("addAnswers", () => {
  const storeWith = (...found: (Connection | undefined)[]) => {
    let last: Connection | undefined;
    return { find: vi.fn(() => (last = found.length ? found.shift() : last)), patch: vi.fn(async () => {}) };
  };

  it("saves the passwords first and changes only the answers", async () => {
    const h = host({});
    const store = storeWith(h);
    storeSecret.mockImplementation(async () => expect(store.patch).not.toHaveBeenCalled());
    await addAnswers("h1", session({ name: "renamed" }), store);
    expect(storeSecret).toHaveBeenCalledWith("login_secrets:h1", "sealed");
    expect(store.patch).toHaveBeenCalledWith(h, { login_scripts: undefined, login_steps: [answer] });
  });

  it("saves no answers when their passwords could not be saved", async () => {
    storeSecret.mockRejectedValue(new Error("locked"));
    const store = storeWith(host({}));
    await expect(addAnswers("h1", session(), store)).rejects.toThrow("locked");
    expect(store.patch).not.toHaveBeenCalled();
  });

  it("builds on the host as it is now, not as it was in the review", async () => {
    const edited = host({ name: "edited meanwhile" });
    const store = storeWith(host({}), edited);
    await addAnswers("h1", session(), store);
    expect(store.patch).toHaveBeenCalledWith(edited, expect.anything());
  });

  it.each([
    ["is gone", undefined],
    ["has answers by now", host({ login_steps: [answer] })],
  ])("touches nothing when the host %s", async (_what, now) => {
    const store = storeWith(now);
    await expect(addAnswers("h1", session(), store)).rejects.toThrow();
    expect(storeSecret).not.toHaveBeenCalled();
    expect(store.patch).not.toHaveBeenCalled();
  });
});

it("a file can't aim answers at a host that is already there", () => {
  const { connections } = fromJSON(JSON.stringify({ version: 1, connections: [session()] }));
  expect(connections[0]).not.toHaveProperty("_match_address");
  expect(target([host({ username: "admin" })], connections[0])).toEqual([]);
});
