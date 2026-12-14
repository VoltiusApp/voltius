// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";

const startTrialOrCheckout = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/services/promos", () => ({ startTrialOrCheckout }));

import { commands } from "./core.commands";
import { commandBadge } from "./defineCommand";
import { useSubscriptionStore } from "@/stores/subscriptionStore";
import { useVaultHistoryDialogStore } from "@/stores/vaultHistoryDialogStore";

const cmd = () => commands.find((c) => c.id === "core:vault-history")!;
const label = () => { const l = cmd().label; return typeof l === "function" ? l() : l; };

afterEach(() => {
  useVaultHistoryDialogStore.setState({ open: false });
  startTrialOrCheckout.mockClear();
});

test("palette_command_opens_dialog", () => {
  useSubscriptionStore.setState({ isPro: true });
  expect(label()).toBe("Vault History");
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
