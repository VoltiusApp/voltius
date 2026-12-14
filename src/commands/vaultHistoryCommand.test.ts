// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const startTrialOrCheckout = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/services/promos", () => ({ startTrialOrCheckout }));

import { commands } from "./core.commands";
import { commandBadge, commandGuard } from "./defineCommand";
import { useSubscriptionStore } from "@/stores/subscriptionStore";
import { useVaultHistoryDialogStore } from "@/stores/vaultHistoryDialogStore";

const cmd = () => commands.find((c) => c.id === "core:vault-history")!;
const label = () => { const l = cmd().label; return typeof l === "function" ? l() : l; };

beforeEach(() => useSubscriptionStore.setState({ accountMode: "server" }));
afterEach(() => {
  useVaultHistoryDialogStore.setState({ open: false });
  startTrialOrCheckout.mockClear();
});

test("palette_command_opens_dialog", () => {
  useSubscriptionStore.setState({ isPro: true });
  expect(label()).toBe("Vault History");
  expect(commandGuard(cmd())?.()).toBeUndefined();
  expect(commandBadge(cmd())?.()).toBeUndefined();
  cmd().execute();
  expect(useVaultHistoryDialogStore.getState().open).toBe(true);
});

test("palette_command_offers_the_trial_to_free_users_with_a_pro_badge", () => {
  useSubscriptionStore.setState({ isPro: false });
  expect(commandBadge(cmd())?.()).toBe("Pro");
  cmd().execute();
  expect(useVaultHistoryDialogStore.getState().open).toBe(false);
  expect(startTrialOrCheckout).toHaveBeenCalledWith("pro", "vault_history");
});

test("palette_command_in_local_mode_reports_it_needs_a_cloud_account", () => {
  useSubscriptionStore.setState({ accountMode: "local", isPro: false });
  expect(commandGuard(cmd())?.()).toEqual({ message: "Vault history needs a Voltius Cloud account", proceed: false });
  expect(commandBadge(cmd())?.()).toBeUndefined();
});
