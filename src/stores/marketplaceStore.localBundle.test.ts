import { test, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  loaded: [] as { id: string; name: string; version: string }[],
  loadPlugin: vi.fn(),
  unloadPlugin: vi.fn(),
}));
vi.mock("@/services/pluginSync", () => ({ recordUserInstall: vi.fn(), recordUserUninstall: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "2.5.0" }));
vi.mock("@/i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("@/services/http", () => ({ appFetch: vi.fn() }));
vi.mock("@/plugins/runtime", () => ({
  getLoadedPlugins: () => h.loaded,
  loadPlugin: h.loadPlugin,
  unloadPlugin: h.unloadPlugin,
}));
vi.mock("@/plugins/importPluginModule", () => ({
  importPluginModule: vi.fn(async () => ({ default: () => {} })),
  pluginRegisterOf: (mod: { default?: unknown }) => mod.default,
  injectPluginStyle: vi.fn(),
}));

import { useMarketplaceStore, readLocalBundle, PluginInstallManagedError, type LocalPluginBundle } from "./marketplaceStore";
import { usePolicyStore } from "./policyStore";
import { PluginBundleError, pluginInstallErrorMessage } from "@/plugins/installErrors";
import { MinAppVersionError } from "@/plugins/version";

const manifestText = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ id: "navy", name: "Navy", version: "1.0.0", permissions: ["theme:register"], ...over });

function bundleFiles(manifest: string, css: string | null = null) {
  h.invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "plugin_read_bundle") return { manifest, indexJs: "export default () => {}", css };
    return undefined;
  });
}

const setPolicy = (policy: Record<string, unknown>) => usePolicyStore.setState({ machine: { policy, defaults: {} } });

const localBundle = (cssText?: string): LocalPluginBundle => ({
  manifest: JSON.parse(manifestText()),
  manifestText: manifestText(),
  jsText: "export default () => {}",
  cssText,
});

const writes = () => h.invoke.mock.calls.filter(([cmd, args]) => cmd === "plugin_write_file" && args.id === "navy").map(([, args]) => args.filename);

beforeEach(() => {
  vi.clearAllMocks();
  h.invoke.mockResolvedValue(undefined);
  h.loaded = [];
  useMarketplaceStore.setState({ installedMeta: [], installing: new Set() });
  setPolicy({});
});

test("reads a valid bundle without writing or loading anything", async () => {
  bundleFiles(manifestText(), ".tile{}");
  const bundle = await readLocalBundle("/tmp/navy.zip");
  expect(bundle.manifest.id).toBe("navy");
  expect(bundle.cssText).toBe(".tile{}");
  expect(h.invoke).toHaveBeenCalledWith("plugin_read_bundle", { path: "/tmp/navy.zip" });
  expect(h.invoke.mock.calls.some(([cmd]) => cmd === "plugin_write_file")).toBe(false);
  expect(h.loadPlugin).not.toHaveBeenCalled();
});

test.each([
  ["an unreadable archive", null, "unreadable"],
  ["a manifest that is not JSON", "{not json", "badManifest"],
  ["a manifest that is not an object", "null", "badManifest"],
  ["a manifest without permissions", manifestText({ permissions: undefined }), "badManifest"],
  ["a manifest with non-string permissions", manifestText({ permissions: [1] }), "badManifest"],
  ["an id that escapes the plugins folder", manifestText({ id: "../evil" }), "badId"],
  ["an uppercase id", manifestText({ id: "Navy" }), "badId"],
  ["the reserved meta id", manifestText({ id: "__meta__" }), "badId"],
])("rejects %s", async (_label, manifest, problem) => {
  if (manifest === null) h.invoke.mockRejectedValue("invalid Zip archive");
  else bundleFiles(manifest);
  const err = await readLocalBundle("/tmp/x.zip").catch((e: unknown) => e);
  expect(err).toBeInstanceOf(PluginBundleError);
  expect((err as PluginBundleError).problem).toBe(problem);
  expect(pluginInstallErrorMessage(err, "fallback").key).toBe(`settings.plugins.install.bundle.${problem}`);
});

test("rejects a bundle that needs a newer app", async () => {
  bundleFiles(manifestText({ minAppVersion: "9.0.0" }));
  await expect(readLocalBundle("/tmp/x.zip")).rejects.toBeInstanceOf(MinAppVersionError);
});

test("installs a local bundle as an unverified local plugin", async () => {
  await useMarketplaceStore.getState().installLocalPlugin(localBundle(".tile{}"));

  expect(writes()).toEqual(["manifest.json", "index.js", "voltius.css"]);
  expect(h.loadPlugin).toHaveBeenCalledOnce();
  expect(useMarketplaceStore.getState().installedMeta).toEqual([
    { id: "navy", version: "1.0.0", sourceId: "local", hash: null },
  ]);
  expect(useMarketplaceStore.getState().installing.size).toBe(0);
});

test("replacing a plugin clears its folder first, so a dropped stylesheet does not linger", async () => {
  h.loaded = [{ id: "navy", name: "Navy", version: "0.9.0" }];
  useMarketplaceStore.setState({ installedMeta: [{ id: "navy", version: "0.9.0", sourceId: "voltius", hash: "abc" }] });

  await useMarketplaceStore.getState().installLocalPlugin(localBundle());

  const order = h.invoke.mock.calls.map(([cmd]) => cmd);
  expect(order.indexOf("plugin_delete")).toBeLessThan(order.indexOf("plugin_write_file"));
  expect(writes()).toEqual(["manifest.json", "index.js"]);
  expect(h.unloadPlugin).toHaveBeenCalledWith("navy");
  expect(useMarketplaceStore.getState().installedMeta).toEqual([
    { id: "navy", version: "1.0.0", sourceId: "local", hash: null },
  ]);
});

test.each([
  ["installs are turned off", { "plugins.allowInstall": false }],
  ["the id is pushed by policy", { "plugins.install": ["navy"] }],
])("refuses a local install when %s, even over an installed plugin", async (_label, policy) => {
  setPolicy(policy);
  h.loaded = [{ id: "navy", name: "Navy", version: "0.9.0" }];
  await expect(useMarketplaceStore.getState().installLocalPlugin(localBundle())).rejects.toBeInstanceOf(PluginInstallManagedError);
  expect(h.invoke).not.toHaveBeenCalled();
});

test("scanning several new plugin folders records every one of them", async () => {
  h.invoke.mockImplementation(async (cmd: string, args: { id?: string; filename?: string }) => {
    if (cmd === "plugins_list_installed") return ["__meta__", "alpha", "beta"];
    if (cmd === "plugin_read_file" && args.filename === "manifest.json") {
      return JSON.stringify({ id: args.id, name: args.id, version: "1.0.0", permissions: [] });
    }
    if (cmd === "plugin_read_file" && args.filename === "index.js") return "export default () => {}";
    if (cmd === "plugin_read_file") throw new Error("missing");
    return undefined;
  });

  await useMarketplaceStore.getState().scanLocal();

  expect(useMarketplaceStore.getState().installedMeta.map((m) => [m.id, m.sourceId])).toEqual([
    ["alpha", "local"],
    ["beta", "local"],
  ]);
});
