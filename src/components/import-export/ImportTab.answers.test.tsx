import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Connection } from "@/types";
import type { ConnectionExport } from "@/services/import-export/formats";

const h = vi.hoisted(() => ({
  connections: [] as unknown[],
  patchConnection: vi.fn(async () => {}),
  saveConnection: vi.fn(async (data: object) => ({ id: "new", ...data })),
  deleteConnection: vi.fn(async () => {}),
  storeSecret: vi.fn(async () => {}),
  extract: vi.fn(),
  vaults: [] as { id: string; name: string }[],
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("/logo.svg?react", () => ({ default: () => null }));
vi.mock("@/services/vault", () => ({ storeSecret: h.storeSecret, getSecret: async () => null }));
vi.mock("@/services/clientHeaders", () => ({ clientVersion: async () => "1.0.0" }));
vi.mock("@/services/publicKeyStore", () => ({ loadPublicKeys: async () => new Map() }));
vi.mock("@/components/password-managers/PasswordManagerImport", () => ({ PasswordManagerImport: () => null }));
vi.mock("@/hooks/useWritableVaultIds", () => ({ useDefaultVaultId: () => "personal", resolveVaultIdForSave: (id: string) => id }));
vi.mock("./FileInputArea", () => ({ FileInputArea: () => null }));
vi.mock("./shared", () => ({
  ActionBtn: ({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) => <button onClick={onClick} disabled={disabled}>{label}</button>,
  VaultChipSelect: ({ onChange }: { onChange: (ids: string[]) => void }) => <button onClick={() => onChange(h.vaults.map((v) => v.id))}>all vaults</button>,
  useVaultList: () => h.vaults,
}));
vi.mock("@/services/import-export/importers", () => ({
  IMPORTERS: [{ key: "securecrt", label: "SecureCRT", hintKey: "hint", autoExtract: h.extract }],
  parseImport: vi.fn(),
}));
vi.mock("./useStores", () => {
  const none = async () => {};
  const slices = () => ({ connections: h.connections, identities: [], keys: [], folders: [], snippets: [], snippetFolders: [], pfRules: [] });
  let cached: ReturnType<typeof slices> | undefined;
  return {
    answersStore: { find: (id: string) => (h.connections as Connection[]).find((c) => c.id === id), patch: h.patchConnection },
    useStoreSlices: () => (cached?.connections === h.connections ? cached : (cached = slices())),
    useImportStores: () => ({ saveConnection: h.saveConnection }),
    useDeleteStores: () => ({ deleteConnection: h.deleteConnection }),
    useReloadFns: () => ({ loadConnections: none, loadIdentities: none, loadKeys: none, loadFolders: none, loadSnippets: none, loadSnippetFolders: none, loadPfRules: none }),
  };
});

import { useTeamStore } from "@/stores/teamStore";
import { ImportTab } from "./ImportTab";

const host = (id: string, username: string, vault_id = "personal") =>
  ({ id, vault_id, name: `Host ${id}`, host: "192.0.2.1", port: 23, username, connection_type: "telnet", tags: ["kept"] }) as Connection;
const steps = [{ id: "a", expect: "assword:", send: "", source: "secret" as const }];
const session: ConnectionExport = {
  name: "Switch", host: "192.0.2.1", port: 23, username: "", auth_type: "password", connection_type: "telnet", tags: [],
  _eid: "sc0", _match_address: true, login_steps: steps, login_secrets: "sealed",
} as ConnectionExport;

const bundle = {
  version: 1, exported_at: "", folders: [], connections: [session], identities: [], keys: [], snippets: [], portForwardingRules: [],
};

async function review(...hosts: Connection[]) {
  h.connections = hosts;
  h.extract.mockResolvedValue(bundle);
  render(<ImportTab defaultSource="securecrt" autoTrigger />);
  await screen.findAllByText("Switch");
}

const runImport = () => fireEvent.click(screen.getByText("importExport.import.importButton"));

beforeEach(() => {
  vi.clearAllMocks();
  h.vaults = [{ id: "personal", name: "Personal" }];
});
afterEach(() => {
  cleanup();
  useTeamStore.setState({ teams: [] });
});

test("a host that was imported before only gets the answers", async () => {
  const existing = host("h1", "admin");
  await review(existing);
  expect(screen.getByText("importExport.import.actionAnswers")).toBeTruthy();
  runImport();
  await waitFor(() => expect(h.patchConnection).toHaveBeenCalledWith(existing, { login_scripts: undefined, login_steps: steps }));
  expect(h.storeSecret).toHaveBeenCalledWith("login_secrets:h1", "sealed");
  expect(h.saveConnection).not.toHaveBeenCalled();
  expect(h.deleteConnection).not.toHaveBeenCalled();
});

test("skipping and taking it back offers the answers again, not a second host", async () => {
  await review(host("h1", "admin"));
  fireEvent.click(screen.getByText("importExport.import.skipAllDuplicates"));
  expect(screen.queryByText("importExport.import.importButton")).toBeNull();
  fireEvent.click(screen.getByText("importExport.import.reIncludeDuplicates"));
  runImport();
  await waitFor(() => expect(h.patchConnection).toHaveBeenCalledTimes(1));
  expect(h.saveConnection).not.toHaveBeenCalled();
});

test("with several hosts at the address the session is listed and nothing is imported", async () => {
  await review(host("h1", "a"), host("h2", "b"));
  expect(screen.getByText("importExport.import.notice.logonActionsHosts")).toBeTruthy();
  expect(screen.queryByText("importExport.import.actionAnswers")).toBeNull();
  const overwrite = screen.getByText("importExport.import.actionOverwrite");
  expect(overwrite.getAttribute("aria-disabled")).toBe("true");
  expect(overwrite.title).toBe("importExport.import.overwriteUnclear");
  fireEvent.click(overwrite);
  expect(screen.getByText("importExport.import.nothingSelected").closest("button")!.disabled).toBe(true);
});

test("a new host is saved with its answers and their secrets", async () => {
  await review();
  runImport();
  await waitFor(() => expect(h.storeSecret).toHaveBeenCalledWith("login_secrets:new", "sealed"));
  const [saved] = h.saveConnection.mock.calls[0];
  expect(saved).toMatchObject({ login_steps: steps });
  expect(saved).not.toHaveProperty("_match_address");
  expect(saved).not.toHaveProperty("login_secrets");
  expect(h.patchConnection).not.toHaveBeenCalled();
});

test("with a personal and a team vault, each gets what it is missing", async () => {
  h.vaults = [{ id: "personal", name: "Personal" }, { id: "team", name: "Ops" }];
  useTeamStore.setState({ teams: [{ id: "team", name: "Ops" }] as never });
  h.connections = [host("h1", "admin")];
  h.extract.mockResolvedValue(bundle);
  render(<ImportTab defaultSource="securecrt" autoTrigger />);
  fireEvent.click(await screen.findByText("all vaults"));
  fireEvent.click(await screen.findByText("importExport.import.reviewItems"));

  expect(screen.getByText("Switch (Ops)")).toBeTruthy();
  expect(screen.getByText("connections.loginScripts.secretTeam")).toBeTruthy();
  fireEvent.click(screen.getByText("importExport.import.importButtonMultiVault"));
  await waitFor(() => expect(h.patchConnection).toHaveBeenCalledTimes(1));
  expect(h.patchConnection).toHaveBeenCalledWith(h.connections[0], expect.anything());
  expect(h.saveConnection).toHaveBeenCalledTimes(1);
  expect(h.saveConnection.mock.calls[0][0]).toMatchObject({ vault_id: "team", login_steps: steps });
});

test("the choices say which one is active", async () => {
  await review(host("h1", "admin"));
  expect(screen.getByText("importExport.import.actionAnswers").getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("importExport.import.actionSkip").getAttribute("aria-pressed")).toBe("false");
});
