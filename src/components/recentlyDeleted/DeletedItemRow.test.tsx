import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { DeletedItem } from "@/services/vaultHistory/recentlyDeleted";
import type { VaultChange } from "@/services/vaultHistory/diff";

vi.mock("@iconify/react", () => ({ Icon: ({ icon }: { icon: string }) => <i data-icon={icon} /> }));

await import("@/i18n");
const { DeletedItemRow } = await import("./DeletedItemRow");
const { versionTime } = await import("@/components/vaultHistory/presentation");

const dep = (id: string, type: VaultChange["type"], file: string): VaultChange => ({
  id, type, file, kind: "removed", name: id, changedFields: [], changedSecrets: [], before: { name: id },
});
const item = (extra: Partial<DeletedItem> = {}): DeletedItem => ({
  id: "h", type: "connection", file: "connections.json", kind: "removed", name: "local", changedFields: [], changedSecrets: [],
  before: { name: "local", host: "192.168.1.10", username: "root" }, deletedAt: new Date(2026, 11, 10, 14, 54).toISOString(),
  dependencies: [], missingSecret: false, ...extra,
});
const renderRow = (i: DeletedItem, busy = false) => {
  const onRecover = vi.fn();
  const onErase = vi.fn();
  render(<DeletedItemRow item={i} vaultName={null} busy={busy} onRecover={onRecover} onErase={onErase} />);
  return { onRecover, onErase };
};

afterEach(cleanup);

test("shows name, detail, time and Recover", () => {
  const i = item();
  const { onRecover, onErase } = renderRow(i);
  expect(screen.getByText("local")).toBeTruthy();
  expect(screen.getByText("root@192.168.1.10")).toBeTruthy();
  expect(screen.getByText(versionTime(i.deletedAt))).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Recover" }));
  expect(onRecover).toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
  expect(onErase).toHaveBeenCalled();
});

test("with one deleted key the button reads Recover with key and the note names it", () => {
  renderRow(item({ dependencies: [dep("local-server", "key", "ssh_keys.json")] }));
  expect(screen.getByRole("button", { name: "Recover with key" })).toBeTruthy();
  expect(screen.getByText("Also brings back key “local-server”")).toBeTruthy();
});

test("with mixed dependencies the button counts them", () => {
  renderRow(item({ dependencies: [dep("k", "key", "ssh_keys.json"), dep("i", "identity", "identities.json")] }));
  expect(screen.getByRole("button", { name: "Recover with 2 items" })).toBeTruthy();
});

test("a key without its private key is greyed with the reason", () => {
  renderRow(item({ type: "key", file: "ssh_keys.json", name: "old", before: { name: "old" }, missingSecret: true }));
  const button = screen.getByRole("button", { name: "Recover" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(button.title).toBe("The private key is no longer on this device");
});

test("busy disables Recover and Delete permanently", () => {
  renderRow(item(), true);
  expect((screen.getByRole("button", { name: "Recover" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Delete permanently" }) as HTMLButtonElement).disabled).toBe(true);
});
