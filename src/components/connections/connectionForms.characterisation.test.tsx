import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { SECURITY_KEY_FILE } from "@/components/keychain/__fixtures__/opensshKeyFile";
import { render, cleanup, act, fireEvent, screen } from "@testing-library/react";
import { createRef } from "react";
import type { Connection } from "@/types";

function conn(over: Partial<Connection> = {}): Connection {
  return {
    id: "c1",
    host: "h.example",
    port: 22,
    username: "root",
    auth_type: "password",
    tags: [],
    vault_id: "personal",
    created_at: "",
    updated_at: "",
    clocks: {},
    ...over,
  } as Connection;
}

const h = vi.hoisted(() => ({
  folders: [] as unknown[],
  teamFolders: {} as Record<string, unknown[]>,
  saveFolder: vi.fn(async (input: unknown) => ({ id: "f-new", ...(input as object) })),
  loadFolders: vi.fn(async () => {}),
  pinConnection: vi.fn(async (_id: string, _pinned: boolean) => {}),
  setDistro: vi.fn(async () => {}),
  teams: [] as { id: string }[],
  effectivePinned: false,
  pinSource: "team" as string,
  nextPersonalPinValue: vi.fn((_source: string) => true),
  serialListPorts: vi.fn(async () => [{ name: "ttyUSB0", path: "/dev/ttyUSB0" }]),
  defaultVaultId: "personal",
  mobile: false,
}));

// A team connection the caller holds no role in, so the forms open it read-only.
function lockedConn(over: Partial<Connection> = {}): Connection {
  h.teams = [{ id: "team-1" }];
  return conn({ vault_id: "team-1", ...over });
}

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  useIsMobile: () => h.mobile,
}));

vi.mock("@/stores/folderStore", () => ({
  useFolderStore: Object.assign(
    (sel?: (s: unknown) => unknown) => {
      const state = { folders: h.folders, teamFolders: h.teamFolders, loadFolders: h.loadFolders, saveFolder: h.saveFolder };
      return sel ? sel(state) : state;
    },
    { getState: () => ({ folders: h.folders, teamFolders: h.teamFolders, loadFolders: h.loadFolders, saveFolder: h.saveFolder }) },
  ),
}));
vi.mock("@/stores/connectionStore", () => ({
  useConnectionStore: (sel?: (s: unknown) => unknown) => {
    const state = { pinConnection: h.pinConnection, setDistro: h.setDistro };
    return sel ? sel(state) : state;
  },
  findAnyConnection: () => undefined,
}));
vi.mock("@/stores/teamStore", () => {
  // The forms resolve VIEW_SECRETS through `usePermissions`, which reads the
  // roster and loader actions as well as the team list.
  const state = () => ({
    teams: h.teams,
    membersByTeam: {},
    rolesByTeam: {},
    loadTeams: async () => {},
    loadMembers: async () => {},
    loadRoles: async () => {},
  });
  return {
    useTeamStore: Object.assign((sel?: (s: unknown) => unknown) => (sel ? sel(state()) : state()), { getState: state }),
  };
});
vi.mock("@/stores/identityStore", () => ({
  useIdentityStore: () => ({ identities: [], teamIdentities: [], loadIdentities: vi.fn(async () => {}) }),
}));
vi.mock("@/stores/keyStore", () => ({
  useKeyStore: () => ({ keys: [], teamKeys: [], loadKeys: vi.fn(async () => {}) }),
}));
vi.mock("@/stores/syncPrefsStore", () => ({
  useSyncPrefsStore: () => ({ toggleExcluded: vi.fn(), isObjectSynced: () => true }),
}));
vi.mock("@/stores/uiStore", () => {
  const state = { setActiveNav: vi.fn(), settingsOpen: false, settingsSubPage: null };
  return {
    useUIStore: Object.assign((sel?: (s: unknown) => unknown) => (sel ? sel(state) : state), { getState: () => state }),
    findAnyConnection: () => undefined,
  };
});
vi.mock("@/stores/toggleSettingsStore", () => ({ useToggle: () => [false, vi.fn()], toggleKey: (id: string) => `appSettings.toggles.${id}` }));
vi.mock("@/stores/connectivitySettingsStore", () => ({
  DETACHED_TTL_HOURS: [1, 6, 12, 24, 72, 168],
  GLOBAL_PROXY_MODES: ["none", "system", "socks5", "http", "https"],
  useGlobalKeepalivePreset: () => ["balanced", vi.fn()],
  useGlobalAuthTimeoutSecs: () => [30, vi.fn()],
  resolveHostAuthTimeout: (perHost?: number) => perHost ?? 30,
  AUTH_TIMEOUT_POLICY_KEY: "appSettings.authTimeoutSecs",
  useGlobalDetectedPorts: () => ["ask", vi.fn()],
  DETECTED_PORTS_POLICY_KEY: "appSettings.detectedPorts",
  useGlobalForwardPorts: () => ["", vi.fn()],
  FORWARD_PORTS_POLICY_KEY: "appSettings.forwardPorts",
  MIN_AUTH_TIMEOUT_SECS: 5,
  MAX_AUTH_TIMEOUT_SECS: 600,
  useGlobalProxy: () => [{ mode: "none" }, vi.fn()],
  HOST_PROXY_MODES: ["direct", "system", "socks5", "http", "https"],
}));
vi.mock("@/stores/hostCommandVarsStore", () => ({ clearRememberedVars: vi.fn() }));
vi.mock("@/hooks/useUIContributions", () => ({ useUIContributions: () => [] }));
vi.mock("@/hooks/useConnectAsMenuItem", () => ({ useConnectAsMenuItem: () => undefined }));
vi.mock("@/hooks/useCredentialPlan", () => ({ useCredentialPlan: () => ({ plan: { kind: "host" } }), NO_CONNECTION: {} }));
vi.mock("@/hooks/useEffectivePinned", () => ({
  useEffectivePinned: () => h.effectivePinned,
  useEffectivePinSource: () => h.pinSource,
  nextPersonalPinValue: (s: string) => h.nextPersonalPinValue(s),
}));
vi.mock("@/hooks/useWritableVaultIds", () => ({
  useDefaultVaultId: () => h.defaultVaultId,
  resolveVaultIdForSave: (v: string) => v,
}));
vi.mock("@/services/vault", () => ({ getSecret: vi.fn(async () => null) }));
vi.mock("@/services/ssh", () => ({ sshDetectDistroDirect: vi.fn(async () => "debian") }));
vi.mock("@/services/serial", () => ({ serialListPorts: () => h.serialListPorts() }));
vi.mock("@/services/auditContextResolver", () => ({ auditContextForVaultId: () => ({}) }));
vi.mock("@/services/auditReporter", () => ({ reportAuditClientEvent: vi.fn() }));
vi.mock("./PgpassPanel", async () => {
  const { pgpassConnection } = await import("@/lib/database/pgpass");
  const entries = [
    { host: "localhost", port: null, database: null, user: "app" },
    { host: "db.internal", port: 5432, database: "orders", user: "app" },
  ];
  return {
    PgpassPanel: ({ socketPath, onPick }: { socketPath?: string; onPick: (c: unknown) => void }) => (
      <div>
        {entries.map((e) => (
          <button key={e.host} onClick={() => onPick(pgpassConnection(e, "pw", socketPath))}>{`pick ${e.host}`}</button>
        ))}
      </div>
    ),
  };
});

vi.mock("@/components/shared/TagSelector", () => ({
  default: ({ value, vaultId, onChange }: { value: string[]; vaultId: string; onChange: (v: string[]) => void }) => (
    <button data-tag-selector data-vault={vaultId} onClick={() => onChange([...value, "added"])}>
      {value.join(",")}
    </button>
  ),
}));
vi.mock("@/components/shared/FolderSelector", () => ({
  default: ({
    value,
    folders,
    onChange,
    onCreateFolder,
  }: {
    value: string | null;
    folders: { id: string }[];
    onChange: (id: string | null) => void;
    onCreateFolder: (name: string) => Promise<string>;
  }) => (
    <div data-folder-selector data-count={folders.length} data-value={value ?? ""}>
      <button data-folder-pick onClick={() => onChange("f1")} />
      <button data-folder-create onClick={() => void onCreateFolder("made")} />
    </div>
  ),
}));
vi.mock("@/components/shared/VaultPicker", () => ({
  VaultPicker: ({ vaultId, onChange }: { vaultId: string; onChange: (id: string) => void }) => (
    <button data-vault-picker data-value={vaultId} onClick={() => onChange("team-1")} />
  ),
}));
vi.mock("@/components/shared/PinButton", () => ({
  PinButton: ({ pinned, onToggle }: { pinned: boolean; onToggle: () => void }) => (
    <button data-pin data-pinned={String(pinned)} onClick={onToggle} />
  ),
}));
vi.mock("@/components/shared/PanelActionsMenu", () => ({
  PanelActionsMenu: ({ items }: { items: unknown[] }) => <div data-actions-menu data-count={items.length} />,
}));
vi.mock("./LocalEchoSelector", () => ({
  default: ({ value, onChange }: { value?: string; onChange: (v: "on" | "off" | undefined) => void }) => (
    <div data-local-echo={value ?? "auto"}>
      <button data-echo-option="off" onClick={() => onChange("off")} />
      <button data-echo-option="auto" onClick={() => onChange(undefined)} />
    </div>
  ),
}));
vi.mock("./EncodingSelector", () => ({
  default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <button data-encoding data-value={value} onClick={() => onChange("utf-8")} />
  ),
}));
vi.mock("./HostCommandField", () => ({
  HostCommandField: ({
    slot,
    text,
    snippetId,
    onChangeText,
    onChangeSnippetId,
  }: {
    slot: string;
    text: string;
    snippetId?: string;
    onChangeText: (v: string) => void;
    onChangeSnippetId: (v: string | undefined) => void;
  }) => (
    <div data-host-command={slot} data-text={text} data-snippet={snippetId ?? ""}>
      <button data-host-command-text={slot} onClick={() => onChangeText(`${slot}-cmd`)} />
      <button data-host-command-snippet={slot} onClick={() => onChangeSnippetId(`${slot}-snip`)} />
    </div>
  ),
}));
vi.mock("@/components/notes/NotesEditor", () => ({
  NotesEditor: ({ value, onChange, readOnly }: { value: string; onChange: (v: string) => void; readOnly?: boolean }) => (
    <textarea data-notes value={value} readOnly={readOnly} onChange={(e) => onChange(e.target.value)} />
  ),
}));
vi.mock("./DistroIconPicker", () => ({ DistroIconPicker: () => null }));
vi.mock("./IdentitySelector", () => ({ default: () => null }));
vi.mock("./KeySelector", () => ({ default: () => null }));
vi.mock("./JumpHostsPanel", () => ({ default: () => null }));
vi.mock("./MuxStatus", () => ({ default: () => null }));
vi.mock("./EnvVarsPanel", () => ({ default: () => null }));

import { useSshConfigStore } from "@/stores/sshConfigStore";
import { usePolicyStore } from "@/stores/policyStore";
import { fingerprint } from "@/services/sshConfig/hostFields";
const { default: ConnectionForm } = await import("./ConnectionForm");
const { useTeamObjectAccessStore } = await import("@/stores/teamObjectAccessStore");
const { PERM_BITS } = await import("@/services/permissions");
const { default: SerialConnectionForm } = await import("./SerialConnectionForm");
const { RuleSetMoveCancelled } = await import("@/services/teamObjectPersistence");
const { useSecretsRevisionStore } = await import("@/stores/secretsRevisionStore");
type FormHandle = { flush: () => void; isDirty: () => boolean };

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

beforeEach(() => {
  vi.useFakeTimers();
  h.folders = [
    { id: "f1", name: "One", object_type: "connection", vault_id: "personal" },
    { id: "s1", name: "Snip", object_type: "snippet", vault_id: "personal" },
  ];
  h.teamFolders = {
    "team-1": [
      { id: "t1", name: "Prod", object_type: "connection", vault_id: "team-1" },
      { id: "t2", name: "Staging", object_type: "connection", vault_id: "team-1" },
    ],
  };
  h.teams = [];
  h.effectivePinned = false;
  h.defaultVaultId = "personal";
  h.mobile = false;
  vi.clearAllMocks();
});
afterEach(() => {
  useSshConfigStore.setState({ state: {} });
  usePolicyStore.setState({ machine: { policy: {}, defaults: {} }, server: { policy: {}, defaults: {} } });
  cleanup();
  vi.useRealTimers();
});

function renderSsh(props: Partial<Parameters<typeof ConnectionForm>[0]> = {}) {
  const onSubmit = vi.fn();
  const ref = createRef<FormHandle>();
  render(
    <ConnectionForm ref={ref} onSubmit={onSubmit} onClose={vi.fn()} {...props} />,
  );
  return { onSubmit, ref };
}
function renderSerial(props: Partial<Parameters<typeof SerialConnectionForm>[0]> = {}) {
  const onSubmit = vi.fn();
  const ref = createRef<FormHandle>();
  render(
    <SerialConnectionForm ref={ref} onSubmit={onSubmit} onClose={vi.fn()} {...props} />,
  );
  return { onSubmit, ref };
}

/** The pre-command follows the global one until the host is switched to Custom. */
function useCustomPreCommand() {
  const trigger = screen.getByLabelText("connections.common.hostCommand.preScopeLabel");
  if (trigger.textContent?.includes("connections.common.hostCommand.custom")) return;
  fireEvent.click(trigger);
  fireEvent.click(screen.getByText("connections.common.hostCommand.custom"));
}

// ── shared general section: tags + folder ───────────────────────────────────

test.each([
  ["ssh", renderSsh],
  ["serial", renderSerial],
])("%s form scopes the folder selector to connection folders and passes the vault to tags", (_kind, mount) => {
  mount();
  expect(document.querySelector("[data-folder-selector]")?.getAttribute("data-count")).toBe("1");
  expect(document.querySelector("[data-tag-selector]")?.getAttribute("data-vault")).toBe("personal");
});

test.each([
  ["ssh", renderSsh],
  ["serial", renderSerial],
])("%s form creates a connection folder in the current vault and selects it", async (_kind, mount) => {
  mount();
  await act(async () => {
    fireEvent.click(document.querySelector("[data-folder-create]")!);
  });
  expect(h.saveFolder).toHaveBeenCalledWith({ name: "made", object_type: "connection", vault_id: "personal" });
  expect(document.querySelector("[data-folder-selector]")?.getAttribute("data-value")).toBe("f-new");
});

test.each([
  ["ssh", renderSsh],
  ["serial", renderSerial],
])("%s form lists the team vault's folders and keeps the object's team folder", (_kind, mount) => {
  h.teams = [{ id: "team-1" }];
  mount({ initial: conn({ vault_id: "team-1", folder_id: "t2" }) });
  const selector = document.querySelector("[data-folder-selector]");
  expect(selector?.getAttribute("data-count")).toBe("2");
  expect(selector?.getAttribute("data-value")).toBe("t2");
});

test.each([
  ["ssh", renderSsh],
  ["serial", renderSerial],
])("%s form opened inside a team folder starts in that folder and its vault (#776)", (_kind, mount) => {
  h.teams = [{ id: "team-1" }];
  mount({ placement: { folderId: "t1", vaultId: "team-1" } });
  expect(document.querySelector("[data-vault-picker]")?.getAttribute("data-value")).toBe("team-1");
  expect(document.querySelector("[data-folder-selector]")?.getAttribute("data-value")).toBe("t1");
});

test.each([
  ["ssh", renderSsh],
  ["serial", renderSerial],
])("%s form placement never overrides an existing object's folder", (_kind, mount) => {
  mount({ initial: conn({ folder_id: "f1" }), placement: { folderId: "t1", vaultId: "team-1" } });
  expect(document.querySelector("[data-vault-picker]")?.getAttribute("data-value")).toBe("personal");
  expect(document.querySelector("[data-folder-selector]")?.getAttribute("data-value")).toBe("f1");
});

test.each([
  ["ssh", renderSsh],
  ["serial", renderSerial],
])("%s form clears the folder when the vault changes", (_kind, mount) => {
  h.teams = [{ id: "team-1" }];
  mount({ initial: conn({ folder_id: "f1" }) });
  fireEvent.click(document.querySelector("[data-vault-picker]")!);
  const selector = document.querySelector("[data-folder-selector]");
  expect(selector?.getAttribute("data-value")).toBe("");
  expect(selector?.getAttribute("data-count")).toBe("2");
});

// ── shared header: vault picker + pin ───────────────────────────────────────

test.each([
  ["ssh", renderSsh],
  ["serial", renderSerial],
])("%s form pins a personal connection with the plain toggle", (_kind, mount) => {
  mount({ initial: conn() });
  fireEvent.click(document.querySelector("[data-pin]")!);
  expect(h.pinConnection).toHaveBeenCalledWith("c1", true);
});

test.each([
  ["ssh", renderSsh],
  ["serial", renderSerial],
])("%s form pins a team connection through the personal override", (_kind, mount) => {
  h.teams = [{ id: "team-1" }];
  h.nextPersonalPinValue.mockReturnValue(false);
  mount({ initial: conn({ vault_id: "team-1" }) });
  fireEvent.click(document.querySelector("[data-pin]")!);
  expect(h.nextPersonalPinValue).toHaveBeenCalled();
  expect(h.pinConnection).toHaveBeenCalledWith("c1", false);
});

test.each([
  ["ssh", renderSsh],
  ["serial", renderSerial],
])("%s form follows the default vault only until the picker is touched", (_kind, mount) => {
  mount();
  expect(document.querySelector("[data-vault-picker]")?.getAttribute("data-value")).toBe("personal");
  fireEvent.click(document.querySelector("[data-vault-picker]")!);
  expect(document.querySelector("[data-vault-picker]")?.getAttribute("data-value")).toBe("team-1");
});

// ── shared advanced disclosure + host commands ──────────────────────────────

test("ssh form hides the advanced block until toggled and submits its host commands", async () => {
  const { onSubmit, ref } = renderSsh();
  expect(document.querySelector('[data-host-command="pre"]')).toBeTruthy();
  fireEvent.change(screen.getByPlaceholderText("connections.form.hostPlaceholder"), {
    target: { value: "srv" },
  });
  useCustomPreCommand();
  fireEvent.click(document.querySelector('[data-host-command-text="pre"]')!);
  fireEvent.click(document.querySelector('[data-host-command-snippet="post"]')!);
  fireEvent.click(document.querySelector("[data-encoding]")!);
  await act(async () => {
    ref.current!.flush();
  });
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(onSubmit.mock.calls[0][0]).toMatchObject({
    host: "srv",
    pre_command: "pre-cmd",
    pre_command_mode: "custom",
    post_snippet_id: "post-snip",
    terminal_encoding: "utf-8",
  });
});

test("ssh form submits its proxy override and only a typed proxy password", async () => {
  const { onSubmit, ref } = renderSsh({ initial: conn({ proxy: { mode: "socks5", host: "p.example", port: 1080 } }) });
  fireEvent.change(screen.getByLabelText("connections.form.proxy.port"), { target: { value: "1081" } });
  await act(async () => {
    ref.current!.flush();
  });
  expect(onSubmit.mock.calls[0][0]).toMatchObject({ proxy: { mode: "socks5", host: "p.example", port: 1081 } });
  expect(onSubmit.mock.calls[0][1].proxy_password).toBeNull();
  fireEvent.change(screen.getByLabelText("connections.form.proxy.password"), { target: { value: "pw" } });
  await act(async () => {
    ref.current!.flush();
  });
  expect(onSubmit.mock.calls[1][1].proxy_password).toBe("pw");
});

test.each([
  [undefined, false],
  [{ mode: "direct" as const }, false],
  [{ mode: "system" as const }, false],
  [{ mode: "socks5" as const, host: "p" }, true],
  [{ mode: "http" as const, host: "p" }, true],
])("ssh form reads the saved proxy password only for a custom proxy (%j)", async (proxy, reads) => {
  const { getSecret } = await import("@/services/vault");
  renderSsh({ initial: conn({ proxy }) });
  await act(async () => { await Promise.resolve(); });
  expect((getSecret as ReturnType<typeof vi.fn>).mock.calls.some(([k]) => k === "proxy_password:c1")).toBe(reads);
});

test("ssh form locks the proxy fields without edit permission", async () => {
  renderSsh({ initial: lockedConn({ proxy: { mode: "http", host: "p.example", port: 8080 } }) });
  await act(async () => { await Promise.resolve(); });
  expect((screen.getByLabelText("connections.form.proxy.host") as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "connections.form.proxy.label" }) as HTMLButtonElement).disabled).toBe(true);
});

test("ssh form locks only the fields ~/.ssh/config owns on a managed host", async () => {
  useSshConfigStore.setState({ state: { managed: { c1: { alias: "web", at: 1, devices: {} } } } });
  renderSsh({ initial: conn({ name: "Web", host: "h.example", username: "root" }) });
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByDisplayValue("h.example").matches(":disabled")).toBe(true);
  expect(screen.getByDisplayValue("22").matches(":disabled")).toBe(true);
  expect(screen.getByDisplayValue("Web").matches(":disabled")).toBe(false);
  expect(screen.getByDisplayValue("root").matches(":disabled")).toBe(false);
});

test("a managed host whose key ~/.ssh/config owns offers no private key to paste", async () => {
  const hash = fingerprint({ alias: "web", hostname: "h.example", port: 22, identityFile: "~/.ssh/id" });
  useSshConfigStore.setState({ state: { managed: { c1: { alias: "web", at: 1, devices: { d1: { present: true, hash, at: 1 } } } } } });
  renderSsh({ initial: conn({ auth_type: "password" }) });
  await act(async () => { await Promise.resolve(); });
  expect(screen.queryByPlaceholderText(/BEGIN OPENSSH PRIVATE KEY/)).toBeNull();
  useSshConfigStore.setState({ state: { managed: { c1: { alias: "web", at: 1, devices: {} } } } });
  await act(async () => { await Promise.resolve(); });
  expect(screen.queryByPlaceholderText(/BEGIN OPENSSH PRIVATE KEY/)).not.toBeNull();
});

test("ssh form refuses to save a security key file until it is taken out again", async () => {
  const { onSubmit, ref } = renderSsh({ initial: conn({ name: "Web", host: "h.example", username: "root" }) });
  const field = screen.getByPlaceholderText(/BEGIN OPENSSH PRIVATE KEY/);
  fireEvent.change(field, { target: { value: SECURITY_KEY_FILE } });
  await act(async () => { ref.current!.flush(); });
  expect(onSubmit).not.toHaveBeenCalled();
  expect(screen.getByText("errors.ssh-security-key-unsupported")).toBeTruthy();
  fireEvent.change(field, { target: { value: "" } });
  await act(async () => { ref.current!.flush(); });
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("errors.ssh-security-key-unsupported")).toBeNull();
});

test("a host stored with a security key before the check can still be edited", async () => {
  const { getSecret } = await import("@/services/vault");
  (getSecret as ReturnType<typeof vi.fn>).mockImplementation(async (k: string) => (k === "key:c1" ? SECURITY_KEY_FILE : null));
  try {
    const { onSubmit, ref } = renderSsh({ initial: conn({ name: "Web", host: "h.example", username: "root" }) });
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText("errors.ssh-security-key-unsupported")).toBeTruthy();
    fireEvent.change(screen.getByDisplayValue("Web"), { target: { value: "Web 2" } });
    await act(async () => { ref.current!.flush(); });
    expect(lastSubmit(onSubmit)[0].name).toBe("Web 2");
    expect(lastSubmit(onSubmit)[1].private_key).toBeNull();
  } finally {
    (getSecret as ReturnType<typeof vi.fn>).mockImplementation(async () => null);
  }
});

test("a vault change drops the key ~/.ssh/config owns, for the sync to resolve in the new vault", async () => {
  const hash = fingerprint({ alias: "web", hostname: "h.example", port: 22, identityFile: "~/.ssh/id" });
  useSshConfigStore.setState({ state: { managed: { c1: { alias: "web", at: 1, devices: { d1: { present: true, hash, at: 1 } } } } } });
  const { onSubmit, ref } = renderSsh({ initial: conn({ auth_type: "key", key_id: "k1" }) });
  await act(async () => { await Promise.resolve(); });
  fireEvent.click(document.querySelector("[data-vault-picker]")!);
  await act(async () => { ref.current!.flush(); });
  expect(onSubmit.mock.lastCall![0].key_id).toBeFalsy();
});

test("serial form submits its host commands with the serial defaults", async () => {
  const { onSubmit, ref } = renderSerial();
  useCustomPreCommand();
  fireEvent.click(document.querySelector('[data-host-command-text="pre"]')!);
  fireEvent.click(document.querySelector("[data-encoding]")!);
  const portInput = document.querySelector("input") as HTMLInputElement;
  expect(portInput).toBeTruthy();
  await act(async () => {
    await Promise.resolve();
  });
  fireEvent.change(screen.getByPlaceholderText("connections.serialForm.namePlaceholder"), {
    target: { value: "board" },
  });
  const inputs = Array.from(document.querySelectorAll("input")) as HTMLInputElement[];
  const serialPortInput = inputs.find((i) => i.getAttribute("placeholder") !== "connections.serialForm.namePlaceholder");
  fireEvent.change(serialPortInput!, { target: { value: "/dev/ttyUSB0" } });
  await act(async () => {
    ref.current!.flush();
  });
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(onSubmit.mock.calls[0][0]).toMatchObject({
    name: "board",
    connection_type: "serial",
    serial_port: "/dev/ttyUSB0",
    serial_baud: 115200,
    serial_data_bits: 8,
    serial_parity: "none",
    serial_stop_bits: 1,
    serial_flow_control: "none",
    pre_command: "pre-cmd",
    pre_command_mode: "custom",
    terminal_encoding: "utf-8",
    host: "",
    port: 0,
    username: "",
    auth_type: "password",
  });
});

test("the ask-vars checkbox appears only once a snippet is picked, on both forms", () => {
  renderSsh();
  expect(document.querySelector('input[type="checkbox"]')).toBeNull();
  useCustomPreCommand();
  fireEvent.click(document.querySelector('[data-host-command-snippet="pre"]')!);
  expect(document.querySelector('input[type="checkbox"]')).toBeTruthy();
  cleanup();
  renderSerial();
  expect(document.querySelector('input[type="checkbox"]')).toBeNull();
  fireEvent.click(document.querySelector('[data-host-command-snippet="post"]')!);
  expect(document.querySelector('input[type="checkbox"]')).toBeTruthy();
});

/** A serial port is often a console, where a shell command does no good. */
test("a serial form starts on Custom while an SSH form follows the global command", () => {
  renderSerial();
  expect(screen.getByLabelText("connections.common.hostCommand.preScopeLabel").textContent)
    .toContain("connections.common.hostCommand.custom");
  cleanup();
  renderSsh();
  expect(screen.getByLabelText("connections.common.hostCommand.preScopeLabel").textContent)
    .toContain("connections.common.hostCommand.followGlobal");
});

test("the serial form lists the discovered ports and keeps existing notes on save", async () => {
  const { onSubmit, ref } = renderSerial({ initial: conn({ connection_type: "serial", serial_port: "/dev/ttyS0", notes: "keep me" }) as Connection });
  await act(async () => { await Promise.resolve(); });
  fireEvent.change(screen.getByPlaceholderText("connections.serialForm.namePlaceholder"), { target: { value: "renamed" } });
  await act(async () => { ref.current!.flush(); });
  expect(onSubmit.mock.calls[0][0]).toMatchObject({ notes: "keep me", name: "renamed" });
});

test.each([
  ["ssh", () => renderSsh({ initial: conn() })],
  ["serial", () => renderSerial({ initial: conn({ connection_type: "serial", serial_port: "/dev/ttyS0" }) as Connection })],
])("%s form edits notes and saves blank notes as undefined", async (_kind, mount) => {
  const { onSubmit, ref } = mount();
  await act(async () => { await Promise.resolve(); });
  const notes = document.querySelector("[data-notes]") as HTMLTextAreaElement;
  fireEvent.change(notes, { target: { value: "## Runbook\n- [ ] check disk" } });
  await act(async () => { ref.current!.flush(); });
  expect(onSubmit.mock.calls[onSubmit.mock.calls.length - 1][0]).toMatchObject({ notes: "## Runbook\n- [ ] check disk" });
  fireEvent.change(notes, { target: { value: "   " } });
  await act(async () => { ref.current!.flush(); });
  expect(onSubmit.mock.calls[onSubmit.mock.calls.length - 1][0].notes).toBeUndefined();
});

test.each([
  ["ssh", () => renderSsh({ initial: conn(), onSubmit: vi.fn(async () => { throw new RuleSetMoveCancelled(); }) })],
  ["serial", () => renderSerial({ initial: conn({ connection_type: "serial", serial_port: "/dev/ttyS0" }) as Connection, onSubmit: vi.fn(async () => { throw new RuleSetMoveCancelled(); }) })],
])("%s form puts the saved folder back when the move is cancelled", async (_kind, mount) => {
  const { ref } = mount();
  await act(async () => { await Promise.resolve(); });
  fireEvent.click(document.querySelector("[data-folder-pick]")!);
  expect(document.querySelector("[data-folder-selector]")?.getAttribute("data-value")).toBe("f1");
  await act(async () => { ref.current!.flush(); });
  expect(document.querySelector("[data-folder-selector]")?.getAttribute("data-value")).toBe("");
});

test.each([
  ["ssh", (canEdit: boolean) => renderSsh({ initial: (canEdit ? conn : lockedConn)() })],
  ["serial", (canEdit: boolean) => renderSerial({ initial: (canEdit ? conn : lockedConn)({ connection_type: "serial", serial_port: "/dev/ttyS0" }) })],
])("%s form renders notes read-only without edit permission", async (_kind, mount) => {
  mount(true);
  await act(async () => { await Promise.resolve(); });
  expect((document.querySelector("[data-notes]") as HTMLTextAreaElement).readOnly).toBe(false);
  cleanup();
  mount(false);
  await act(async () => { await Promise.resolve(); });
  expect((document.querySelector("[data-notes]") as HTMLTextAreaElement).readOnly).toBe(true);
});

test("a dirty edit marks the form dirty on both forms", () => {
  const ssh = renderSsh();
  expect(ssh.ref.current!.isDirty()).toBe(false);
  fireEvent.click(document.querySelector("[data-tag-selector]")!);
  expect(ssh.ref.current!.isDirty()).toBe(true);
  cleanup();
  const serial = renderSerial();
  expect(serial.ref.current!.isDirty()).toBe(false);
  fireEvent.click(document.querySelector("[data-tag-selector]")!);
  expect(serial.ref.current!.isDirty()).toBe(true);
});

// #252: macOS capitalised the first letter of the SSH username on blur, so
// `abcd` was saved as `Abcd`, a different login on a case-sensitive host.
// autocorrect and spellcheck are the two that actually stop it in WKWebView;
// autocapitalize covers virtual keyboards on the Android build.
test("the ssh username field opts out of OS capitalisation and autocorrect", () => {
  renderSsh();
  const username = screen.getByPlaceholderText("root");
  expect(username.getAttribute("autocapitalize")).toBe("off");
  expect(username.getAttribute("autocorrect")).toBe("off");
  expect(username.getAttribute("spellcheck")).toBe("false");
});

function grantOnC1(permissions: number) {
  useTeamObjectAccessStore.getState().replaceTeam("team-1", {
    c1: { type: "connection", ruleSetId: "s1", myPermissions: permissions, parentId: null, deleted: false },
  }, true);
}

test("ssh form locks its fields and drops unsaved input when edit access is revoked", async () => {
  h.teams = [{ id: "team-1" }];
  grantOnC1(PERM_BITS.VIEW | PERM_BITS.VIEW_SECRETS | PERM_BITS.EDIT_CONNECTIONS);
  const { onSubmit } = renderSsh({ initial: conn({ vault_id: "team-1" }) });
  const hostInput = () => screen.getByPlaceholderText("connections.form.hostPlaceholder") as HTMLInputElement;
  expect(hostInput().matches(":disabled")).toBe(false);
  fireEvent.change(hostInput(), { target: { value: "typed.example" } });

  act(() => grantOnC1(PERM_BITS.VIEW | PERM_BITS.VIEW_SECRETS));

  expect(hostInput().matches(":disabled")).toBe(true);
  expect(hostInput().value).toBe("h.example");
  await act(async () => { vi.advanceTimersByTime(5000); });
  expect(onSubmit).not.toHaveBeenCalled();
  useTeamObjectAccessStore.getState().clearAll();
});

test("ssh form hides its secret fields without View secrets, with no banner", async () => {
  h.teams = [{ id: "team-1" }];
  grantOnC1(PERM_BITS.VIEW | PERM_BITS.EDIT_CONNECTIONS);
  renderSsh({ initial: conn({ vault_id: "team-1" }) });
  await act(async () => { await Promise.resolve(); });
  expect(screen.queryByText("connections.common.password")).toBeNull();
  expect(screen.queryByPlaceholderText("-----BEGIN OPENSSH PRIVATE KEY-----\n...")).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();

  act(() => grantOnC1(PERM_BITS.VIEW | PERM_BITS.EDIT_CONNECTIONS | PERM_BITS.VIEW_SECRETS));
  expect(screen.getByText("connections.common.password")).toBeTruthy();
  useTeamObjectAccessStore.getState().clearAll();
});

async function withStoredKnock(run: () => Promise<void>) {
  const { getSecret } = await import("@/services/vault");
  (getSecret as ReturnType<typeof vi.fn>).mockImplementation(async (k: string) => (k === "knock_sequence:c1" ? "666/tcp" : null));
  try { await run(); } finally { (getSecret as ReturnType<typeof vi.fn>).mockImplementation(async () => null); }
}

test("ssh form loads the saved sequence and submits an edited one with the knock settings", () => withStoredKnock(async () => {
  const { onSubmit, ref } = renderSsh({ initial: conn({ port_knock: { enabled: true, window_secs: 60 } }) });
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByDisplayValue("666")).toBeTruthy();
  fireEvent.change(screen.getByPlaceholderText("connections.form.hostPlaceholder"), { target: { value: "srv" } });
  await act(async () => { ref.current!.flush(); });
  expect(onSubmit.mock.calls[0][0]).toMatchObject({ port_knock: { enabled: true, window_secs: 60 } });
  expect(onSubmit.mock.calls[0][1].knock_sequence).toBeNull();
  fireEvent.change(screen.getByDisplayValue("666"), { target: { value: "667" } });
  await act(async () => { ref.current!.flush(); });
  expect(onSubmit.mock.calls[1][1].knock_sequence).toBe("667/tcp");
}));

test.each([
  ["a blank row while enabled", true, () => fireEvent.click(screen.getByText("connections.knock.addPort")), null],
  ["an out-of-range port while enabled", true, () => fireEvent.change(screen.getByDisplayValue("666"), { target: { value: "99999" } }), null],
  ["removing every row while enabled", true, () => fireEvent.click(screen.getByLabelText("connections.knock.remove")), null],
  ["removing every row while disabled", false, () => fireEvent.click(screen.getByLabelText("connections.knock.remove")), ""],
] as const)("%s saves the expected knock_sequence", (_name, enabled, edit, want) => withStoredKnock(async () => {
  const { onSubmit, ref } = renderSsh({ initial: conn({ port_knock: { enabled } }) });
  await act(async () => { await Promise.resolve(); });
  edit();
  await act(async () => { ref.current!.flush(); });
  expect(onSubmit.mock.calls[0][1].knock_sequence).toBe(want);
}));

test("an ftp host never reads the knock sequence", async () => {
  const { getSecret } = await import("@/services/vault");
  renderSsh({ initial: conn({ connection_type: "ftp", port: 21 }) });
  await act(async () => { await Promise.resolve(); });
  expect(getSecret).not.toHaveBeenCalledWith("knock_sequence:c1");
});

test("a host without knocking submits no knock settings", async () => {
  const { onSubmit, ref } = renderSsh();
  fireEvent.change(screen.getByPlaceholderText("connections.form.hostPlaceholder"), { target: { value: "srv" } });
  await act(async () => { ref.current!.flush(); });
  expect(onSubmit.mock.calls[0][0].port_knock).toBeUndefined();
  expect(onSubmit.mock.calls[0][1].knock_sequence).toBeNull();
});

test("without View secrets the knock ports stay hidden and a save leaves the sequence untouched", () => withStoredKnock(async () => {
  h.teams = [{ id: "team-1" }];
  grantOnC1(PERM_BITS.VIEW | PERM_BITS.EDIT_CONNECTIONS);
  const { getSecret } = await import("@/services/vault");
  const { onSubmit, ref } = renderSsh({ initial: conn({ vault_id: "team-1", port_knock: { enabled: true } }) });
  await act(async () => { await Promise.resolve(); });
  expect(getSecret).not.toHaveBeenCalledWith("knock_sequence:c1");
  expect(screen.queryByDisplayValue("666")).toBeNull();
  expect(screen.queryByText("connections.knock.addPort")).toBeNull();
  fireEvent.change(screen.getByPlaceholderText("connections.form.hostPlaceholder"), { target: { value: "srv" } });
  await act(async () => { ref.current!.flush(); });
  expect(onSubmit.mock.calls[0][0]).toMatchObject({ port_knock: { enabled: true } });
  expect(onSubmit.mock.calls[0][1].knock_sequence).toBeNull();
  useTeamObjectAccessStore.getState().clearAll();
}));

test("a team host on a server too old for knock sequences withholds the sequence and switches knocking back off", async () => {
  const { noteRefusedSecretType, resetServerCapabilities } = await import("@/services/serverCapabilities");
  h.teams = [{ id: "team-1" }];
  grantOnC1(PERM_BITS.VIEW | PERM_BITS.VIEW_SECRETS | PERM_BITS.EDIT_CONNECTIONS);
  const { onSubmit, ref } = renderSsh({ initial: conn({ vault_id: "team-1", port_knock: { enabled: true } }) });
  await act(async () => { await Promise.resolve(); });
  fireEvent.click(screen.getByText("connections.knock.addPort"));
  fireEvent.change(screen.getByPlaceholderText("connections.knock.port"), { target: { value: "666" } });
  await act(async () => { ref.current!.flush(); });
  expect(onSubmit.mock.calls[0][0]).toMatchObject({ port_knock: { enabled: true } });
  expect(onSubmit.mock.calls[0][1].knock_sequence).toBe("666/tcp");

  act(() => { noteRefusedSecretType("connection_knock_sequence"); });

  expect(screen.getByText("connections.knock.serverTooOld")).toBeTruthy();
  expect(screen.queryByDisplayValue("666")).toBeNull();
  await act(async () => { ref.current!.flush(); });
  expect(onSubmit.mock.calls[1][0]).toMatchObject({ port_knock: { enabled: false } });
  expect(onSubmit.mock.calls[1][1].knock_sequence).toBeNull();
  resetServerCapabilities();
  useTeamObjectAccessStore.getState().clearAll();
});

test("a personal host keeps its knock ports whatever the server supports", async () => {
  const { noteRefusedSecretType, resetServerCapabilities } = await import("@/services/serverCapabilities");
  act(() => { noteRefusedSecretType("connection_knock_sequence"); });
  renderSsh({ initial: conn({ port_knock: { enabled: true } }) });
  expect(screen.getByText("connections.knock.addPort")).toBeTruthy();
  expect(screen.queryByText("connections.knock.serverTooOld")).toBeNull();
  resetServerCapabilities();
});

test("a new ssh host keeps its secret fields in a vault whose secrets the caller cannot view", () => {
  h.teams = [{ id: "team-1" }];
  h.defaultVaultId = "team-1";
  renderSsh();
  expect(screen.getByText("connections.common.password")).toBeTruthy();
});

test("webdav form submits the URL with the host and port it derives", async () => {
  const { onSubmit, ref } = renderSsh({
    initial: conn({ connection_type: "webdav", webdav_url: "https://dav.example/files/", host: "dav.example", port: 443 }),
  });
  fireEvent.change(screen.getByPlaceholderText("connections.form.webdavUrlPlaceholder"), {
    target: { value: "http://nas.local:5005/dav" },
  });
  await act(async () => {
    ref.current!.flush();
  });
  expect(onSubmit.mock.calls[onSubmit.mock.calls.length - 1][0]).toMatchObject({
    connection_type: "webdav",
    webdav_url: "http://nas.local:5005/dav/",
    host: "nas.local",
    port: 5005,
    auth_type: "password",
  });
  expect(document.querySelector("[data-webdav-plaintext]")).toBeTruthy();
  expect(screen.queryByText("connections.form.keychainIdentity")).toBeNull();
  expect(screen.queryByPlaceholderText("connections.form.hostPlaceholder")).toBeNull();
});

test("webdav form refuses to save an unusable URL", async () => {
  const { onSubmit, ref } = renderSsh({
    initial: conn({ connection_type: "webdav", webdav_url: "https://dav.example/files/" }),
  });
  fireEvent.change(screen.getByPlaceholderText("connections.form.webdavUrlPlaceholder"), {
    target: { value: "ftp://nas.local/" },
  });
  await act(async () => {
    ref.current!.flush();
  });
  expect(onSubmit).not.toHaveBeenCalled();
  expect(document.querySelector("[data-webdav-url-error]")).toBeTruthy();
});

const usernameField = () => screen.getByText("connections.common.username").parentElement!.querySelector("input")!;
const pickProtocol = (current: string, next: string) => {
  fireEvent.click(screen.getAllByText(`connections.form.${current}`)[0]);
  const options = screen.getAllByText(`connections.form.${next}`);
  fireEvent.click(options[options.length - 1]);
};

test("leaving webdav resets the port its URL derived", async () => {
  const { onSubmit, ref } = renderSsh({
    initial: conn({ connection_type: "webdav", webdav_url: "https://dav.example/files/", host: "dav.example", port: 443 }),
  });
  pickProtocol("protocolWebdav", "protocolSsh");
  await act(async () => {
    ref.current!.flush();
  });
  expect(onSubmit.mock.calls[onSubmit.mock.calls.length - 1][0]).toMatchObject({ host: "dav.example", port: 22 });
});

test("vnc form saves a password host with its route and no ssh-only settings", async () => {
  const { onSubmit, ref } = renderSsh({
    initial: conn({ connection_type: "vnc", host: "10.0.0.9", port: 5901, username: "", proxy: { mode: "socks5", host: "p.example", port: 1080 } }),
  });
  fireEvent.change(screen.getByLabelText("connections.form.proxy.port"), { target: { value: "1081" } });
  await act(async () => {
    ref.current!.flush();
  });
  const [data, secrets] = onSubmit.mock.calls[onSubmit.mock.calls.length - 1];
  expect(data).toMatchObject({ connection_type: "vnc", host: "10.0.0.9", port: 5901, auth_type: "password", proxy: { mode: "socks5", port: 1081 } });
  expect(data.agent_forwarding).toBeUndefined();
  expect(data.persist_session).toBeUndefined();
  expect(secrets.private_key).toBeNull();
  expect(screen.getByText("connections.common.hostsChaining")).toBeTruthy();
  expect(screen.getAllByText("connections.knock.title").length).toBeGreaterThan(0);
  expect(screen.getByText("connections.form.keychainIdentity")).toBeTruthy();
  expect(screen.getByText("connections.form.optional").closest("label")!.textContent).toContain("connections.common.username");
  expect(screen.queryByText("connections.form.agentForwarding")).toBeNull();
  expect(screen.queryByText("connections.common.privateKey")).toBeNull();
});

test("telnet form saves its route, login and encoding, warns that it is plaintext, and has no ssh-only settings", async () => {
  const { onSubmit, ref } = renderSsh({
    initial: conn({ connection_type: "telnet", host: "olt.lab", port: 23, username: "admin" }),
  });
  fireEvent.click(document.querySelector("[data-encoding]")!);
  await act(async () => {
    ref.current!.flush();
  });
  const [data, secrets] = onSubmit.mock.calls[onSubmit.mock.calls.length - 1];
  expect(data).toMatchObject({
    connection_type: "telnet", host: "olt.lab", port: 23, username: "admin", auth_type: "password", terminal_encoding: "utf-8",
  });
  expect(data.agent_forwarding).toBeUndefined();
  expect(data.persist_session).toBeUndefined();
  expect(secrets.private_key).toBeNull();
  expect(document.querySelector("[data-telnet-plaintext]")).toBeTruthy();
  expect(screen.getByText("connections.common.hostsChaining")).toBeTruthy();
  expect(screen.getByText("connections.form.telnetLoginHint")).toBeTruthy();
  expect(screen.queryByText("connections.form.agentForwarding")).toBeNull();
  expect(screen.queryByText("connections.common.privateKey")).toBeNull();
});

test.each([
  ["telnet", (initial: Connection) => renderSsh({ initial }), { connection_type: "telnet", host: "olt.lab", port: 23 }],
  ["serial", (initial: Connection) => renderSerial({ initial }), { connection_type: "serial", serial_port: "/dev/ttyS0" }],
] as const)("%s form edits automatic answers and holds back an invalid pattern", async (_name, open, fields) => {
  const { onSubmit, ref } = open(conn({ ...fields, login_scripts: [{ id: "1", expect: "Account:", send: "ops" }] }) as Connection);
  const expectField = screen.getByLabelText("connections.loginScripts.expectLabel");
  const save = async (value: string) => {
    fireEvent.change(expectField, { target: { value } });
    await act(async () => { ref.current!.flush(); });
  };
  await save("User:");
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(onSubmit.mock.lastCall![0].login_scripts).toEqual([{ id: "1", expect: "User:", send: "ops" }]);
  await save("[");
  expect(onSubmit).toHaveBeenCalledTimes(1);
});

describe.each([
  ["ssh", renderSsh, {}],
  ["telnet", renderSsh, { connection_type: "telnet", port: 23 }],
  ["serial", renderSerial, { connection_type: "serial", serial_port: "/dev/ttyS0" }],
] as const)("%s form and the secrets of automatic answers", (_name, open, fields) => {
  const step = (id: string) => ({ id, expect: "assword:", send: "", source: "secret" as const });
  const encoded = (values: Record<string, string>) => JSON.stringify({ v: 1, values });

  async function openForm(stored: () => Promise<string | null>) {
    const { getSecret } = await import("@/services/vault");
    (getSecret as ReturnType<typeof vi.fn>).mockImplementation(async (k: string) => {
      // Knock steps too, as they are read again together with the answers.
      if (k === "knock_sequence:c1") return "666/tcp";
      return k === "login_secrets:c1" ? stored() : null;
    });
    const { onSubmit, ref } = open({ initial: conn({ ...fields, login_steps: [step("a"), step("b")] }) as Connection });
    await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
    const save = async () => { await act(async () => { ref.current!.flush(); }); return onSubmit.mock.lastCall![1].login_secrets; };
    return { save, onSubmit };
  }
  const sync = async () => {
    await act(async () => { useSecretsRevisionStore.getState().bump(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  };
  afterEach(async () => {
    const { getSecret } = await import("@/services/vault");
    (getSecret as ReturnType<typeof vi.fn>).mockImplementation(async () => null);
  });
  const type = (from: string, to: string) => fireEvent.change(screen.getByDisplayValue(from), { target: { value: to } });

  test("saves an edit with the untouched ones, and an edit back too", async () => {
    const { save } = await openForm(async () => encoded({ a: "one", b: "two" }));
    type("one", "1");
    expect(await save()).toBe(encoded({ a: "1", b: "two" }));
    type("1", "one");
    expect(await save()).toBe(encoded({ a: "one", b: "two" }));
  });

  test("removes the secret with its answer, and the stored value with the last one", async () => {
    const { save } = await openForm(async () => encoded({ a: "one", b: "two" }));
    fireEvent.click(screen.getAllByLabelText("connections.loginScripts.remove")[0]);
    expect(await save()).toBe(encoded({ b: "two" }));
    fireEvent.click(screen.getByLabelText("connections.loginScripts.remove"));
    expect(await save()).toBe("");
  });

  test.each(["theirs", "one"])("leaves a saved edit to a later sync that brings %s", async (remote) => {
    let stored = encoded({ a: "one", b: "two" });
    const { save, onSubmit } = await openForm(async () => stored);
    onSubmit.mockImplementation(async (_data, secrets) => { stored = secrets.login_secrets ?? stored; });
    type("one", "mine");
    await save();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    stored = encoded({ a: remote, b: "two" });
    await sync();
    expect(screen.getByDisplayValue(remote)).toBeTruthy();
    expect(screen.queryByDisplayValue("mine")).toBeNull();
    expect(stored).toBe(encoded({ a: remote, b: "two" }));
    type("two", "2");
    await save();
    expect(stored).toBe(encoded({ a: remote, b: "2" }));
  });

  test("keeps a saved edit when a read from before the save comes back after it", async () => {
    let stored = encoded({ a: "one", b: "two" });
    let read = async () => stored;
    const { save, onSubmit } = await openForm(() => read());
    onSubmit.mockImplementation(async (_data, secrets) => { stored = secrets.login_secrets ?? stored; });
    type("one", "mine");
    let answer!: (value: string) => void;
    read = () => new Promise((resolve) => { answer = resolve; });
    await act(async () => { useSecretsRevisionStore.getState().bump(); });
    for (let i = 0; i < 20 && !answer; i++) await act(async () => {});
    read = async () => stored;
    await save();
    await act(async () => { answer(encoded({ a: "old", b: "two" })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.getByDisplayValue("mine")).toBeTruthy();
    expect(stored).toBe(encoded({ a: "mine", b: "two" }));
  });

  test("keeps an edit through a sync when its save was cancelled", async () => {
    let stored = encoded({ a: "one", b: "two" });
    const { save, onSubmit } = await openForm(async () => stored);
    onSubmit.mockRejectedValue(new RuleSetMoveCancelled());
    type("one", "mine");
    await save();
    stored = encoded({ a: "theirs", b: "rotated" });
    await sync();
    expect(screen.getByDisplayValue("mine")).toBeTruthy();
    expect(onSubmit.mock.lastCall![1].login_secrets).toBe(encoded({ a: "mine", b: "rotated" }));
  });

  test("leaves the stored value alone when it couldn't be read", async () => {
    const { save } = await openForm(async () => { throw new Error("locked"); });
    fireEvent.click(screen.getAllByLabelText("connections.loginScripts.remove")[0]);
    expect(await save()).toBeNull();
  });
});

describe("ssh form and a secret another device changes after it was saved here", () => {
  const totp = (secret: string) => JSON.stringify({ v: 1, secret, autofill: false });
  const sudo = (password: string) => JSON.stringify({ v: 1, password });
  const knock = (port: string) => `${port}/tcp`;
  const plain = (value: string) => value;
  const KINDS = [
    ["password", "password:c1", plain, ["one", "mine", "theirs"]],
    ["private_key", "key:c1", plain, ["key one", "key mine", "key theirs"]],
    ["passphrase", "passphrase:c1", plain, ["one", "mine", "theirs"]],
    ["totp", "totp:c1", totp, ["JBSWY3DPEHPK3PXP", "GEZDGNBVGY3TQOJQ", "MFRGGZDFMZTWQ2LK"]],
    ["sudo_password", "sudo_password:c1", sudo, ["one", "mine", "theirs"]],
    ["knock_sequence", "knock_sequence:c1", knock, ["1001", "1002", "1003"]],
  ] as const;

  async function openForm(stored: Record<string, string>, over: Partial<Connection> = {}) {
    const { getSecret } = await import("@/services/vault");
    (getSecret as ReturnType<typeof vi.fn>).mockImplementation(async (k: string) => stored[k] || null);
    const { onSubmit, ref } = renderSsh({ initial: conn({ port_knock: { enabled: true }, ...over }) });
    await settle();
    return { onSubmit, save: () => act(async () => { ref.current!.flush(); }) };
  }
  const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  const sync = async () => {
    await act(async () => { useSecretsRevisionStore.getState().bump(); });
    await settle();
  };
  // The database certificate panel shows the private key too.
  const shown = (value: string) => screen.getAllByDisplayValue(value)[0];
  const type = (from: string, to: string) => fireEvent.change(shown(from), { target: { value: to } });
  const rename = (value: string) => fireEvent.change(screen.getByPlaceholderText("connections.form.hostPlaceholder"), { target: { value } });
  const submitted = (onSubmit: ReturnType<typeof vi.fn>, field: string) => onSubmit.mock.lastCall![1][field];
  afterEach(async () => {
    const { getSecret } = await import("@/services/vault");
    (getSecret as ReturnType<typeof vi.fn>).mockImplementation(async () => null);
  });

  test.each(KINDS.flatMap(([field, key, encode, [one, mine, theirs]]) => [
    [field, "a new value", key, encode, one, mine, theirs],
    [field, "the value from before", key, encode, one, mine, one],
  ] as const))("%s: shows and keeps %s", async (field, _what, key, encode, one, mine, remote) => {
    const stored: Record<string, string> = { [key]: encode(one) };
    const { onSubmit, save } = await openForm(stored);
    onSubmit.mockImplementation(async (_data, secrets) => { stored[key] = secrets[field] ?? stored[key]; });
    type(one, mine);
    await save();
    await settle();
    expect(stored[key]).toBe(encode(mine));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    stored[key] = encode(remote);
    await sync();
    expect(shown(remote)).toBeTruthy();
    expect(screen.queryAllByDisplayValue(mine)).toEqual([]);
    // Saving now would put this form's other fields over the synced ones.
    expect(onSubmit).toHaveBeenCalledTimes(1);
    rename("srv");
    await save();
    expect(submitted(onSubmit, field)).toBeNull();
    expect(stored[key]).toBe(encode(remote));
  });

  test.each(KINDS)("%s: an edit whose save failed survives the sync and is saved again", async (field, key, encode, [one, mine, theirs]) => {
    const stored: Record<string, string> = { [key]: encode(one) };
    const { onSubmit, save } = await openForm(stored);
    onSubmit.mockRejectedValue(new RuleSetMoveCancelled());
    type(one, mine);
    await save();
    stored[key] = encode(theirs);
    await sync();
    expect(shown(mine)).toBeTruthy();
    rename("srv");
    await save();
    expect(submitted(onSubmit, field)).toBe(encode(mine));
  });

  test("keeps what is typed while the save is still running", async () => {
    const stored: Record<string, string> = { "password:c1": "one" };
    const { onSubmit, save } = await openForm(stored);
    let finish!: () => void;
    onSubmit.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = () => { stored["password:c1"] = "mine"; resolve(); }; }));
    type("one", "mine");
    await save();
    type("mine", "mine, longer");
    await act(async () => { finish(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(screen.getByDisplayValue("mine, longer")).toBeTruthy();
    await save();
    expect(submitted(onSubmit, "password")).toBe("mine, longer");
  });

  test("a client key saved before its certificate is left to a later sync too", async () => {
    const stored: Record<string, string> = {};
    const pem = (body: string) => `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----`;
    const { onSubmit, save } = await openForm(stored, { connection_type: "database", host: "db", database: { engine: "postgres", tls_mode: "verify" } });
    onSubmit.mockImplementation(async (_data, secrets) => { stored["key:c1"] = secrets.private_key ?? stored["key:c1"]; });
    const field = () => screen.getByLabelText("database.form.clientKey") as HTMLTextAreaElement;
    fireEvent.change(field(), { target: { value: pem("bWluZQ==") } });
    await save();
    await settle();
    stored["key:c1"] = pem("dGhlaXJz");
    await sync();
    expect(field().value).toBe(pem("dGhlaXJz"));
    fireEvent.change(screen.getByPlaceholderText("database.form.hostPlaceholder"), { target: { value: "db2" } });
    await save();
    expect(submitted(onSubmit, "private_key")).toBeNull();
  });

  test("a client key another device saves before its certificate isn't dropped", async () => {
    const stored: Record<string, string> = {};
    const { onSubmit, save } = await openForm(stored, { connection_type: "database", host: "db", database: { engine: "postgres", tls_mode: "verify" } });
    fireEvent.change(screen.getByPlaceholderText("database.form.hostPlaceholder"), { target: { value: "db2" } });
    await save();
    stored["key:c1"] = "-----BEGIN PRIVATE KEY-----";
    await sync();
    expect((screen.getByLabelText("database.form.clientKey") as HTMLTextAreaElement).value).toBe(stored["key:c1"]);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  test("a proxy password is saved once", async () => {
    const { onSubmit, save } = await openForm({}, { proxy: { mode: "socks5", host: "p.example", port: 1080 } });
    fireEvent.change(screen.getByLabelText("connections.form.proxy.password"), { target: { value: "pw" } });
    await save();
    expect(submitted(onSubmit, "proxy_password")).toBe("pw");
    rename("srv");
    await save();
    expect(submitted(onSubmit, "proxy_password")).toBeNull();
  });

  test("a second factor saved with a space at its end keeps it in the field", async () => {
    const stored: Record<string, string> = { "totp:c1": totp("JBSWY3DPEHPK3PXP") };
    const { onSubmit, save } = await openForm(stored);
    onSubmit.mockImplementation(async (_data, secrets) => { stored["totp:c1"] = secrets.totp ?? stored["totp:c1"]; });
    type("JBSWY3DPEHPK3PXP", "GEZDGNBVGY3TQOJQ ");
    await save();
    await settle();
    expect(stored["totp:c1"]).toBe(totp("GEZDGNBVGY3TQOJQ"));
    expect(screen.getByDisplayValue("GEZDGNBVGY3TQOJQ ", { normalizer: (v) => v })).toBeTruthy();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});

test("telnet form says the saved login is not sent once the host has automatic answers", () => {
  renderSsh({ initial: conn({ connection_type: "telnet", host: "olt.lab", port: 23, login_scripts: [{ id: "1", expect: "Account:", send: "ops" }] }) });
  expect(screen.getByText("connections.form.telnetLoginReplaced")).toBeTruthy();
  expect(screen.queryByText("connections.form.telnetLoginHint")).toBeNull();
});

test("telnet form saves a local echo override and drops it again on automatic", async () => {
  const { onSubmit, ref } = renderSsh({
    initial: conn({ connection_type: "telnet", host: "console.lab", port: 2001, username: "admin", telnet_local_echo: "on" }),
  });
  expect(document.querySelector("[data-local-echo]")!.getAttribute("data-local-echo")).toBe("on");
  const pick = async (key: string) => {
    fireEvent.click(document.querySelector(`[data-echo-option="${key}"]`)!);
    await act(async () => {
      ref.current!.flush();
    });
    return onSubmit.mock.calls[onSubmit.mock.calls.length - 1][0];
  };
  expect((await pick("off")).telnet_local_echo).toBe("off");
  expect((await pick("auto")).telnet_local_echo).toBeUndefined();
});

test("with Telnet hosts turned off the picker greys Telnet out and says where to turn it on", async () => {
  const { onSubmit, ref } = renderSsh({ initial: conn({ host: "lab" }) });
  pickProtocol("protocolSsh", "protocolTelnet");
  const options = screen.getAllByText("connections.form.protocolTelnet");
  const item = options[options.length - 1].closest("button")!;
  expect(item.matches(":disabled")).toBe(true);
  expect(item.getAttribute("title")).toBe("common.error.telnetDisabled");
  await act(async () => {
    ref.current!.flush();
  });
  // The greyed entry ignores the click, so the form stays an unchanged SSH host.
  expect(onSubmit).not.toHaveBeenCalled();
});

test("switching to vnc takes its default port", async () => {
  const { onSubmit, ref } = renderSsh({ initial: conn({ host: "lab" }) });
  pickProtocol("protocolSsh", "protocolVnc");
  await act(async () => {
    ref.current!.flush();
  });
  expect(onSubmit.mock.calls[onSubmit.mock.calls.length - 1][0]).toMatchObject({ connection_type: "vnc", host: "lab", port: 5900 });
});

const domainField = () => screen.getByText("connections.form.rdpDomainHint").parentElement!.querySelector("input")!;

test("rdp form saves its domain and view only with the route and no ssh-only settings", async () => {
  const { onSubmit, ref } = renderSsh({
    initial: conn({ connection_type: "rdp", host: "win.corp", port: 3390, username: "alice", rdp: { domain: "CORP", view_only: true } }),
  });
  expect(domainField().value).toBe("CORP");
  fireEvent.change(domainField(), { target: { value: " LAB " } });
  await act(async () => {
    ref.current!.flush();
  });
  const [data, secrets] = onSubmit.mock.calls[onSubmit.mock.calls.length - 1];
  expect(data).toMatchObject({ connection_type: "rdp", host: "win.corp", port: 3390, username: "alice", auth_type: "password", rdp: { domain: "LAB", view_only: true } });
  expect(data.vnc).toBeUndefined();
  expect(data.agent_forwarding).toBeUndefined();
  expect(data.persist_session).toBeUndefined();
  expect(data.env_vars).toBeUndefined();
  expect(secrets.private_key).toBeNull();
  expect(screen.getAllByText("connections.form.desktopViewOnly").length).toBeGreaterThan(0);
  expect(screen.getByText("connections.common.hostsChaining")).toBeTruthy();
  expect(screen.getByText("connections.form.keychainIdentity")).toBeTruthy();
  expect(screen.queryByText("connections.form.vncUsernameHint")).toBeNull();
  expect(screen.queryByText("connections.form.agentForwarding")).toBeNull();
  expect(screen.queryByText("connections.common.privateKey")).toBeNull();
});

test("an rdp host saves a blank domain as none", async () => {
  const { onSubmit, ref } = renderSsh({
    initial: conn({ connection_type: "rdp", host: "win.corp", port: 3389, rdp: { domain: "CORP" } }),
  });
  fireEvent.change(domainField(), { target: { value: "  " } });
  await act(async () => {
    ref.current!.flush();
  });
  expect(onSubmit.mock.calls[onSubmit.mock.calls.length - 1][0].rdp).toEqual({ view_only: false });
});

test("switching to rdp takes its default port and shows the domain field", async () => {
  const { onSubmit, ref } = renderSsh({ initial: conn({ host: "win" }) });
  expect(screen.queryByText("connections.form.rdpDomainHint")).toBeNull();
  pickProtocol("protocolSsh", "protocolRdp");
  expect(domainField().value).toBe("");
  await act(async () => {
    ref.current!.flush();
  });
  expect(onSubmit.mock.calls[onSubmit.mock.calls.length - 1][0]).toMatchObject({ connection_type: "rdp", host: "win", port: 3389, rdp: { view_only: false } });
});

test("a new file-only host starts with no username", () => {
  renderSsh({ initial: { connection_type: "ftp" } as Connection });
  expect(usernameField().value).toBe("");
});

test("switching protocol swaps an untouched default username", () => {
  renderSsh();
  expect(usernameField().value).toBe("root");
  pickProtocol("protocolSsh", "protocolWebdav");
  expect(usernameField().value).toBe("");
  pickProtocol("protocolWebdav", "protocolSsh");
  expect(usernameField().value).toBe("root");
});

test("switching protocol keeps a typed username", () => {
  renderSsh();
  fireEvent.change(usernameField(), { target: { value: "alice" } });
  pickProtocol("protocolSsh", "protocolFtp");
  expect(usernameField().value).toBe("alice");
});

test.each([
  ["ssh", renderSsh],
  ["serial", renderSerial],
])("%s form labels the pre/post commands as session commands", (_kind, mount) => {
  mount();
  expect(screen.getByText("connections.common.sessionCommands")).toBeTruthy();
  expect(screen.getByText("connections.common.sessionCommandsHint")).toBeTruthy();
});

const keepaliveRow = () => screen.getByText("connections.form.keepalive").closest("[data-form-setting-row]") as HTMLElement;

test("host editor keepalive disables options outside the range", () => {
  usePolicyStore.setState({ machine: { policy: { "appSettings.keepalivePreset": { $range: { allowed: ["fast", "balanced"] } } }, defaults: {} } });
  renderSsh({ initial: conn({ keepalive_preset: "fast" }) });
  expect(keepaliveRow().parentElement!.textContent).toContain("common.policy.rangeAllowed");
  fireEvent.click(keepaliveRow().querySelector("[data-form-select]")!);
  const option = (label: string) => screen.getAllByText(label).slice(-1)[0].closest("button")!;
  expect(option("settings.hosts.keepalivePresets.balanced.label").disabled).toBe(false);
  expect(option("settings.hosts.keepalivePresets.off.label").disabled).toBe(true);
  expect(option("connections.form.inheritKeepalive").disabled).toBe(false);
});

test("host editor keepalive and proxy show the managed state under a lock", () => {
  usePolicyStore.setState({
    machine: { policy: { "appSettings.keepalivePreset": "fast", "appSettings.proxy": { mode: "socks5", host: "corp", port: 3128 } }, defaults: {} },
  });
  renderSsh({ initial: conn({ keepalive_preset: "off" }) });
  expect(keepaliveRow().querySelector("[data-form-select]")!.matches(":disabled")).toBe(true);
  expect(keepaliveRow().parentElement!.textContent).toContain("common.policy.managed");
  expect(screen.getByLabelText("connections.form.proxy.label").matches(":disabled")).toBe(true);
  expect(screen.getByLabelText("connections.form.proxy.host").matches(":disabled")).toBe(true);
  expect(screen.getByLabelText("connections.form.proxy.username").matches(":disabled")).toBe(true);
  expect(screen.getByLabelText("connections.form.proxy.password").matches(":disabled")).toBe(true);
});

test("host editor keepalive shows inherit when the stored preset is outside the range", () => {
  usePolicyStore.setState({ machine: { policy: { "appSettings.keepalivePreset": { $range: { allowed: ["fast", "balanced"] } } }, defaults: {} } });
  renderSsh({ initial: conn({ keepalive_preset: "off" }) });
  expect(keepaliveRow().querySelector("[data-form-select]")!.textContent).toBe("connections.form.inheritKeepalive");
});

const databaseHost = (over: Partial<Connection> = {}) =>
  conn({ connection_type: "database", host: "", port: 5432, username: "", database: { engine: "postgres", tls_mode: "verify" }, ...over });
const lastSubmit = (onSubmit: ReturnType<typeof vi.fn>) => onSubmit.mock.calls[onSubmit.mock.calls.length - 1];

test("a database URL pasted into the host field fills the form and its password goes to the secrets only", async () => {
  const { onSubmit, ref } = renderSsh({ initial: databaseHost() });
  const host = screen.getByPlaceholderText("database.form.hostPlaceholder") as HTMLInputElement;
  fireEvent.change(host, { target: { value: "mysql://app:s3cret@db.internal:3307/shop?ssl-mode=DISABLED" } });
  expect(host.value).toBe("db.internal");
  await act(async () => { ref.current!.flush(); });
  const [data, secrets] = lastSubmit(onSubmit);
  expect(data).toMatchObject({ host: "db.internal", port: 3307, username: "app", database: { engine: "mysql", database: "shop", tls_mode: "disable" } });
  expect(JSON.stringify(data)).not.toContain("s3cret");
  expect(secrets.password).toBe("s3cret");
});

test("a URL without a password clears the one typed before and keeps the username when it names none", async () => {
  const { onSubmit, ref } = renderSsh({ initial: databaseHost({ username: "kept" }) });
  fireEvent.change(screen.getByPlaceholderText("••••••••"), { target: { value: "old-host-pw" } });
  fireEvent.change(screen.getByPlaceholderText("database.form.hostPlaceholder"), { target: { value: "postgres://db.internal/orders" } });
  await act(async () => { ref.current!.flush(); });
  const [data, secrets] = lastSubmit(onSubmit);
  expect(data).toMatchObject({ host: "db.internal", username: "kept", database: { database: "orders" } });
  expect(secrets.password).toBe("");
});

test("a host field paste that is not a readable URL is refused with a message", () => {
  renderSsh({ initial: databaseHost({ host: "db.internal" }) });
  const host = screen.getByPlaceholderText("database.form.hostPlaceholder") as HTMLInputElement;
  fireEvent.change(host, { target: { value: "postgres://u:pw@h:99999/db" } });
  expect(host.value).toBe("db.internal");
  expect(screen.getByText("database.form.urlInvalid")).toBeTruthy();
  fireEvent.change(host, { target: { value: "db.internal2" } });
  expect(screen.queryByText("database.form.urlInvalid")).toBeNull();
});

test("a database client key is saved as the host's secret and its certificate with the settings", async () => {
  const cert = "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----";
  const key = "-----BEGIN PRIVATE KEY-----\nBBBB\n-----END PRIVATE KEY-----";
  const { onSubmit, ref } = renderSsh({ initial: databaseHost({ host: "db.internal" }) });
  fireEvent.change(screen.getByLabelText("database.form.clientCertField"), { target: { value: cert } });
  fireEvent.change(screen.getByLabelText("database.form.clientKey"), { target: { value: key } });
  await act(async () => { ref.current!.flush(); });
  const [data, secrets] = lastSubmit(onSubmit);
  expect(data.database.client_cert_pem).toBe(cert);
  expect(JSON.stringify(data)).not.toContain("PRIVATE KEY");
  expect(secrets.private_key).toBe(key);
});

test("a database host without a client certificate drops a key left from another host type", async () => {
  const { getSecret } = await import("@/services/vault");
  (getSecret as ReturnType<typeof vi.fn>).mockImplementation(async (k: string) => (k === "key:c1" ? "-----BEGIN OPENSSH PRIVATE KEY-----" : null));
  try {
    const { onSubmit, ref } = renderSsh({ initial: databaseHost({ host: "db.internal" }) });
    await act(async () => { await Promise.resolve(); });
    expect((screen.getByLabelText("database.form.clientKey") as HTMLTextAreaElement).value).toBe("");
    fireEvent.change(screen.getByPlaceholderText("database.form.hostPlaceholder"), { target: { value: "db2" } });
    await act(async () => { ref.current!.flush(); });
    expect(lastSubmit(onSubmit)[1].private_key).toBe("");
  } finally {
    (getSecret as ReturnType<typeof vi.fn>).mockImplementation(async () => null);
  }
});

test("the client certificate row is greyed out for SQL Server", () => {
  renderSsh({ initial: databaseHost({ host: "sql", port: 1433, database: { engine: "mssql" } }) });
  expect(screen.getByText("database.form.clientCertUnsupported")).toBeTruthy();
});

test("a database host on a socket path shows the socket field instead of host, port and TLS", () => {
  renderSsh({ initial: conn({ connection_type: "database", host: "/run/mysqld/mysqld.sock", port: 3306, database: { engine: "mariadb" } }) });
  expect((document.querySelector("[data-database-socket]") as HTMLInputElement).value).toBe("/run/mysqld/mysqld.sock");
  expect(screen.queryByText("database.form.sectionTls")).toBeNull();
  expect(screen.queryByPlaceholderText("connections.form.hostPlaceholder")).toBeNull();
});

test("back_to_tcp_clears_the_socket_path", () => {
  renderSsh({ initial: conn({ connection_type: "database", host: "/run/mysqld/mysqld.sock", port: 3306, database: { engine: "mariadb" } }) });
  fireEvent.click(screen.getByText("database.form.routeTcp"));
  expect(document.querySelector("[data-database-socket]")).toBeNull();
  expect((screen.getByPlaceholderText("database.form.hostPlaceholder") as HTMLInputElement).value).toBe("");
  expect(screen.getByText("database.form.sectionTls")).toBeTruthy();
});

const socketHost = (host = "/run/mysqld/mysqld.sock") =>
  conn({ connection_type: "database", host, port: 3306, database: { engine: "mariadb" } });
const socketInput = () => document.querySelector("[data-database-socket]") as HTMLInputElement | null;

test("clicking the selected route keeps the host", () => {
  renderSsh({ initial: conn({ connection_type: "database", host: "db.internal", port: 3306, database: { engine: "mariadb" } }) });
  fireEvent.click(screen.getByText("database.form.routeTcp"));
  expect((screen.getByPlaceholderText("database.form.hostPlaceholder") as HTMLInputElement).value).toBe("db.internal");
  cleanup();
  renderSsh({ initial: socketHost("/srv/db.sock") });
  fireEvent.click(screen.getByText("database.form.routeSocket"));
  expect(socketInput()!.value).toBe("/srv/db.sock");
});

test("emptying the socket path keeps the socket route", () => {
  renderSsh({ initial: socketHost() });
  fireEvent.change(socketInput()!, { target: { value: "" } });
  expect(socketInput()).not.toBeNull();
  expect(screen.queryByText("database.form.sectionTls")).toBeNull();
});

test("a socket path must be absolute", () => {
  renderSsh({ initial: socketHost() });
  fireEvent.change(socketInput()!, { target: { value: "run/mysqld/mysqld.sock" } });
  expect(socketInput()).not.toBeNull();
  expect(screen.getByText("database.form.socketPathInvalid")).toBeTruthy();
});

test("leaving the database protocol drops a socket path from the host", () => {
  renderSsh({ initial: socketHost() });
  fireEvent.click(screen.getAllByText("database.form.protocol")[0]);
  const options = screen.getAllByText("connections.form.protocolSsh");
  fireEvent.click(options[options.length - 1]);
  expect((screen.getByPlaceholderText("connections.form.hostPlaceholder") as HTMLInputElement).value).toBe("");
});


const tcpHostInput = () => screen.getByPlaceholderText("database.form.hostPlaceholder") as HTMLInputElement;

test("a path typed into the TCP host field moves to the socket route", () => {
  renderSsh({ initial: conn({ connection_type: "database", host: "", port: 3306, database: { engine: "mariadb" } }) });
  fireEvent.change(tcpHostInput(), { target: { value: "/" } });
  expect(socketInput()!.value).toBe("/");
  expect(document.activeElement).toBe(socketInput());
  expect(screen.queryByText("database.form.sectionTls")).toBeNull();
});

test("SQL Server keeps a path in the TCP host field", () => {
  renderSsh({ initial: conn({ connection_type: "database", host: "", port: 1433, database: { engine: "mssql" } }) });
  fireEvent.change(tcpHostInput(), { target: { value: "/" } });
  expect(socketInput()).toBeNull();
  expect(tcpHostInput().value).toBe("/");
});

test("a pasted socket URL opens the socket route", () => {
  renderSsh({ initial: conn({ connection_type: "database", host: "", port: 3306, database: { engine: "mariadb" } }) });
  fireEvent.change(tcpHostInput(), { target: { value: "postgresql://app@/orders?host=/var/run/postgresql" } });
  expect(socketInput()!.value).toBe("/var/run/postgresql");
});

test("a .pgpass entry libpq uses for the socket keeps the socket path, another host leaves the socket route", () => {
  renderSsh({ initial: conn({ connection_type: "database", host: "/var/run/postgresql", port: 5432, database: { engine: "postgres" } }) });
  const pick = (name: string) => {
    fireEvent.click(screen.getByText("database.form.pgpassImport"));
    fireEvent.click(screen.getByText(name));
  };
  pick("pick localhost");
  expect(socketInput()!.value).toBe("/var/run/postgresql");
  pick("pick db.internal");
  expect(socketInput()).toBeNull();
  expect(tcpHostInput().value).toBe("db.internal");
});

test("a host on the SSH agent keeps it through an edit and offers no key to paste", async () => {
  const ssh_agent = { key: "ssh-ed25519 AAAA" };
  const { onSubmit, ref } = renderSsh({ initial: conn({ name: "Web", host: "h.example", username: "root", ssh_agent }) });
  await act(async () => { await Promise.resolve(); });
  expect(screen.queryByPlaceholderText(/BEGIN OPENSSH PRIVATE KEY/)).toBeNull();
  fireEvent.change(screen.getByDisplayValue("Web"), { target: { value: "Web 2" } });
  await act(async () => { ref.current!.flush(); });
  expect(lastSubmit(onSubmit)[0]).toMatchObject({ ssh_agent, auth_type: "key", key_id: undefined });
  expect(lastSubmit(onSubmit)[1].private_key).toBeNull();
});

test("an SSH host with an identity says how to reach the SSH agent option", () => {
  renderSsh({ initial: conn({ identity_id: "id-1" }) });
  expect(screen.getByText("connections.sshAgent.identityHint")).toBeTruthy();
  cleanup();
  renderSsh({ initial: conn({}) });
  expect(screen.queryByText("connections.sshAgent.identityHint")).toBeNull();
});

test("local terminal form saves its settings without a host or credentials", async () => {
  const { onSubmit, ref } = renderSsh({
    initial: conn({
      connection_type: "local",
      host: "",
      port: 0,
      username: "",
      local: { shell: "/bin/zsh", cwd: "~/work", startup_command: "tmux attach -t first" },
    }),
  });
  expect(screen.queryByText("connections.form.sectionCredentials")).toBeNull();
  fireEvent.change(screen.getByPlaceholderText("connections.form.namePlaceholder"), { target: { value: "zsh first" } });
  await act(async () => {
    ref.current!.flush();
  });
  const [data] = lastSubmit(onSubmit);
  expect(data).toMatchObject({
    name: "zsh first",
    connection_type: "local",
    host: "",
    port: 0,
    username: "",
    local: { shell: "/bin/zsh", cwd: "~/work", startup_command: "tmux attach -t first" },
  });
});

test("a new local terminal saves after picking the local protocol", async () => {
  const { onSubmit, ref } = renderSsh();
  pickProtocol("protocolSsh", "protocolLocal");
  fireEvent.change(screen.getByPlaceholderText("~"), { target: { value: "~/code" } });
  fireEvent.change(screen.getByPlaceholderText("tmux attach -t first || tmux new -s first"), {
    target: { value: "tmux new -A -s second" },
  });
  await act(async () => {
    ref.current!.flush();
  });
  const [data] = lastSubmit(onSubmit);
  expect(data).toMatchObject({
    connection_type: "local",
    local: { cwd: "~/code", startup_command: "tmux new -A -s second" },
  });
});

test("switching an SSH host to Local keeps its address, username and identity", async () => {
  const { onSubmit, ref } = renderSsh({
    initial: conn({
      connection_type: "ssh",
      host: "prod.example.com",
      port: 2222,
      username: "alice",
      identity_id: "id-1",
      local: undefined,
    }),
  });
  pickProtocol("protocolSsh", "protocolLocal");
  await act(async () => {
    ref.current!.flush();
  });
  const [data] = lastSubmit(onSubmit);
  expect(data).toMatchObject({
    connection_type: "local",
    host: "prod.example.com",
    port: 2222,
    username: "alice",
    identity_id: "id-1",
  });
});

test("switching a local host to SSH keeps its local settings", async () => {
  const local = { shell: "/bin/zsh", cwd: "~/work", startup_command: "tmux attach -t first" };
  const { onSubmit, ref } = renderSsh({
    initial: conn({ connection_type: "local", host: "local.example", port: 22, username: "root", local }),
  });
  pickProtocol("protocolLocal", "protocolSsh");
  await act(async () => {
    ref.current!.flush();
  });
  const [data] = lastSubmit(onSubmit);
  expect(data).toMatchObject({ local });
});

test("editing a local host keeps its stored shell integration override", async () => {
  const { onSubmit, ref } = renderSsh({
    initial: conn({
      connection_type: "local",
      host: "",
      port: 0,
      username: "",
      shell_integration: false,
      local: { shell: "/bin/zsh" },
    }),
  });
  fireEvent.change(screen.getByPlaceholderText("connections.form.namePlaceholder"), { target: { value: "renamed" } });
  await act(async () => {
    ref.current!.flush();
  });
  const [data] = lastSubmit(onSubmit);
  expect(data).toMatchObject({ name: "renamed", shell_integration: false });
});

test("a phone cannot pick Local as a new protocol", () => {
  h.mobile = true;
  renderSsh();
  fireEvent.click(screen.getAllByText("connections.form.protocolSsh")[0]);
  const option = screen.getAllByText("connections.form.protocolLocal").pop()!;
  fireEvent.click(option);
  expect(screen.getByPlaceholderText("connections.form.hostPlaceholder")).toBeTruthy();
  expect(screen.queryByPlaceholderText("~")).toBeNull();
});

test.each([
  ["ssh", () => renderSsh({ initial: conn() })],
  ["serial", () => renderSerial({ initial: conn({ connection_type: "serial", serial_port: "/dev/ttyS0" }) as Connection })],
])("%s form saves an edit once while it stays open", async (_kind, mount) => {
  const { onSubmit } = mount();
  await act(async () => {});
  fireEvent.click(document.querySelector("[data-tag-selector]")!);
  for (let second = 0; second < 5; second++) {
    await act(async () => { vi.advanceTimersByTime(1000); });
  }
  expect(onSubmit).toHaveBeenCalledTimes(1);
});
