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
    const head = lo.slice(0, i).padEnd(i, "0");
    if (n - p > 1) return head + DIGITS[(p + n) >> 1];
    return head + DIGITS[p] + mid(lo.slice(i + 1), null);
  }
}

const isValidKey = (k: string) => /^[0-9A-Za-z]*$/.test(k) && !k.endsWith("0");

export function keyBetween(a: string | null, b: string | null): string {
  if ((a !== null && !isValidKey(a)) || (b !== null && !isValidKey(b))) throw new Error("keyBetween: invalid bound");
  if (a !== null && b !== null && a >= b) throw new Error(`keyBetween: ${a} >= ${b}`);
  return mid(a ?? "", b);
}

const keySuffix = (id: string) => id.replace(/[^0-9A-Za-z]/g, "") + "V";

function toBase62(value: number, width: number): string {
  let out = "";
  for (let v = Math.floor(value); v > 0; v = Math.floor(v / BASE)) out = DIGITS[v % BASE] + out;
  return out.padStart(width, "0");
}

export function derivedKey(createdAt: string | undefined, id: string): string {
  const time = Math.max(0, Date.parse(createdAt ?? "") || 0);
  return "1" + toBase62(time, 8) + keySuffix(id);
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
  const keyed = list.map((o) => ({ o, k: effectiveKey(o) }));
  keyed.sort((x, y) => (x.k < y.k ? -1 : x.k > y.k ? 1 : x.o.id < y.o.id ? -1 : x.o.id > y.o.id ? 1 : 0));
  const moving = keyed.filter((e) => movingIds.includes(e.o.id));
  const rest = keyed.filter((e) => !movingIds.includes(e.o.id));
  const t = rest.findIndex((e) => e.o.id === targetId);
  if (moving.length === 0 || t < 0) return [];
  const at = side === "before" ? t : t + 1;
  const reordered = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
  if (reordered.every((e, i) => e === keyed[i])) return [];
  let lo = at > 0 ? rest[at - 1].k : null;
  const hi = at < rest.length ? rest[at].k : null;
  return moving.map(({ o }) => {
    lo = keyBetween(lo, hi) + keySuffix(o.id);
    return { id: o.id, sort_key: lo };
  });
}
