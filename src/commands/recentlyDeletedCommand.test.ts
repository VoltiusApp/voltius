// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { commands } from "./core.commands";
import { commandGuard } from "./defineCommand";
import { useSubscriptionStore } from "@/stores/subscriptionStore";
import { useRecentlyDeletedDialogStore } from "@/stores/recentlyDeletedDialogStore";

const cmd = () => commands.find((c) => c.id === "core:recently-deleted")!;
const label = () => { const l = cmd().label; return typeof l === "function" ? l() : l; };

afterEach(() => useRecentlyDeletedDialogStore.setState({ open: false }));

test("the palette command opens the dialog, also without a cloud account", () => {
  useSubscriptionStore.setState({ accountMode: "local", isPro: false });
  expect(label()).toBe("Recently deleted");
  expect(commandGuard(cmd())).toBeUndefined();
  cmd().execute();
  expect(useRecentlyDeletedDialogStore.getState().open).toBe(true);
});
