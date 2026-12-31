import { test, expect, vi, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ addToast: vi.fn(), setVaultDefault: vi.fn(async (_t: string, _id: string | null) => {}), byTeam: {} as Record<string, string>, blocked: undefined as string | undefined }));
vi.mock("@/hooks/useIdentityBlockedReason", () => ({ useIdentityBlockedReason: () => () => h.blocked }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/hooks/useCredentialPlan", () => ({
  useVaultPickChoices: () => [{ id: "own", username: "alice", name: "Alice (laptop key)" }],
}));
vi.mock("@/stores/identityPickStore", () => ({
  useIdentityPickStore: (sel: (s: unknown) => unknown) => sel({ byTeam: h.byTeam, setVaultDefault: h.setVaultDefault }),
}));
vi.mock("@/stores/teamStore", () => ({ useTeamStore: (sel: (s: unknown) => unknown) => sel({ teams: [{ id: "t1", name: "Ops" }] }) }));

vi.mock("@/stores/notificationStore", () => ({ APP_SOURCE: { kind: "app" }, useNotificationStore: { getState: () => ({ addToast: h.addToast }) } }));

import { VaultIdentityDialog } from "./VaultIdentityDialog";

beforeEach(() => {
  cleanup();
  h.blocked = undefined;
  vi.clearAllMocks();
});

test("choosing an identity and saving sets the vault default", async () => {
  const onClose = vi.fn();
  render(<VaultIdentityDialog teamId="t1" onClose={onClose} />);
  fireEvent.click(screen.getByText("Alice (laptop key)"));
  fireEvent.click(screen.getByText("common.action.save"));
  await vi.waitFor(() => expect(h.setVaultDefault).toHaveBeenCalledWith("t1", "own"));
  expect(onClose).toHaveBeenCalled();
});

test("a blocked identity shows its reason and cannot be chosen", () => {
  h.blocked = "Needs View secrets";
  render(<VaultIdentityDialog teamId="t1" onClose={vi.fn()} />);
  const row = screen.getByText("Alice (laptop key)").closest("button")!;
  expect(row.disabled).toBe(true);
  expect(row.textContent).toContain("Needs View secrets");
});

test("No default clears it", async () => {
  h.byTeam = { t1: "own" };
  render(<VaultIdentityDialog teamId="t1" onClose={vi.fn()} />);
  fireEvent.click(screen.getByText("connections.vaultIdentity.none"));
  fireEvent.click(screen.getByText("common.action.save"));
  await vi.waitFor(() => expect(h.setVaultDefault).toHaveBeenCalledWith("t1", null));
});

test("a failed save keeps the dialog open and shows an error toast", async () => {
  h.setVaultDefault.mockRejectedValueOnce(new Error("nope"));
  const onClose = vi.fn();
  render(<VaultIdentityDialog teamId="t1" onClose={onClose} />);
  fireEvent.click(screen.getByText("common.action.save"));
  await vi.waitFor(() => expect(h.addToast).toHaveBeenCalledWith(expect.objectContaining({ message: "nope", severity: "error" })));
  expect(onClose).not.toHaveBeenCalled();
});
