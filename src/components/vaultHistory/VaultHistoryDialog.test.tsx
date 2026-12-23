import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => {
  class PaymentRequired extends Error {}
  class NotPushed extends Error {}
  class Expired extends Error {}
  class Paused extends Error {}
  return {
    PaymentRequired,
    NotPushed,
    Expired,
    Paused,
    restoreWholeVault: vi.fn(async () => {}),
    paused: vi.fn(() => false),
    undo: vi.fn(async () => {}),
    listVersions: vi.fn(),
    loadVersion: vi.fn(),
    diff: vi.fn(),
    restoreItems: vi.fn(() => ({ marker: "items" })),
    applyRestore: vi.fn(async () => {}),
    readLocalState: vi.fn(),
    startTrialOrCheckout: vi.fn(async () => true),
    toast: vi.fn(),
  };
});

vi.mock("@iconify/react", () => ({ Icon: ({ icon }: { icon: string }) => <i data-icon={icon} /> }));
vi.mock("@/services/vaultHistory/api", () => ({
  listVersions: h.listVersions,
  loadVersion: h.loadVersion,
  VaultHistoryPaymentRequired: h.PaymentRequired,
  VaultVersionExpired: h.Expired,
}));
vi.mock("@/services/vaultHistory/diff", () => ({ diffVaultStates: h.diff }));
vi.mock("@/services/vaultHistory/restore", () => ({
  restoreItems: h.restoreItems,
  restoreWholeVault: h.restoreWholeVault,
  applyRestore: h.applyRestore,
  RestoreNotPushedError: h.NotPushed,
  SyncPausedError: h.Paused,
}));
vi.mock("@/services/sync", () => ({ readLocalState: h.readLocalState, getExcludedObjectIds: () => ["excluded-1"], isSyncPaused: h.paused }));
vi.mock("@/services/promos", () => ({ startTrialOrCheckout: h.startTrialOrCheckout }));
vi.mock("@/services/appToast", () => ({ appToast: h.toast }));

await import("@/i18n");
const { VaultHistoryDialog } = await import("./VaultHistoryDialog");
const { VaultHistorySettingsRow } = await import("./VaultHistorySettingsRow");
const { useVaultHistoryDialogStore, openVaultHistory } = await import("@/stores/vaultHistoryDialogStore");
const { useSubscriptionStore } = await import("@/stores/subscriptionStore");
const { useTeamStore } = await import("@/stores/teamStore");
const { useVaultStore } = await import("@/stores/vaultStore");
const { useHistoryStore } = await import("@/stores/historyStore");

const at = (iso: string) => new Date(iso).toISOString();
const NEWEST = { id: "v-newest", capturedAt: at("2026-12-13T14:00:00"), deviceId: "d", reason: "auto", sizeBytes: 1 };
const MORNING = { id: "v-morning", capturedAt: at("2026-12-13T09:00:00"), deviceId: "d", reason: "auto", sizeBytes: 1 };
const YESTERDAY = { id: "v-yesterday", capturedAt: at("2026-12-12T18:00:00"), deviceId: "d", reason: "pre_restore", sizeBytes: 1 };

const PAYLOAD = { files: {}, secrets: { "password:c2": "old-secret" } };
const CURRENT = { files: {}, secrets: { "password:c2": "new-secret" } };

const REMOVED = {
  id: "c1", type: "connection", file: "connections.json", kind: "removed", name: "prod-db-01", vaultId: "deleted-vault-1",
  changedFields: [], changedSecrets: [], before: { host: "10.0.4.12", username: "postgres" },
};
const MODIFIED = {
  id: "c2", type: "connection", file: "connections.json", kind: "modified", name: "vps-oracle",
  changedFields: ["port"], changedSecrets: ["password:c2"],
  before: { host: "89.168.60.177", port: 22, username: "ubuntu" },
  now: { host: "89.168.60.177", port: 2222, username: "ubuntu" },
};
const ADDED = {
  id: "c5", type: "connection", file: "connections.json", kind: "added", name: "staging-new",
  changedFields: [], changedSecrets: [], now: { host: "staging.internal", username: "deploy" },
};

const initialSub = useSubscriptionStore.getState();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-13T15:00:00"));
  h.listVersions.mockResolvedValue([YESTERDAY, MORNING, NEWEST]);
  h.loadVersion.mockImplementation(async (id: string) => ({
    payload: PAYLOAD,
    capturedAt: [NEWEST, MORNING, YESTERDAY].find((v) => v.id === id)!.capturedAt,
  }));
  h.readLocalState.mockResolvedValue(CURRENT);
  h.diff.mockReturnValue([REMOVED, MODIFIED, ADDED]);
  useSubscriptionStore.setState({ isPro: true });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  useSubscriptionStore.setState(initialSub, true);
  useVaultHistoryDialogStore.setState({ open: false });
  useTeamStore.setState({ teams: [] });
  useVaultStore.setState({ vaults: [{ id: "personal", name: "Personal" }], deletedVaults: {} });
});

async function renderOpen() {
  useVaultHistoryDialogStore.setState({ open: true });
  render(<VaultHistoryDialog />);
  await screen.findByText("prod-db-01");
}

test("lists_changes_for_the_newest_version", async () => {
  useTeamStore.setState({ teams: [{ id: "team-1" } as never] });
  useVaultStore.setState({ vaults: [{ id: "personal", name: "Personal" }, { id: "linked", name: "Shared", teamId: "team-2" }] });
  await renderOpen();
  expect(h.loadVersion).toHaveBeenCalledWith("v-newest");
  expect(screen.getByText(/^3 changes since/)).toBeTruthy();
  expect(screen.getByText("vps-oracle")).toBeTruthy();
  expect(screen.getByText("Created since")).toBeTruthy();
  expect(screen.getByText(/^postgres@10\.0\.4\.12 · Unknown vault deleted-/)).toBeTruthy();
  expect(screen.getByText("deploy@staging.internal")).toBeTruthy();
  const [payload, current, opts] = h.diff.mock.calls[0];
  expect(payload).toBe(PAYLOAD);
  expect(current).toBe(CURRENT);
  expect(opts.capturedAt).toBe(NEWEST.capturedAt);
  expect([...opts.excludedIds]).toEqual(["excluded-1"]);
  expect(opts.isPersonalVault(undefined)).toBe(true);
  expect(opts.isPersonalVault("personal")).toBe(true);
  expect(opts.isPersonalVault("team-1")).toBe(false);
  expect(opts.isPersonalVault("team-2")).toBe(false);
});

test("rows_name_their_vault_when_there_are_several_personal_vaults", async () => {
  useVaultStore.setState({ vaults: [{ id: "personal", name: "Personal" }, { id: "work", name: "Work" }] });
  h.diff.mockReturnValue([{ ...ADDED, vaultId: "work" }, MODIFIED]);
  useVaultHistoryDialogStore.setState({ open: true });
  render(<VaultHistoryDialog />);
  expect(await screen.findByText("deploy@staging.internal · Work")).toBeTruthy();
  expect(screen.getByText(/ · Personal$/)).toBeTruthy();
});

test("selecting_an_hour_loads_that_version", async () => {
  await renderOpen();
  fireEvent.click(document.querySelector('[data-version-id="v-morning"]')!);
  await waitFor(() => expect(h.loadVersion).toHaveBeenLastCalledWith("v-morning"));
  fireEvent.click(document.querySelector('[data-day="2026-12-12"]')!);
  await waitFor(() => expect(h.loadVersion).toHaveBeenLastCalledWith("v-yesterday"));
  expect(await screen.findByText("Before restore")).toBeTruthy();
});

test("compare_expands_fields_and_masks_secrets_until_eye", async () => {
  await renderOpen();
  expect(screen.queryByText("Port")).toBeNull();
  fireEvent.click(screen.getByText("Compare"));
  expect(screen.getByText("Port")).toBeTruthy();
  expect(screen.getByText("22")).toBeTruthy();
  expect(screen.getByText("2222")).toBeTruthy();
  expect(screen.queryByText("old-secret")).toBeNull();
  expect(screen.queryByText("new-secret")).toBeNull();
  fireEvent.click(screen.getByLabelText("Show secrets"));
  expect(screen.getByText("old-secret")).toBeTruthy();
  expect(screen.getByText("new-secret")).toBeTruthy();
});

test("compare_stays_open_when_clicked_the_moment_the_list_appears", async () => {
  // Runs right after the commit, before React's passive effects.
  const observer = new MutationObserver(() => {
    const button = screen.queryByText("Compare");
    if (!button) return;
    observer.disconnect();
    button.click();
  });
  observer.observe(document.body, { childList: true, subtree: true });
  try {
    await renderOpen();
    expect(await screen.findByText("Port")).toBeTruthy();
  } finally {
    observer.disconnect();
  }
});

test("selecting_another_version_closes_the_comparison", async () => {
  await renderOpen();
  fireEvent.click(screen.getByText("Compare"));
  expect(screen.getByText("Port")).toBeTruthy();
  fireEvent.click(document.querySelector('[data-version-id="v-morning"]')!);
  await waitFor(() => expect(h.loadVersion).toHaveBeenLastCalledWith("v-morning"));
  expect(await screen.findByText("Compare")).toBeTruthy();
  expect(screen.queryByText("Port")).toBeNull();
});

test("recover_calls_applyRestore_with_restoreItems_result", async () => {
  await renderOpen();
  fireEvent.click(screen.getByText("Recover"));
  await waitFor(() => expect(h.applyRestore).toHaveBeenCalled());
  expect(h.restoreItems).toHaveBeenCalledWith(PAYLOAD, CURRENT, [REMOVED], expect.any(String));
  expect(h.applyRestore).toHaveBeenCalledWith({ marker: "items" }, expect.stringContaining("prod-db-01"));
});

test("a_recover_finishing_after_another_version_is_picked_keeps_that_versions_changes", async () => {
  await renderOpen();
  const B_ONLY = { ...REMOVED, id: "b1", name: "b-only" };
  h.diff.mockImplementation((_v: unknown, _c: unknown, opts: { capturedAt: string }) =>
    opts.capturedAt === MORNING.capturedAt ? [B_ONLY] : [REMOVED, MODIFIED, ADDED]);
  let finish!: () => void;
  h.applyRestore.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
  fireEvent.click(screen.getByText("Recover"));
  await waitFor(() => expect(h.applyRestore).toHaveBeenCalled());
  fireEvent.click(document.querySelector('[data-version-id="v-morning"]')!);
  expect(await screen.findByText("b-only")).toBeTruthy();
  finish();
  await waitFor(() => expect(h.toast).toHaveBeenCalledWith("success", expect.any(String), expect.anything()));
  await new Promise((r) => setTimeout(r, 0));
  expect(screen.getByText("b-only")).toBeTruthy();
  expect(screen.queryByText("prod-db-01")).toBeNull();
});

test("restore_all_asks_confirmation_with_counts", async () => {
  await renderOpen();
  h.diff.mockReturnValue([REMOVED, { ...REMOVED, id: "c9", name: "other" }, MODIFIED, ADDED]);
  const reads = h.readLocalState.mock.calls.length;
  fireEvent.click(screen.getByText("Restore the whole vault to this date"));
  expect(await screen.findByText("2 deleted items come back")).toBeTruthy();
  expect(h.readLocalState.mock.calls.length).toBeGreaterThan(reads);
  expect(screen.getByText("1 item returns to its earlier version")).toBeTruthy();
  expect(screen.getByText("1 item created since is removed")).toBeTruthy();
  expect(h.restoreWholeVault).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Restore"));
  await waitFor(() => expect(h.restoreWholeVault).toHaveBeenCalledWith(PAYLOAD, expect.objectContaining({ capturedAt: NEWEST.capturedAt })));
  await waitFor(() => expect(useVaultHistoryDialogStore.getState().open).toBe(false));
});

test("restore_all_not_pushed_warns_it_will_be_sent_later", async () => {
  await renderOpen();
  h.restoreWholeVault.mockRejectedValueOnce(new h.NotPushed("offline"));
  fireEvent.click(screen.getByText("Restore the whole vault to this date"));
  fireEvent.click(await screen.findByText("Restore"));
  await waitFor(() => expect(h.toast).toHaveBeenCalledWith(
    "warning",
    "Restored on this device. It will reach your other devices at the next successful sync.",
  ));
});

test("restore_all_failure_reports_nothing_changed", async () => {
  await renderOpen();
  h.restoreWholeVault.mockRejectedValueOnce(new Error("boom"));
  fireEvent.click(screen.getByText("Restore the whole vault to this date"));
  fireEvent.click(await screen.findByText("Restore"));
  await waitFor(() => expect(h.toast).toHaveBeenCalledWith("error", expect.stringContaining("boom")));
  expect(useVaultHistoryDialogStore.getState().open).toBe(true);
});

test("unreadable_version_shows_message_not_error", async () => {
  h.loadVersion.mockResolvedValue({ unreadable: true, capturedAt: NEWEST.capturedAt });
  useVaultHistoryDialogStore.setState({ open: true });
  render(<VaultHistoryDialog />);
  expect(await screen.findByText(/can't be shown/)).toBeTruthy();
  expect(h.toast).not.toHaveBeenCalled();
  expect(h.diff).not.toHaveBeenCalled();
});

test("payment_required_offers_the_trial_instead_of_an_error", async () => {
  h.listVersions.mockRejectedValue(new h.PaymentRequired());
  useVaultHistoryDialogStore.setState({ open: true });
  render(<VaultHistoryDialog />);
  await waitFor(() => expect(h.startTrialOrCheckout).toHaveBeenCalledWith("pro", "vault_history"));
  expect(useVaultHistoryDialogStore.getState().open).toBe(false);
  expect(h.toast).not.toHaveBeenCalled();
});

test("free_user_click_opens_trial_not_dialog", () => {
  useSubscriptionStore.setState({ isPro: false });
  render(<VaultHistorySettingsRow />);
  expect(screen.getByText("Pro")).toBeTruthy();
  fireEvent.click(screen.getByText("Vault history"));
  expect(h.startTrialOrCheckout).toHaveBeenCalledWith("pro", "vault_history");
  expect(useVaultHistoryDialogStore.getState().open).toBe(false);
});

test("pro_user_click_opens_dialog", () => {
  render(<VaultHistorySettingsRow />);
  expect(screen.queryByText("Pro")).toBeNull();
  fireEvent.click(screen.getByText("Vault history"));
  expect(useVaultHistoryDialogStore.getState().open).toBe(true);
  expect(h.startTrialOrCheckout).not.toHaveBeenCalled();
});

test("open_vault_history_gates_on_pro", () => {
  useSubscriptionStore.setState({ isPro: false });
  openVaultHistory();
  expect(useVaultHistoryDialogStore.getState().open).toBe(false);
  useSubscriptionStore.setState({ isPro: true });
  openVaultHistory();
  expect(useVaultHistoryDialogStore.getState().open).toBe(true);
});

const PAUSED = "Sync is paused. Resume sync to restore the whole vault.";

test("restore_all_is_refused_while_sync_is_paused", async () => {
  await renderOpen();
  h.paused.mockReturnValue(true);
  fireEvent.click(screen.getByText("Restore the whole vault to this date"));
  await waitFor(() => expect(h.toast).toHaveBeenCalledWith("error", PAUSED));
  expect(screen.queryByText("Restore")).toBeNull();
  expect(h.restoreWholeVault).not.toHaveBeenCalled();
  h.paused.mockReturnValue(false);
});

test("restore_all_paused_after_the_confirmation_shows_the_pause_message", async () => {
  await renderOpen();
  h.restoreWholeVault.mockRejectedValueOnce(new h.Paused(PAUSED));
  fireEvent.click(screen.getByText("Restore the whole vault to this date"));
  fireEvent.click(await screen.findByText("Restore"));
  await waitFor(() => expect(h.toast).toHaveBeenCalledWith("error", PAUSED));
  expect(useVaultHistoryDialogStore.getState().open).toBe(true);
});

test("personal_vaults_are_known_without_the_team_store", async () => {
  useVaultStore.setState({
    vaults: [{ id: "personal", name: "Personal" }, { id: "work", name: "Work" }, { id: "linked", name: "Shared", teamId: "team-2" }],
    deletedVaults: { "gone-vault": { name: "Old", updatedAt: "2026-12-01T00:00:00.000Z", deletedAt: "2026-12-05T00:00:00.000Z" } },
  });
  await renderOpen();
  const { isPersonalVault } = h.diff.mock.calls[0][2];
  for (const id of [undefined, "personal", "work", "gone-vault"]) expect(isPersonalVault(id)).toBe(true);
  for (const id of ["team-2", "linked", "team-not-loaded"]) expect(isPersonalVault(id)).toBe(false);
});

test("confirm_cannot_be_cancelled_while_restoring", async () => {
  await renderOpen();
  let finish!: () => void;
  h.restoreWholeVault.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
  fireEvent.click(screen.getByText("Restore the whole vault to this date"));
  fireEvent.click(await screen.findByText("Restore"));
  await waitFor(() => expect(h.restoreWholeVault).toHaveBeenCalled());
  const cancel = screen.getByText("Cancel").closest("button")!;
  expect(cancel.disabled).toBe(true);
  fireEvent.click(cancel);
  fireEvent.click(screen.getByText("Cancel").closest('[role="dialog"]')!.parentElement!);
  expect(screen.getByText("Cancel")).toBeTruthy();
  finish();
  await waitFor(() => expect(useVaultHistoryDialogStore.getState().open).toBe(false));
});

test("compare_shows_the_password_label_for_a_secret_only_change", async () => {
  const SECRET_ONLY = { ...MODIFIED, changedFields: [], now: MODIFIED.before };
  h.diff.mockReturnValue([REMOVED, SECRET_ONLY]);
  await renderOpen();
  const before = screen.queryAllByText("Password").length;
  fireEvent.click(screen.getByText("Compare"));
  expect(screen.getAllByText("Password").length).toBe(before + 1);
  expect(screen.getAllByText("•".repeat(10))).toHaveLength(2);
});

test("a_spinner_shows_while_a_version_loads", async () => {
  await renderOpen();
  let finish!: (v: unknown) => void;
  h.loadVersion.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const spinner = () => document.querySelector('[data-icon="lucide:loader-circle"]');
  expect(spinner()).toBeNull();
  fireEvent.click(document.querySelector('[data-version-id="v-morning"]')!);
  await waitFor(() => expect(spinner()).toBeTruthy());
  expect(screen.queryByText("prod-db-01")).toBeNull();
  finish({ payload: PAYLOAD, capturedAt: MORNING.capturedAt });
  expect(await screen.findByText("prod-db-01")).toBeTruthy();
  expect(spinner()).toBeNull();
});

test("an_expired_version_says_so_and_refreshes_the_list", async () => {
  await renderOpen();
  h.loadVersion.mockRejectedValueOnce(new h.Expired());
  h.listVersions.mockResolvedValue([YESTERDAY, NEWEST]);
  fireEvent.click(document.querySelector('[data-version-id="v-morning"]')!);
  expect(await screen.findByText("This version has expired.")).toBeTruthy();
  await waitFor(() => expect(document.querySelector('[data-version-id="v-morning"]')).toBeNull());
  expect(h.listVersions).toHaveBeenCalledTimes(2);
});

test("the_recover_toast_undoes_it", async () => {
  const undo = useHistoryStore.getState().undo;
  useHistoryStore.setState({ undo: h.undo });
  try {
    await renderOpen();
    fireEvent.click(screen.getAllByText("Recover")[0]);
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith("success", expect.any(String), expect.anything()));
    const { action } = h.toast.mock.calls.find(([kind]) => kind === "success")![2];
    expect(action.label).toBe("Undo");
    await action.onClick();
    expect(h.undo).toHaveBeenCalledTimes(1);
  } finally {
    useHistoryStore.setState({ undo });
  }
});
