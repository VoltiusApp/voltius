// Type suggestions for the designer's type combobox: prefix matches first,
// then substring matches, in the engine's own order (most common first).
export const MAX_TYPE_SUGGESTIONS = 60;

export function suggestTypes(types: readonly string[], text: string): string[] {
  const q = text.trim().toLowerCase();
  if (!q) return types.slice(0, MAX_TYPE_SUGGESTIONS);
  const prefix = types.filter((t) => t.toLowerCase().startsWith(q));
  const inner = types.filter((t) => !t.toLowerCase().startsWith(q) && t.toLowerCase().includes(q));
  return [...prefix, ...inner].slice(0, MAX_TYPE_SUGGESTIONS);
}
