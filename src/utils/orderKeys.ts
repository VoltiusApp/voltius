export interface Orderable {
  id: string;
  created_at?: string;
  sort_key?: string;
}

export interface SortKeyEntry {
  id: string;
  sort_key: string | null;
}

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE = DIGITS.length;

function mid(lo: string, hi: string | null): string {
  for (let i = 0; ; i++) {
    const p = i < lo.length ? DIGITS.indexOf(lo[i]) : 0;
    const n = hi === null ? BASE : i < hi.length ? DIGITS.indexOf(hi[i]) : 0;
    if (p === n) continue;
    const head = lo.slice(0, i);
    if (n - p > 1) return head + DIGITS[(p + n) >> 1];
    return head + DIGITS[p] + mid(lo.slice(i + 1), null);
  }
}

export function keyBetween(a: string | null, b: string | null): string {
  if (a !== null && b !== null && a >= b) throw new Error(`keyBetween: ${a} >= ${b}`);
  return mid(a ?? "", b);
}

export function keysBetween(a: string | null, b: string | null, n: number): string[] {
  if (n <= 0) return [];
  const m = keyBetween(a, b);
  const left = (n - 1) >> 1;
  return [...keysBetween(a, m, left), m, ...keysBetween(m, b, n - 1 - left)];
}

function toBase62(value: number, width: number): string {
  let out = "";
  for (let v = Math.floor(value); v > 0; v = Math.floor(v / BASE)) out = DIGITS[v % BASE] + out;
  return out.padStart(width, "0");
}

export function derivedKey(createdAt: string | undefined, id: string): string {
  const time = Math.max(0, Date.parse(createdAt ?? "") || 0);
  return "1" + toBase62(time, 8) + id.replace(/[^0-9A-Za-z]/g, "") + "V";
}

export function effectiveKey(o: Orderable): string {
  return o.sort_key ?? derivedKey(o.created_at, o.id);
}

export function planReorder<T extends Orderable>(
  list: readonly T[],
  movingIds: readonly string[],
  targetId: string,
  side: "before" | "after",
): SortKeyEntry[] {
  if (movingIds.includes(targetId)) return [];
  const moving = list.filter((o) => movingIds.includes(o.id));
  const rest = list.filter((o) => !movingIds.includes(o.id));
  const t = rest.findIndex((o) => o.id === targetId);
  if (moving.length === 0 || t < 0) return [];
  const at = side === "before" ? t : t + 1;
  const reordered = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
  if (reordered.every((o, i) => o.id === list[i].id)) return [];
  const prev = at > 0 ? effectiveKey(rest[at - 1]) : null;
  const next = at < rest.length ? effectiveKey(rest[at]) : null;
  return keysBetween(prev, next, moving.length).map((sort_key, i) => ({ id: moving[i].id, sort_key }));
}
