/** "answers" only adds the automatic answers to the host that is already there. */
export type ItemAction = "include" | "skip" | "overwrite" | "answers";

export type ItemMeta = { isDupe: boolean; answers?: boolean; canOverwrite?: boolean };

/** What a row does when it isn't skipped. */
export const activeAction = (m: ItemMeta): ItemAction => (m.answers ? "answers" : "include");

export const ITEM_TYPES = ["connections", "keys", "identities", "snippets", "pfRules"] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

export function defaultActions(
  meta: Record<ItemType, ItemMeta[]>,
  keysToTeam: boolean,
  previous: ReadonlyMap<string, ItemAction>,
  touched: ReadonlySet<string>,
): Map<string, ItemAction> {
  const actions = new Map<string, ItemAction>();
  for (const type of ITEM_TYPES) {
    meta[type].forEach((m, i) => {
      const key = `${type}:${i}`;
      const chosen = touched.has(key) ? previous.get(key) : undefined;
      const gone = (chosen === "answers" && !m.answers) || (chosen === "overwrite" && m.canOverwrite === false);
      const kept = gone ? undefined : chosen;
      const skips = (m.isDupe && !m.answers) || (type === "keys" && keysToTeam);
      actions.set(key, kept ?? (skips ? "skip" : activeAction(m)));
    });
  }
  return actions;
}

export function setActions(
  prev: ReadonlyMap<string, ItemAction>,
  keys: readonly string[],
  action: ItemAction,
  touched: Set<string>,
): Map<string, ItemAction> {
  const next = new Map(prev);
  for (const key of keys) {
    touched.add(key);
    next.set(key, action);
  }
  return next;
}
