export interface TimestampedEntity {
  id: string;
  updated_at: string;
  deleted_at?: string;
  clocks: Record<string, string>;
}

// Sorted keys: a nested object's key order depends on which side serialised it.
export function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x,
  ) ?? "";
}

export function unionKeys(...maps: object[]): Set<string> {
  return new Set(maps.flatMap((m) => Object.keys(m)));
}

export interface MergeOptions {
  /**
   * On equal clocks a value beats a missing one. For merging remote blobs with each
   * other: there a missing field means that blob's device hasn't seen it.
   */
  fillGaps?: boolean;
}

// What a build writes over a value it can't read: `migrate_enum_fields` in
// storage/config.rs drops an unknown variant, serde fills in the default, and the
// field's clock is left as it was. That write ties with the real value, so it loses
// the tie; otherwise one older device turns the field back everywhere (#1080).
// Add a field here when a new variant is added to an enum that function covers.
const UNREADABLE_FALLBACK = new Map<string, unknown>([["connection_type", "ssh"]]);

// Optional fields whose loss changes what an object may do. Clearing one moves its clock, so on equal
// clocks a missing value was dropped by a version that can't store it, and the present one wins.
const NEVER_LOST = new Set(["targets"]);

// Equal clocks settle on the value, so both sides pick the same winner. A side
// lacking the field (a version that can't store it) keeps its own copy, unless `fillGaps`.
function bWins(
  clockA: string,
  clockB: string,
  valueA: unknown,
  valueB: unknown,
  fallback?: unknown,
  fillGaps = false,
): boolean {
  if (clockA !== clockB) return clockB > clockA;
  if (clockB === "") return false;
  if (valueA === undefined || valueB === undefined) return fillGaps && valueA === undefined && valueB !== undefined;
  if (fallback !== undefined && (valueA === fallback) !== (valueB === fallback)) return valueA === fallback;
  return canonical(valueB) > canonical(valueA);
}

/**
 * Per-field LWW merge of two versions of the same entity.
 *
 * For each field tracked in either entity's `clocks` map, the version with the
 * higher clock wins. A missing clock entry means "never touched on this device"
 * (treated as "" — always loses to any real timestamp).
 *
 * `deleted_at` uses the dedicated "__deleted__" clock key.
 * Tiebreak on equal clocks: see `bWins`.
 */
function mergeTwo<T extends TimestampedEntity>(a: T, b: T, { fillGaps = false }: MergeOptions): T {
  const allFields = unionKeys(a.clocks, b.clocks);
  allFields.delete("__deleted__");

  const merged: Record<string, unknown> = { ...(a as Record<string, unknown>) };
  const mergedClocks: Record<string, string> = {};

  for (const field of allFields) {
    const clockA = a.clocks[field] ?? "";
    const clockB = b.clocks[field] ?? "";
    const valueA = (a as Record<string, unknown>)[field];
    const valueB = (b as Record<string, unknown>)[field];
    if (bWins(clockA, clockB, valueA, valueB, UNREADABLE_FALLBACK.get(field), fillGaps || NEVER_LOST.has(field))) {
      merged[field] = valueB;
      mergedClocks[field] = clockB;
    } else {
      mergedClocks[field] = clockA;
    }
  }

  // Resolve deleted_at via __deleted__ clock
  const delClockA = a.clocks["__deleted__"] ?? "";
  const delClockB = b.clocks["__deleted__"] ?? "";
  if (bWins(delClockA, delClockB, a.deleted_at, b.deleted_at)) {
    merged["deleted_at"] = b.deleted_at;
    if (delClockB) mergedClocks["__deleted__"] = delClockB;
  } else {
    merged["deleted_at"] = a.deleted_at;
    if (delClockA) mergedClocks["__deleted__"] = delClockA;
  }

  merged["clocks"] = mergedClocks;

  const allClockValues = Object.values(mergedClocks);
  merged["updated_at"] = allClockValues.length > 0
    ? allClockValues.reduce((max, v) => (v > max ? v : max))
    : (a.updated_at > b.updated_at ? a.updated_at : b.updated_at);

  return merged as T;
}

/**
 * Per-field LWW merge of two entity collections.
 * Entities present on only one side are kept as-is.
 * Entities present on both sides are field-merged via mergeTwo().
 */
export function mergeEntities<T extends TimestampedEntity>(local: T[], remote: T[], options: MergeOptions = {}): T[] {
  const map = new Map<string, T>();
  for (const item of local) {
    map.set(item.id, item);
  }
  for (const item of remote) {
    const existing = map.get(item.id);
    if (!existing) {
      map.set(item.id, item);
    } else {
      map.set(item.id, mergeTwo(existing, item, options));
    }
  }
  return [...map.values()];
}

function entityDiffers<T extends TimestampedEntity>(a: T, b: T): boolean {
  const fields = unionKeys(a.clocks, b.clocks);
  for (const field of fields) {
    if (a.clocks[field] !== b.clocks[field]) return true;
    const key = field === "__deleted__" ? "deleted_at" : field;
    const valueA = (a as Record<string, unknown>)[key];
    const valueB = (b as Record<string, unknown>)[key];
    if (canonical(valueA) !== canonical(valueB)) return true;
  }
  return false;
}

// Field by field, not by `updated_at`: a remote field older than the newest local clock can still win.
export function entitiesDiffer<T extends TimestampedEntity>(base: T[], merged: T[]): boolean {
  if (base.length !== merged.length) return true;
  const baseById = new Map(base.map((e) => [e.id, e]));
  return merged.some((m) => {
    const b = baseById.get(m.id);
    return !b || entityDiffers(b, m);
  });
}

/**
 * Filter out tombstones for UI display.
 * An entity is alive if never deleted, or revived (updated_at > deleted_at).
 */
export function isAlive(e: { updated_at: string; deleted_at?: string }): boolean {
  return !e.deleted_at || e.updated_at > e.deleted_at;
}

export interface SecretMergeResult {
  /** Live secrets, keyed as before (`password:<id>`, `key:<id>:private`, …). */
  secrets: Record<string, string>;
  /**
   * Per-secret last-write timestamps (RFC3339). A key present here but absent
   * from `secrets` is a tombstone — a deletion that must keep propagating.
   */
  clocks: Record<string, string>;
}

/**
 * Per-secret last-writer-wins merge (issue #35).
 *
 * Each secret carries its own last-write timestamp (`clocks`), so the freshest
 * write wins regardless of which side it came from — fixing both the reported
 * case (a stale remote blob overwriting a just-changed local password) and its
 * mirror (a remote change failing to reach the local device). Deletions are
 * tombstones: a key present in `clocks` but absent from `secrets`. A newer
 * tombstone removes the value; a newer value revives it.
 *
 * A missing clock means "no known write time" (legacy secret written before
 * this mechanism) and sorts oldest, so any genuine timestamped write wins over
 * it. Tie-breaks (equal timestamps) are resolved symmetrically — independent of
 * which argument is "local" — so both devices converge on the same result.
 */
export function mergeSecrets(
  localSecrets: Record<string, string>,
  localClocks: Record<string, string>,
  remoteSecrets: Record<string, string>,
  remoteClocks: Record<string, string>,
): SecretMergeResult {
  const secrets: Record<string, string> = {};
  const clocks: Record<string, string> = {};
  const keys = unionKeys(localSecrets, localClocks, remoteSecrets, remoteClocks);

  for (const key of keys) {
    const lts = localClocks[key] ?? "";
    const rts = remoteClocks[key] ?? "";
    const lHas = key in localSecrets;
    const rHas = key in remoteSecrets;

    let winTs: string;
    let winHas: boolean;
    let winVal: string | undefined;

    if (lts > rts) {
      winTs = lts; winHas = lHas; winVal = localSecrets[key];
    } else if (rts > lts) {
      winTs = rts; winHas = rHas; winVal = remoteSecrets[key];
    } else {
      // Equal timestamps (including two legacy "" secrets): resolve without
      // reference to argument order so both devices agree.
      winTs = lts;
      if (lHas && rHas) {
        // Both present — pick the lexically greater value deterministically.
        winHas = true;
        winVal = localSecrets[key] >= remoteSecrets[key] ? localSecrets[key] : remoteSecrets[key];
      } else if (lHas || rHas) {
        // One present, one tombstone at the same instant → keep the value.
        winHas = true;
        winVal = lHas ? localSecrets[key] : remoteSecrets[key];
      } else {
        winHas = false;
      }
    }

    if (winTs) clocks[key] = winTs; // retain clock for live secrets and tombstones
    if (winHas && winVal !== undefined) secrets[key] = winVal;
  }

  return { secrets, clocks };
}

/** True if two secret or clock maps differ in keys or values (used to detect sync changes). */
export function secretsDiffer(
  a: Record<string, string>,
  b: Record<string, string>,
): boolean {
  const ak = Object.keys(a);
  const bk = Object.keys(b);
  if (ak.length !== bk.length) return true;
  for (const k of ak) {
    if (!(k in b) || a[k] !== b[k]) return true;
  }
  return false;
}

export function stamped<T extends object>(
  fields: T,
  at: string,
): T & { clocks: Record<string, string>; updated_at: string } {
  const clocks = Object.fromEntries(Object.keys(fields).map((k) => [k, at]));
  return { ...fields, clocks, updated_at: at };
}

export function justAfter(clock: string | undefined): string | undefined {
  const t = Date.parse(clock ?? "");
  return Number.isNaN(t) ? undefined : new Date(t + 1).toISOString();
}

export function tombstoned<T extends TimestampedEntity>(e: T, at: string): T {
  return { ...e, updated_at: at, deleted_at: at, clocks: { ...e.clocks, __deleted__: at } };
}
