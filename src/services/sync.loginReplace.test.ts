// @vitest-environment jsdom
import { test, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ invoke: vi.fn(), appFetch: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
vi.mock("@/services/http", () => ({ appFetch: h.appFetch }));
vi.mock("@/services/teamDataManager", () => ({ onTeamLogin: vi.fn(async () => {}) }));

import { getSyncState, mergeRemotesInto, replaceWithPayloads, syncOnLogin, syncOnLoginReplace, ENTITY_FILES } from "./sync";
import { useSubscriptionStore } from "@/stores/subscriptionStore";
import { useSyncPrefsStore } from "@/stores/syncPrefsStore";
import { setVaultKey } from "@/services/vault";
import { GLOBAL_PROXY_PASSWORD_KEY as PROXY_KEY } from "@/services/teamVaultSecretKeys";

function jwt(expOffsetSec: number): string {
  const b64 = (o: unknown) => btoa(JSON.stringify(o));
  return `${b64({ alg: "none" })}.${b64({ exp: Math.floor(Date.now() / 1000) + expOffsetSec })}.sig`;
}

const okJson = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const notFound = { ok: false, status: 404, json: async () => ({}) };
const emptyEntityFiles = () => Object.fromEntries(ENTITY_FILES.map((f) => [f, "[]"]));

// Assembled so secret scanners don't read the fixtures as credentials.
const LOCAL_HOST_KEY = ["password", "local-host"].join(":");
const REMOTE_HOST_KEY = ["password", "remote-host"].join(":");

const LOCAL_SECRETS = { [PROXY_KEY]: "proxy-pw", [LOCAL_HOST_KEY]: "old" };
const LOCAL_CLOCKS = { [PROXY_KEY]: "2026-01-01T00:00:00.000Z", [LOCAL_HOST_KEY]: "2026-01-01T00:00:00.000Z" };

function serve() {
  const imports: Array<{ secrets: Record<string, string>; secretClocks: Record<string, string>; readSecretClocks: Record<string, string> | null }> = [];
  h.invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    switch (cmd) {
      case "keychain_get":
        if (args?.key === "server_url") return "https://sync.example.com";
        if (args?.key === "jwt") return jwt(3600);
        if (args?.key === "account_id") return "account-1";
        return null;
      case "state_export_raw":
        return { files: emptyEntityFiles(), secrets: LOCAL_SECRETS, secret_clocks: LOCAL_CLOCKS };
      case "backup_decrypt":
        return {
          files: emptyEntityFiles(),
          secrets: { [REMOTE_HOST_KEY]: "new" },
          secret_clocks: { [REMOTE_HOST_KEY]: "2026-02-01T00:00:00.000Z" },
        };
      case "backup_export":
        return [];
      case "state_import":
        imports.push(args as (typeof imports)[number]);
        return undefined;
      default:
        return cmd.endsWith("_list") ? [] : null;
    }
  });
  h.appFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/v1/sync/devices")) {
      return okJson({ devices: [{ device_id: "remote-1", metadata: {}, updated_at: "2030-01-01T00:00:00.000Z" }] });
    }
    if (url.includes("/v1/sync/blob?device_id=remote-1")) return okJson({ blob: btoa("x") });
    if (url.endsWith("/v1/sync/blob") && init?.method === "PUT") return okJson({});
    return notFound;
  });
  return imports;
}

beforeEach(() => {
  h.invoke.mockReset();
  h.appFetch.mockReset();
  useSubscriptionStore.setState({ isPro: true });
  useSyncPrefsStore.setState({ syncTypes: {}, excludedIds: [], syncSettingDomains: {}, settingSyncOverrides: {} });
  localStorage.setItem("voltius.device_id", "local-device");
  setVaultKey([1, 2, 3]);
});

test("a replacing login keeps the device-only global proxy password and nothing else local", async () => {
  const imports = serve();

  await syncOnLoginReplace();

  expect(imports).toHaveLength(1);
  expect(imports[0].secrets).toEqual({ [PROXY_KEY]: "proxy-pw", [REMOTE_HOST_KEY]: "new" });
  expect(imports[0].secretClocks[PROXY_KEY]).toBe(LOCAL_CLOCKS[PROXY_KEY]);
  expect(imports[0].readSecretClocks).toBeNull();
});

test("once the proxy setting syncs, its password is the account's to restore, not the device's", async () => {
  useSyncPrefsStore.getState().setSettingSync("appSettings.proxy", true);
  const imports = serve();

  await syncOnLoginReplace();

  expect(imports[0].secrets).toEqual({ [REMOTE_HOST_KEY]: "new" });
});

test("replace_flow_shared: replacing with given payloads keeps only them and the device-only secrets", async () => {
  const imports = serve();
  const remote = {
    files: { ...emptyEntityFiles(), "connections.json": JSON.stringify([{ id: "r", updated_at: "1", clocks: { name: "1" }, name: "r" }]) },
    secrets: { [REMOTE_HOST_KEY]: "new" },
    secret_clocks: { [REMOTE_HOST_KEY]: "2026-02-01T00:00:00.000Z" },
  };

  await replaceWithPayloads([["peer-1", remote]]);

  expect(imports).toHaveLength(1);
  expect(imports[0].secrets).toEqual({ [PROXY_KEY]: "proxy-pw", [REMOTE_HOST_KEY]: "new" });
  expect(JSON.parse((imports[0] as unknown as { files: Record<string, string> }).files["connections.json"]).map((e: { id: string }) => e.id)).toEqual(["r"]);
  expect(h.appFetch.mock.calls.some(([url]) => String(url).includes("/v1/sync/"))).toBe(false);
});

test.each([["launch", syncOnLogin], ["replacing login", syncOnLoginReplace]])(
  "a free account with no team never asks for a personal blob on %s",
  async (_, login) => {
    useSubscriptionStore.setState({ isPro: false });
    serve();

    await login();

    expect(h.appFetch.mock.calls.filter(([url]) => String(url).includes("/v1/sync/"))).toEqual([]);
    expect(getSyncState().status).not.toBe("error");
  },
);

// #1080: a pre-0.90 build syncs a database host back as "ssh" without its settings, under the same clocks.
const dbSettings = { engine: "postgres", database: "shop" };
const hostBlob = (row: Record<string, unknown>) => ({
  files: {
    ...emptyEntityFiles(),
    "connections.json": JSON.stringify([{ id: "db", updated_at: "1", clocks: { connection_type: "1", database: "1" }, ...row }]),
  },
  secrets: {},
  secret_clocks: {},
});
const oldPhoneBlob = hostBlob({ connection_type: "ssh" });
const desktopBlob = hostBlob({ connection_type: "database", database: dbSettings });
const hostIn = (payload: { files: Record<string, string> }) =>
  JSON.parse(payload.files["connections.json"]).find((e: { id: string }) => e.id === "db");

test("replace_flow_shared: a blob from an older build does not strip what a newer blob carries", async () => {
  const imports = serve();

  await replaceWithPayloads([["old-phone", oldPhoneBlob], ["desktop", desktopBlob]]);

  expect(hostIn(imports[0] as unknown as { files: Record<string, string> })).toMatchObject({ connection_type: "database", database: dbSettings });
});

test("mergeRemotesInto: a host this device lacks keeps what the newer blob carries, whichever blob comes first", () => {
  const base = { files: emptyEntityFiles(), secrets: {} };
  for (const remotes of [[oldPhoneBlob, desktopBlob], [desktopBlob, oldPhoneBlob]]) {
    expect(hostIn(mergeRemotesInto(base, remotes).payload)).toMatchObject({ connection_type: "database", database: dbSettings });
  }
});
