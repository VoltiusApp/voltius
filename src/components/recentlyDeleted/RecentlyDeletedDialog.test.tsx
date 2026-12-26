import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BlobPayload } from "@/services/sync";

const h = vi.hoisted(() => ({
  readLocalState: vi.fn(),
  recoverDeleted: vi.fn(async () => {}),
  eraseDeleted: vi.fn(async () => {}),
  openVaultHistory: vi.fn(),
  toast: vi.fn(),
  mobile: false,
}));

vi.mock("@iconify/react", () => ({ Icon: ({ icon }: { icon: string }) => <i data-icon={icon} /> }));
vi.mock("@/utils/platform", async (orig) => ({ ...(await orig<object>()), useIsMobile: () => h.mobile }));
vi.mock("@/services/sync", async (orig) => ({ ...(await orig<object>()), readLocalState: h.readLocalState }));
vi.mock("@/services/vaultHistory/recentlyDeleted", async (orig) => ({
  ...(await orig<object>()),
  recoverDeleted: h.recoverDeleted,
  eraseDeleted: h.eraseDeleted,
}));
vi.mock("@/stores/vaultHistoryDialogStore", async (orig) => ({ ...(await orig<object>()), openVaultHistory: h.openVaultHistory }));
vi.mock("@/services/appToast", () => ({ appToast: h.toast }));

await import("@/i18n");
const { RecentlyDeletedDialog } = await import("./RecentlyDeletedDialog");
const { useRecentlyDeletedDialogStore } = await import("@/stores/recentlyDeletedDialogStore");
const { useSubscriptionStore } = await import("@/stores/subscriptionStore");
const { useBackStackStore } = await import("@/hooks/useBackInterceptor");
const { versionDayLabel } = await import("@/components/vaultHistory/presentation");
const i18n = (await import("@/i18n")).default;

const OLD = "2026-11-01T00:00:00.000Z";
const TODAY = new Date("2026-12-14T14:57:00").toISOString();
const EARLIER = new Date("2026-12-14T14:54:00").toISOString();
const MONDAY = new Date("2026-11-30T09:12:00").toISOString();

const dead = (id: string, at: string, extra: Record<string, unknown> = {}) => ({
  id, name: id, vault_id: "personal", updated_at: at, deleted_at: at, clocks: { name: OLD, __deleted__: at }, ...extra,
});
const STATE: BlobPayload = {
  files: {
    "ssh_keys.json": JSON.stringify([dead("local-server", TODAY, { key_type: "ed25519" })]),
    "connections.json": JSON.stringify([dead("local", EARLIER, { host: "192.168.1.10", username: "root", key_id: "local-server" })]),
    "snippets.json": JSON.stringify([dead("restart nginx", MONDAY, { command: "sudo systemctl restart nginx" })]),
  },
  secrets: { "key:local-server:private": "pk" },
  secret_clocks: {},
};
const EMPTY: BlobPayload = { files: {}, secrets: {}, secret_clocks: {} };

const initialSub = useSubscriptionStore.getState();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-14T15:00:00"));
  h.readLocalState.mockResolvedValue(STATE);
  useSubscriptionStore.setState({ isPro: false, accountMode: "server" });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  h.mobile = false;
  useSubscriptionStore.setState(initialSub, true);
  useRecentlyDeletedDialogStore.setState({ open: false });
  useBackStackStore.setState({ stack: [] });
});

async function renderOpen() {
  useRecentlyDeletedDialogStore.setState({ open: true });
  render(<RecentlyDeletedDialog />);
  await screen.findByText("local");
}

const recoverButtons = () => screen.getAllByRole("button").filter((b) => /^Recover/.test(b.textContent ?? ""));

test("groups items by day with the day label and count", async () => {
  await renderOpen();
  expect(screen.getByText("3 items")).toBeTruthy();
  expect(screen.getByText("Today")).toBeTruthy();
  expect(screen.getByText(versionDayLabel(i18n.t, MONDAY))).toBeTruthy();
  expect(screen.getByRole("button", { name: "Recover with key" })).toBeTruthy();
  expect(screen.getByText("Also brings back key “local-server”")).toBeTruthy();
});

test("filter narrows by name and detail", async () => {
  await renderOpen();
  fireEvent.change(screen.getByLabelText("Filter deleted items"), { target: { value: "192.168" } });
  expect(screen.getByText("local")).toBeTruthy();
  expect(screen.queryByText("restart nginx")).toBeNull();
  fireEvent.change(screen.getByLabelText("Filter deleted items"), { target: { value: "zzz" } });
  expect(screen.getByText("Nothing matches “zzz”")).toBeTruthy();
});

test("Recover brings the item back with its dependencies, then reloads", async () => {
  await renderOpen();
  h.readLocalState.mockResolvedValue(EMPTY);
  fireEvent.click(screen.getByRole("button", { name: "Recover with key" }));
  await waitFor(() => expect(screen.queryByText("local")).toBeNull());
  const [item, label] = h.recoverDeleted.mock.calls[0] as unknown as [{ id: string; dependencies: { id: string }[] }, string];
  expect(item.id).toBe("local");
  expect(item.dependencies.map((d) => d.id)).toEqual(["local-server"]);
  expect(label).toBe("Restore local");
  expect(h.toast).toHaveBeenCalledWith("success", "local restored", expect.objectContaining({ action: expect.anything() }));
  expect(screen.getByText("Nothing deleted in the last 30 days")).toBeTruthy();
});

test("every Recover is disabled while one runs", async () => {
  let finish = () => {};
  h.recoverDeleted.mockImplementationOnce(() => new Promise<void>((r) => { finish = r; }));
  await renderOpen();
  fireEvent.click(screen.getByRole("button", { name: "Recover with key" }));
  await waitFor(() => expect(recoverButtons().every((b) => (b as HTMLButtonElement).disabled)).toBe(true));
  await act(async () => finish());
});

test("a failed recover says why", async () => {
  h.recoverDeleted.mockRejectedValueOnce(new Error("locked"));
  await renderOpen();
  fireEvent.click(screen.getByRole("button", { name: "Recover with key" }));
  await waitFor(() => expect(h.toast).toHaveBeenCalledWith("error", "Couldn't restore local: locked"));
});

test("empty state", async () => {
  h.readLocalState.mockResolvedValue(EMPTY);
  useRecentlyDeletedDialogStore.setState({ open: true });
  render(<RecentlyDeletedDialog />);
  expect(await screen.findByText("Nothing deleted in the last 30 days")).toBeTruthy();
  expect(screen.queryByLabelText("Filter deleted items")).toBeNull();
});

test("footer opens vault history; greyed with the reason without a cloud account", async () => {
  await renderOpen();
  fireEvent.click(screen.getByRole("button", { name: "Open vault history" }));
  expect(h.openVaultHistory).toHaveBeenCalled();
  expect(useRecentlyDeletedDialogStore.getState().open).toBe(false);
  cleanup();
  useSubscriptionStore.setState({ accountMode: "local" });
  await renderOpen();
  const link = screen.getByRole("button", { name: "Open vault history" }) as HTMLButtonElement;
  expect(link.disabled).toBe(true);
  expect(link.title).toBe("Vault history needs a Voltius Cloud account");
});

test("Delete permanently asks first, then erases and drops the row", async () => {
  await renderOpen();
  fireEvent.click(screen.getAllByRole("button", { name: "Delete permanently" })[0]);
  expect(screen.getByText("Delete “local-server” permanently?")).toBeTruthy();
  h.readLocalState.mockResolvedValue({ ...STATE, files: { ...STATE.files, "ssh_keys.json": "[]" } });
  const [confirm] = screen.getAllByRole("button").filter((b) => b.textContent === "Delete permanently");
  fireEvent.click(confirm);
  await waitFor(() => expect(h.eraseDeleted).toHaveBeenCalledWith(["local-server"]));
  await waitFor(() => expect(screen.queryByText("Delete “local-server” permanently?")).toBeNull());
  expect(h.toast).toHaveBeenCalledWith("success", "local-server deleted permanently");
});

test("mobile: rows show Recover and back closes the page", async () => {
  h.mobile = true;
  await renderOpen();
  expect(screen.getAllByRole("button", { name: "Recover" })).toHaveLength(3);
  expect(screen.getByText("Also brings back key “local-server”")).toBeTruthy();
  expect(screen.getByText("Recently deleted")).toBeTruthy();
  const stack = useBackStackStore.getState().stack;
  act(() => stack[stack.length - 1].close());
  expect(useRecentlyDeletedDialogStore.getState().open).toBe(false);
});
