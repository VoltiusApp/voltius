// Pure helpers for dump and restore: the streaming chunk sink, object
// selection and restore previews.
import type { DumpOptions } from "@/lib/database/transfer";
import type { ObjectRef, StatementRange } from "@/lib/database/types";

export const RESTORE_MAX_BYTES = 50 * 1024 * 1024;
export const RESTORE_PREVIEW_STATEMENTS = 20;
export const DUMP_BATCH_SIZES = [100, 500, 1000] as const;
/** Dump text is collected up to this size before one append call. */
export const DUMP_FLUSH_BYTES = 1024 * 1024;

export const DEFAULT_DUMP_OPTIONS: DumpOptions = {
  structure: true,
  data: true,
  dropExisting: false,
  batchSize: 500,
};

export interface ChunkSink {
  push: (chunk: string) => Promise<void>;
  /** Writes what is pending; also creates an empty file when nothing was written. */
  flush: () => Promise<void>;
  /** UTF-8 bytes accepted so far. */
  bytes: () => number;
}

/**
 * Coalesces many small dump chunks into appends of about `flushAt` bytes, so
 * a large dump streams to disk with few IPC calls and bounded memory. `write`
 * gets `first` = true exactly once, for the call that must truncate the file.
 */
export function createChunkSink(
  write: (content: string, first: boolean) => Promise<void>,
  flushAt = DUMP_FLUSH_BYTES,
): ChunkSink {
  const encoder = new TextEncoder();
  let pending: string[] = [];
  let pendingBytes = 0;
  let total = 0;
  let first = true;
  const flush = async () => {
    if (!pending.length && !first) return;
    const content = pending.join("");
    pending = [];
    pendingBytes = 0;
    await write(content, first);
    first = false;
  };
  return {
    async push(chunk) {
      const size = encoder.encode(chunk).length;
      pending.push(chunk);
      pendingBytes += size;
      total += size;
      if (pendingBytes >= flushAt) await flush();
    },
    flush,
    bytes: () => total,
  };
}

export function refKey(ref: Pick<ObjectRef, "schema" | "name" | "kind">): string {
  return JSON.stringify([ref.schema, ref.name, ref.kind]);
}

/** Adds or removes `refs` from the selection, returning a new map. */
export function setSelected(
  selection: ReadonlyMap<string, ObjectRef>,
  refs: readonly ObjectRef[],
  on: boolean,
): Map<string, ObjectRef> {
  const next = new Map(selection);
  for (const ref of refs) {
    if (on) next.set(refKey(ref), ref);
    else next.delete(refKey(ref));
  }
  return next;
}

/** Checkbox state of a group of objects. */
export function groupState(selection: ReadonlyMap<string, ObjectRef>, refs: readonly ObjectRef[]): boolean | "mixed" {
  if (!refs.length) return false;
  const count = refs.filter((r) => selection.has(refKey(r))).length;
  return count === 0 ? false : count === refs.length ? true : "mixed";
}

/** Tables first (dependency order is the dumper's job), then views, each by name. */
export function orderedSelection(selection: ReadonlyMap<string, ObjectRef>): ObjectRef[] {
  const rank = (ref: ObjectRef) => (ref.kind === "table" ? 0 : 1);
  return [...selection.values()].sort(
    (a, b) => rank(a) - rank(b) || a.schema.localeCompare(b.schema) || a.name.localeCompare(b.name),
  );
}

export function optionsValid(options: DumpOptions): boolean {
  return (options.structure || options.data) && options.batchSize >= 1 && options.batchSize <= 10_000;
}

/** First statements of a script, each shortened for display. */
export function previewStatements(statements: readonly StatementRange[], count = RESTORE_PREVIEW_STATEMENTS, maxChars = 600): string {
  return statements
    .slice(0, count)
    .map((s) => {
      const text = s.text.trim();
      return text.length > maxChars ? text.slice(0, maxChars) + " …" : text;
    })
    .join(";\n\n");
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}
