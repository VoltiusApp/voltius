import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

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
    toast: vi.fn(),
  };
});

vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/utils/platform", async (orig) => ({ ...(await orig<object>()), useIsMobile: () => true }));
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
vi.mock("@/services/sync", () => ({ readLocalState: h.readLocalState, getExcludedObjectIds: () => [], isSyncPaused: h.paused }));
vi.mock("@/services/appToast", () => ({ appToast: h.toast }));

await import("@/i18n");
const { VaultHistoryDialog } = await import("./VaultHistoryDialog");
const { useVaultHistoryDialogStore } = await import("@/stores/vaultHistoryDialogStore");
const { useSubscriptionStore } = await import("@/stores/subscriptionStore");
const { useVaultStore } = await import("@/stores/vaultStore");
const { useBackStackStore } = await import("@/hooks/useBackInterceptor");
const { versionTime } = await import("./presentation");
const { formatDate } = await import("@/utils/localeFormat");

const at = (iso: string) => new Date(iso).toISOString();
const NEWEST = { id: "v-newest", capturedAt: at("2026-12-13T14:00:00"), deviceId: "d", reason: "auto", sizeBytes: 1 };
const MORNING = { id: "v-morning", capturedAt: at("2026-12-13T09:00:00"), deviceId: "d", reason: "auto", sizeBytes: 1 };
const YESTERDAY = { id: "v-yesterday", capturedAt: at("2026-12-12T18:00:00"), deviceId: "d", reason: "auto", sizeBytes: 1 };
const OLD = { id: "v-old", capturedAt: at("2026-12-10T18:00:00"), deviceId: "d", reason: "pre_restore", sizeBytes: 1 };
const ALL = [NEWEST, MORNING, YESTERDAY, OLD];

const PAYLOAD = { files: {}, secrets: { "password:c2": "old-secret" } };
const CURRENT = { files: {}, secrets: { "password:c2": "new-secret" } };

const REMOVED = {
  id: "c1", type: "connection", file: "connections.json", kind: "removed", name: "prod-db-01",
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
  h.listVersions.mockResolvedValue([OLD, YESTERDAY, MORNING, NEWEST]);
  h.loadVersion.mockImplementation(async (id: string) => ({
    payload: PAYLOAD,
    capturedAt: ALL.find((v) => v.id === id)!.capturedAt,
  }));
  h.readLocalState.mockResolvedValue(CURRENT);
  h.diff.mockReturnValue([REMOVED, MODIFIED, ADDED]);
  useSubscriptionStore.setState({ isPro: true });
  useVaultStore.setState({ vaults: [{ id: "personal", name: "Personal" }] as never });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  useSubscriptionStore.setState(initialSub, true);
  useVaultHistoryDialogStore.setState({ open: false });
  useBackStackStore.setState({ stack: [] });
  vi.unstubAllGlobals();
});

const row = (id: string) => document.querySelector<HTMLElement>(`[data-version-id="${id}"]`)!;

/** Opens the history and waits for every version's change count. */
async function renderOpen() {
  useVaultHistoryDialogStore.setState({ open: true });
  render(<VaultHistoryDialog />);
  await waitFor(() => expect(row("v-newest")).toBeTruthy());
}

async function renderList() {
  await renderOpen();
  await waitFor(() => expect(screen.getAllByText("3 changes since")).toHaveLength(4));
}

async function openVersion(id: string) {
  await renderList();
  fireEvent.click(row(id));
  await screen.findByText("prod-db-01");
}

const loadsOf = (id: string) => h.loadVersion.mock.calls.filter(([v]) => v === id).length;

/** An IntersectionObserver whose entries the test decides: `reveal(id)` puts that version's row on screen. */
function stubObserver() {
  const observed: Array<{ el: Element; cb: (e: Array<{ isIntersecting: boolean }>) => void }> = [];
  vi.stubGlobal("IntersectionObserver", class {
    cb: (e: Array<{ isIntersecting: boolean }>) => void;
    constructor(cb: (e: Array<{ isIntersecting: boolean }>) => void) { this.cb = cb; }
    observe(el: Element) { observed.push({ el, cb: this.cb }); }
    disconnect() {}
  });
  return (id: string) => act(() => {
    for (const o of observed) if (o.el.getAttribute("data-version-id") === id) o.cb([{ isIntersecting: true }]);
  });
}

const back = () => {
  const stack = useBackStackStore.getState().stack;
  act(() => stack[stack.length - 1].close());
};

test("groups_versions_by_day", async () => {
  await renderList();
  expect(screen.getByText("Vault history")).toBeTruthy();
  const group = (id: string) => row(id).closest("[data-version-group]")!.getAttribute("data-version-group");
  expect(group("v-newest")).toBe("today");
  expect(group("v-morning")).toBe("today");
  expect(group("v-yesterday")).toBe("yesterday");
  expect(group("v-old")).toBe("older");
  expect(screen.getByText("Today")).toBeTruthy();
  expect(screen.getByText("Yesterday")).toBeTruthy();
  expect(screen.getByText("Older")).toBeTruthy();
  const ids = [...document.querySelectorAll("[data-version-id]")].map((el) => el.getAttribute("data-version-id"));
  expect(ids).toEqual(["v-newest", "v-morning", "v-yesterday", "v-old"]);
  expect(row("v-newest").textContent).toContain(versionTime(NEWEST.capturedAt));
  expect(row("v-old").textContent).toContain(formatDate(OLD.capturedAt, { weekday: "short", month: "short", day: "numeric" }));
  expect(row("v-old").textContent).toContain("Before restore");
  expect(screen.queryByText("prod-db-01")).toBeNull();
});

test("tapping_a_version_shows_its_changes", async () => {
  await openVersion("v-yesterday");
  expect(screen.getByText(`Yesterday, ${versionTime(YESTERDAY.capturedAt)}`)).toBeTruthy();
  expect(screen.getByText("3 changes since")).toBeTruthy();
  expect(screen.getByText("vps-oracle")).toBeTruthy();
  expect(screen.getByText("deploy@staging.internal")).toBeTruthy();
  expect(screen.getByText("Restore the whole vault to this date")).toBeTruthy();
  expect(row("v-newest")).toBeNull();
});

test("tapping_a_change_opens_the_sheet_with_masked_secret", async () => {
  await openVersion("v-yesterday");
  fireEvent.click(screen.getByText("staging-new"));
  expect(screen.queryByText("Revert to this version")).toBeNull();

  fireEvent.click(screen.getByText("vps-oracle"));
  expect(await screen.findByText("Revert to this version")).toBeTruthy();
  expect(screen.getByText("Port")).toBeTruthy();
  expect(screen.getByText("22")).toBeTruthy();
  expect(screen.getByText("2222")).toBeTruthy();
  expect(screen.queryByText("old-secret")).toBeNull();
  expect(screen.queryByText("new-secret")).toBeNull();
  fireEvent.click(screen.getByLabelText("Show secrets"));
  expect(screen.getByText("old-secret")).toBeTruthy();
  expect(screen.getByText("new-secret")).toBeTruthy();

  fireEvent.click(screen.getByText("Revert to this version"));
  await waitFor(() => expect(h.applyRestore).toHaveBeenCalledWith({ marker: "items" }, expect.stringContaining("vps-oracle")));
  expect(h.restoreItems).toHaveBeenCalledWith(PAYLOAD, CURRENT, [MODIFIED], expect.any(String));
  await waitFor(() => expect(screen.queryByText("Revert to this version")).toBeNull());
});

test("back_the_moment_a_sheet_is_gone_leaves_the_page_below", async () => {
  await openVersion("v-yesterday");
  fireEvent.click(screen.getByText("prod-db-01"));
  await screen.findByText("Recover");
  // Runs right after the commit that removes the sheet, before React's passive effects.
  const observer = new MutationObserver(() => {
    if (screen.queryByText("Recover")) return;
    observer.disconnect();
    const { stack } = useBackStackStore.getState();
    stack[stack.length - 1].close();
  });
  observer.observe(document.body, { childList: true, subtree: true });
  try {
    back();
    await waitFor(() => expect(row("v-yesterday")).toBeTruthy());
  } finally {
    observer.disconnect();
  }
});

test("back_returns_to_previous_page", async () => {
  await openVersion("v-yesterday");
  fireEvent.click(screen.getByText("prod-db-01"));
  expect(await screen.findByText("Recover")).toBeTruthy();

  back();
  await waitFor(() => expect(screen.queryByText("Recover")).toBeNull());
  expect(screen.getByText("vps-oracle")).toBeTruthy();

  back();
  await waitFor(() => expect(row("v-yesterday")).toBeTruthy());
  expect(screen.queryByText("vps-oracle")).toBeNull();
  expect(useVaultHistoryDialogStore.getState().open).toBe(true);

  back();
  expect(useVaultHistoryDialogStore.getState().open).toBe(false);
});

test("restore_all_on_mobile_asks_confirmation_with_counts", async () => {
  await openVersion("v-yesterday");
  h.diff.mockReturnValue([REMOVED, { ...REMOVED, id: "c9", name: "other" }, MODIFIED, ADDED]);
  const reads = h.readLocalState.mock.calls.length;
  fireEvent.click(screen.getByText("Restore the whole vault to this date"));
  expect(await screen.findByText("2 deleted items come back")).toBeTruthy();
  expect(h.readLocalState.mock.calls.length).toBeGreaterThan(reads);
  expect(screen.getByText("1 item returns to its earlier version")).toBeTruthy();
  expect(screen.getByText("1 item created since is removed")).toBeTruthy();
  expect(h.restoreWholeVault).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Restore"));
  await waitFor(() => expect(h.restoreWholeVault).toHaveBeenCalledWith(PAYLOAD, expect.objectContaining({ capturedAt: YESTERDAY.capturedAt })));
  await waitFor(() => expect(useVaultHistoryDialogStore.getState().open).toBe(false));
});

test("older_days_with_several_versions_show_the_time", async () => {
  const OLD_MORNING = { ...OLD, id: "v-old-morning", capturedAt: at("2026-12-10T09:00:00"), reason: "auto" };
  ALL.push(OLD_MORNING);
  try {
    h.listVersions.mockResolvedValue([OLD_MORNING, OLD, NEWEST]);
    await renderOpen();
    await waitFor(() => expect(row("v-old-morning")).toBeTruthy());
    expect(row("v-old").textContent).toContain(versionTime(OLD.capturedAt));
    expect(row("v-old-morning").textContent).toContain(versionTime(OLD_MORNING.capturedAt));
  } finally {
    ALL.pop();
  }
});

test("counts_only_rows_on_screen", async () => {
  const reveal = stubObserver();
  await renderOpen();
  await waitFor(() => expect(row("v-newest").textContent).toContain("3 changes since"));
  expect(h.loadVersion.mock.calls.map(([id]) => id)).toEqual(["v-newest"]);
  reveal("v-old");
  await waitFor(() => expect(row("v-old").textContent).toContain("3 changes since"));
  expect(loadsOf("v-morning")).toBe(0);
  expect(loadsOf("v-yesterday")).toBe(0);
  expect(row("v-morning").textContent).not.toContain("changes since");
});

test("counted_versions_are_not_downloaded_again", async () => {
  await renderList();
  for (const v of ALL) expect(loadsOf(v.id)).toBe(1);
  fireEvent.click(row("v-yesterday"));
  await screen.findByText("prod-db-01");
  back();
  await waitFor(() => expect(row("v-morning")).toBeTruthy());
  fireEvent.click(row("v-morning"));
  await screen.findByText("prod-db-01");
  expect(h.loadVersion).toHaveBeenCalledTimes(4);
});

test("a_version_that_fails_to_load_gets_no_count_and_the_others_carry_on", async () => {
  const load = h.loadVersion.getMockImplementation()!;
  h.loadVersion.mockImplementation(async (id: string) => {
    if (id === "v-morning") throw new Error("offline");
    return load(id);
  });
  await renderOpen();
  await waitFor(() => expect(screen.getAllByText("3 changes since")).toHaveLength(3));
  expect(row("v-morning").textContent).not.toContain("changes since");
  expect(row("v-old").textContent).toContain("3 changes since");
});

test("a_recover_recounts_from_the_cached_versions", async () => {
  await openVersion("v-yesterday");
  const reads = h.readLocalState.mock.calls.length;
  h.diff.mockReturnValue([REMOVED, ADDED]);
  fireEvent.click(screen.getByText("vps-oracle"));
  fireEvent.click(await screen.findByText("Revert to this version"));
  await waitFor(() => expect(h.applyRestore).toHaveBeenCalled());
  await waitFor(() => expect(screen.queryByText("Revert to this version")).toBeNull());
  back();
  await waitFor(() => expect(screen.getAllByText("2 changes since")).toHaveLength(4));
  expect(h.loadVersion).toHaveBeenCalledTimes(4);
  expect(h.readLocalState.mock.calls.length).toBeGreaterThan(reads);
});
