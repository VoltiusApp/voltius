import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, act, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  modal: null as null | { notes?: string[]; permissions: string[]; pluginName: string; onConfirm: () => void; onCancel: () => void },
  pick: vi.fn(),
  release: vi.fn(async () => {}),
  readLocalBundle: vi.fn(),
  installLocalPlugin: vi.fn(async () => {}),
  toast: vi.fn(),
  loaded: [] as { id: string; name: string; version: string }[],
}));

vi.mock("@/components/settings/sections/PluginPermissionModal", () => ({
  PluginPermissionModal: (props: NonNullable<typeof h.modal>) => { h.modal = props; return null; },
}));
vi.mock("@/services/importFile", () => ({ pickLocalFile: h.pick }));
vi.mock("@/services/appToast", () => ({ appToast: h.toast }));
vi.mock("@/plugins/runtime", () => ({ getLoadedPlugins: () => h.loaded }));
const state = {
  installing: new Set<string>(),
  installedMeta: [] as unknown[],
  installPlugin: vi.fn(),
  fetchManifest: vi.fn(),
  installLocalPlugin: h.installLocalPlugin,
};
vi.mock("@/stores/marketplaceStore", () => ({
  FIRST_PARTY_SOURCE: { id: "voltius" },
  readLocalBundle: h.readLocalBundle,
  useMarketplaceStore: Object.assign((sel: (s: typeof state) => unknown) => sel(state), { getState: () => state }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k} ${JSON.stringify(o)}` : k) }),
}));

import { usePluginInstaller } from "./usePluginInstaller";

const bundle = {
  manifest: { id: "navy", name: "Navy", version: "1.0.0", permissions: ["theme:register"] },
  manifestText: "{}",
  jsText: "js",
};

let api: ReturnType<typeof usePluginInstaller>;
function Host() {
  api = usePluginInstaller();
  return api.modal;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.modal = null;
  h.loaded = [];
  h.pick.mockResolvedValue({ path: "/tmp/navy.zip", name: "navy.zip", release: h.release });
  h.readLocalBundle.mockResolvedValue(bundle);
});
afterEach(cleanup);

test("a picked bundle is always reviewed, names the plugin it replaces, and installs on confirm", async () => {
  h.loaded = [{ id: "navy", name: "Navy", version: "0.9.0" }];
  const onInstalled = vi.fn();
  render(<Host />);
  act(() => api.startLocalInstall(onInstalled));

  await waitFor(() => expect(h.modal).not.toBeNull());
  expect(h.pick).toHaveBeenCalledWith({ extensions: ["zip"] });
  expect(h.readLocalBundle).toHaveBeenCalledWith("/tmp/navy.zip");
  expect(h.release).toHaveBeenCalledOnce();
  expect(h.modal!.pluginName).toBe("Navy");
  expect(h.modal!.permissions).toEqual(["theme:register"]);
  expect(h.modal!.notes).toEqual([
    "settings.plugins.installFromFile.localNote",
    `settings.plugins.installFromFile.replaces ${JSON.stringify({ name: "Navy", version: "0.9.0" })}`,
  ]);
  expect(h.installLocalPlugin).not.toHaveBeenCalled();

  act(() => h.modal!.onConfirm());
  await waitFor(() => expect(onInstalled).toHaveBeenCalledOnce());
  expect(h.installLocalPlugin).toHaveBeenCalledWith(bundle);
});

test("a cancelled pick reads nothing and opens no review", async () => {
  h.pick.mockResolvedValue(null);
  render(<Host />);
  act(() => api.startLocalInstall());
  await waitFor(() => expect(h.pick).toHaveBeenCalled());
  expect(h.readLocalBundle).not.toHaveBeenCalled();
  expect(h.modal).toBeNull();
});

test("a rejected bundle is reported and its staged copy still released", async () => {
  h.readLocalBundle.mockRejectedValue(new Error("not a zip"));
  render(<Host />);
  act(() => api.startLocalInstall());
  await waitFor(() => expect(h.toast).toHaveBeenCalled());
  expect(h.toast.mock.calls[0][0]).toBe("error");
  expect(h.release).toHaveBeenCalledOnce();
  expect(h.modal).toBeNull();
});
