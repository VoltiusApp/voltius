// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { Connection, Identity } from "@/types";

const h = vi.hoisted(() => ({ identities: [] as unknown[], connections: [] as unknown[] }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k}:${JSON.stringify(o)}` : k) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@/hooks/useAllIdentities", () => ({ useAllIdentities: () => h.identities }));
vi.mock("@/hooks/useAllConnections", () => ({ useAllConnections: () => h.connections }));
vi.mock("@/utils/localeFormat", () => ({ formatList: (items: string[]) => items.join(", ") }));

import { useKeyInUseNote } from "./useKeyInUseNote";

const identity = (id: string, key_id?: string) => ({ id, name: id, username: "root", key_id }) as Identity;
const host = (id: string, over: Partial<Connection> = {}) => ({ id, name: id, username: "root", host: "h", port: 22, ...over }) as Connection;
const note = (...ids: string[]) => renderHook(() => useKeyInUseNote()).result.current(ids);
const inUse = (names: string) => `keychain.common.keyInUse:${JSON.stringify({ names })}`;

beforeEach(() => {
  h.identities = [];
  h.connections = [];
});

test("a key nothing signs in with needs no note", () => {
  h.identities = [identity("other", "k2"), identity("password-only")];
  h.connections = [host("web"), host("db", { key_id: "k2" })];
  expect(note("k1")).toBeNull();
});

test("names the identities, their hosts and the hosts that use the key directly", () => {
  h.identities = [identity("admin", "k1")];
  h.connections = [host("web", { identity_id: "admin" }), host("db", { key_id: "k1" }), host("free")];
  expect(note("k1")).toBe(inUse("admin, web, db"));
});

test("an identity on a host wins over the host's own key, unless the identity is gone", () => {
  h.identities = [identity("other", "k2")];
  h.connections = [host("web", { identity_id: "other", key_id: "k1" }), host("db", { identity_id: "gone", key_id: "k1" })];
  expect(note("k1")).toBe(inUse("db"));
});

test("hosts that aren't SSH sign in without the identity's key", () => {
  h.identities = [identity("admin", "k1")];
  h.connections = [
    host("win", { identity_id: "admin", connection_type: "rdp" }),
    host("pg", { identity_id: "admin", connection_type: "database" }),
    host("web", { identity_id: "admin", connection_type: "ssh" }),
  ];
  expect(note("k1")).toBe(inUse("admin, web"));
});

test("what is deleted along with the key is not listed, but its hosts are", () => {
  h.identities = [identity("admin", "k1")];
  h.connections = [host("web", { identity_id: "admin" })];
  expect(note("k1", "admin")).toBe(inUse("web"));
  h.connections = [];
  expect(note("k1", "admin")).toBeNull();
});

test("a long list is cut off with a count", () => {
  h.connections = Array.from({ length: 7 }, (_, i) => host(`h${i}`, { key_id: "k1" }));
  expect(note("k1")).toContain("h0, h1, h2, h3, h4 ");
  expect(note("k1")).toContain('\\"count\\":2');
  expect(note("k1")).not.toContain("h5");
});
