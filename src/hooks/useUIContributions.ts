import { useMemo } from "react";
import { getShortcutHint, useShortcutStore } from "@/stores/shortcutStore";
import { useUIContributionStore } from "@/stores/uiContributionStore";
import type { ContributedAction, UIContributionFactory, UISlot } from "@/plugins/api";

/** Collect matching slot contributions (pure; shared by the hook and imperative menu builders). */
export function collectUIContributions(
  contributions: Map<string, UIContributionFactory>,
  slot: UISlot,
  ctx?: unknown,
): ContributedAction[] {
  const suffix = `::${slot}`;
  const result: ContributedAction[] = [];
  for (const [key, fn] of contributions) {
    if (!key.endsWith(suffix)) continue;
    let actions: ContributedAction[];
    try {
      actions = fn(ctx);
    } catch {
      continue;
    }
    if (!Array.isArray(actions)) continue;
    for (const action of actions) {
      if (!action || typeof action !== "object") continue;
      if (action.when) {
        try {
          if (!action.when(ctx)) continue;
        } catch {
          continue;
        }
      }
      result.push(action.shortcutId && !action.shortcut
        ? { ...action, shortcut: getShortcutHint(action.shortcutId) || undefined }
        : action);
    }
  }
  return result;
}

/**
 * Returns all actions contributed by plugins to the given slot.
 * Pass `ctx` when the slot expects a context object (e.g. a Connection or SshKey).
 * For context-free slots (bgContextMenu, settings.vaults, etc.) omit ctx.
 */
export function useUIContributions(slot: UISlot, ctx?: unknown): ContributedAction[] {
  const contributions = useUIContributionStore((s) => s.contributions);
  const shortcuts = useShortcutStore((s) => s.shortcuts);
  const pluginShortcuts = useShortcutStore((s) => s.pluginShortcuts);
  const pluginBindings = useShortcutStore((s) => s.pluginBindings);
  return useMemo(
    () => collectUIContributions(contributions, slot, ctx),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [contributions, slot, (ctx as any)?.id ?? ctx, shortcuts, pluginShortcuts, pluginBindings],
  );
}
