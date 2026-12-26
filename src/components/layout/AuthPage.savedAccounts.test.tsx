// @vitest-environment jsdom
import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SavedAccount } from "@/services/savedAccounts";
import { DEFAULT_SERVER_URL } from "@/utils/serverInstance";

const h = vi.hoisted(() => ({
  getSavedAccounts: vi.fn(async (): Promise<SavedAccount[]> => []),
  switchToAccount: vi.fn(async (_account: SavedAccount) => {}),
  removeSavedAccount: vi.fn(async (_id: string) => {}),
  createLocalAccountNoPassword: vi.fn(async () => {}),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  Trans: () => null,
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({
  Icon: ({ icon, className }: { icon: string; className?: string }) => <i data-icon={icon} className={className} />,
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("./LogoBadge", () => ({ default: () => null }));
vi.mock("@/services/account", () => ({
  createLocalAccountNoPassword: h.createLocalAccountNoPassword,
  createServerAccount: vi.fn(),
  authenticateServerAccount: vi.fn(),
  login: vi.fn(),
}));
vi.mock("@/services/savedAccounts", () => ({
  addAccount: vi.fn(),
  getSavedAccounts: h.getSavedAccounts,
  switchToAccount: h.switchToAccount,
  removeSavedAccount: h.removeSavedAccount,
}));
vi.mock("@/stores/notificationStore", () => ({ APP_SOURCE: { kind: "app" },
  useNotificationStore: (sel: (s: unknown) => unknown) => sel({ addToast: vi.fn() }),
}));
vi.mock("@/components/shared/VaultBackups", () => ({ VaultBackups: () => null }));
vi.mock("@/hooks/useSystemAuthPrompt", () => ({
  useSystemAuthPrompt: () => ({ available: false, checked: true, busy: false, outcome: null, prompt: vi.fn() }),
}));
vi.mock("@/services/vaultBinding", () => ({
  rebindAfterPassword: vi.fn(),
  unlockWithSystemAuth: vi.fn(),
}));

import AuthPage from "./AuthPage";

const ACCOUNT = {
  account_id: "ada", mode: "server", email: "ada@example.com", server_url: "https://voltius.example.tld",
  jwt: null, refresh_token: null, wrapped_user_secrets: null,
} satisfies SavedAccount;

const CLOUD = { ...ACCOUNT, account_id: "grace", email: "grace@example.com", server_url: DEFAULT_SERVER_URL } satisfies SavedAccount;

beforeEach(() => {
  vi.clearAllMocks();
  h.getSavedAccounts.mockResolvedValue([]);
});
afterEach(cleanup);

const renderHome = () => render(<AuthPage isLocked={false} onReady={vi.fn()} />);

test("with no saved account the home screen is unchanged", async () => {
  renderHome();
  await waitFor(() => expect(h.getSavedAccounts).toHaveBeenCalled());
  expect(screen.queryByText("layout.auth.savedAccounts")).toBeNull();
  expect(screen.getByText("layout.auth.getStarted")).toBeTruthy();
});

test("saved accounts are offered with their instance, and one click continues as that account", async () => {
  h.getSavedAccounts.mockResolvedValue([ACCOUNT, CLOUD]);
  h.switchToAccount.mockReturnValue(new Promise(() => {}));
  renderHome();

  await screen.findByText("layout.auth.savedAccounts");
  expect(screen.getByText("voltius.example.tld")).toBeTruthy();
  expect(screen.getByText(CLOUD.email)).toBeTruthy();

  await userEvent.click(screen.getByText(ACCOUNT.email));
  expect(h.switchToAccount).toHaveBeenCalledWith(ACCOUNT);
  expect(h.createLocalAccountNoPassword).not.toHaveBeenCalled();

  const row = screen.getByText(ACCOUNT.email).closest("button")!;
  expect(row.disabled).toBe(true);
  expect(row.querySelector('[data-icon="lucide:loader-circle"]')).toBeTruthy();

  await userEvent.click(screen.getByText(CLOUD.email));
  expect(h.switchToAccount).toHaveBeenCalledTimes(1);
});

test("a switch that fails says so and lets the user pick again", async () => {
  h.getSavedAccounts.mockResolvedValue([ACCOUNT]);
  h.switchToAccount.mockRejectedValueOnce(new Error("keychain refused"));
  renderHome();

  await userEvent.click(await screen.findByText(ACCOUNT.email));
  await screen.findByText("layout.sidebarAccount.switchFailed");
  expect(screen.getByText(ACCOUNT.email).closest("button")!.disabled).toBe(false);

  await userEvent.click(screen.getByText(ACCOUNT.email));
  expect(h.switchToAccount).toHaveBeenCalledTimes(2);
});

test("removing a saved account asks first, then drops it from the list without switching", async () => {
  h.getSavedAccounts.mockResolvedValue([ACCOUNT, CLOUD]);
  renderHome();

  const [remove] = await screen.findAllByTitle("layout.sidebarAccount.removeSavedAccount");
  await userEvent.click(remove);
  await screen.findByText("layout.sidebarAccount.removeTitle");
  expect(h.removeSavedAccount).not.toHaveBeenCalled();

  await userEvent.click(screen.getByText("layout.sidebarAccount.removeConfirm"));
  await waitFor(() => expect(h.removeSavedAccount).toHaveBeenCalledWith(ACCOUNT.account_id));
  await waitFor(() => expect(screen.queryByText(ACCOUNT.email)).toBeNull());
  expect(screen.getByText(CLOUD.email)).toBeTruthy();
  expect(h.switchToAccount).not.toHaveBeenCalled();
});

test("the locked screen does not offer saved accounts", async () => {
  h.getSavedAccounts.mockResolvedValue([ACCOUNT]);
  render(<AuthPage isLocked onReady={vi.fn()} />);
  await screen.findByText("layout.auth.unlock");
  expect(h.getSavedAccounts).not.toHaveBeenCalled();
  expect(screen.queryByText(ACCOUNT.email)).toBeNull();
});
