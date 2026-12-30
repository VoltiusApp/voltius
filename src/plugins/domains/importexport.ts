import { HANDLERS, buildBundle, reloadAll } from "@/services/import-export/registry";
import { canCopySecrets } from "@/services/permissions";
import { canFromStoresAsync } from "@/services/permissionsFromStores";
import { toJSON, encryptText, isLocked, madeByNewerVoltius, secretBearingTypes } from "@/services/import-export/formats";
import { clientVersion } from "@/services/clientHeaders";
import { parseImport } from "@/services/import-export/importers";
import { connectionsToCSV } from "@/services/import-export/parsers/csv";
import type { ExportBundle } from "@/services/import-export/formats";
import type { SecretGate, UnresolvedLink } from "@/services/import-export/context";
import { importIntoVault, noReload, reloadFnsOf, storeSlicesOf } from "@/services/import-export/storeAccess";
import { failed, type DomainResult } from "./result";
// Declared in the tool layer: it is the only value toolSurface/tools/importExport.ts
// needs from this module, and importing it by value there would drag this
// domain's whole store graph into the MCP bundle. Re-exported here so every
// other importer of this module is unaffected.
import { EXPORT_TYPES, type ExportType } from "@/plugins/toolSurface/tools/importExport";
export { EXPORT_TYPES, type ExportType };

/** Caller-facing type name → DataTypeHandler key (registry.ts's HANDLERS[].key). */
const HANDLER_KEY: Record<ExportType, string> = {
  connections: "connections",
  identities: "identities",
  keys: "keys",
  snippets: "snippets",
  pf_rules: "portForwardingRules",
};

export interface ExportResult {
  content?: string;
  path?: string;
  encrypted: boolean;
  counts: Record<string, number>;
}

export interface ImportResult {
  imported: number;
  errors: number;
  counts: Record<string, number>;
  dryRun: boolean;
  /** Items left out because the vault already has a matching one. */
  skipped?: string[];
  /** Links the import could not restore, named by the item saved without them. */
  unresolved?: UnresolvedLink[];
  /** Set when the import itself succeeded but the post-import store reload failed partway. */
  reloadWarning?: string;
  /** Set when the file comes from a newer Voltius: what that version added may be missing. */
  newerSchemaWarning?: string;
}

function bundleCounts(bundle: ExportBundle): Record<string, number> {
  const counts: Record<string, number> = { folders: bundle.folders.length };
  for (const h of HANDLERS) {
    counts[h.key] = (bundle[h.key as keyof ExportBundle] as unknown[] | undefined)?.length ?? 0;
  }
  return counts;
}

async function mayExportSecretsGate(): Promise<SecretGate> {
  const can = await canFromStoresAsync();
  return (o) => canCopySecrets(can, o);
}

export async function exportObjects(opts: {
  vaultIds: string[];
  types: ExportType[];
  format: "json" | "csv";
  passphrase?: string;
}): Promise<DomainResult<ExportResult>> {
  const selected = opts.types.length > 0 ? opts.types : [...EXPORT_TYPES];
  // Mirrors ExportTab's mask: a jsonOnly handler (identities, keys, snippets,
  // pf_rules) never appears in a CSV bundle, so counts, secret detection and
  // the emitted content all describe the same artifact.
  const isCsv = opts.format === "csv";
  const enabled: Record<string, boolean> = Object.fromEntries(
    HANDLERS.map((h) => [h.key, selected.some((t) => HANDLER_KEY[t] === h.key) && (!h.jsonOnly || !isCsv)]),
  );
  // The in-memory stores may predate any write that came in over MCP (they are
  // seeded at boot and refreshed only by UI actions). Refresh before reading
  // them: a partial refresh here would silently omit objects from the bundle —
  // the same bug this fixes — so a reload failure fails the export outright
  // rather than degrading, unlike the post-write reload below.
  try {
    await reloadAll(reloadFnsOf());
  } catch (e) {
    return failed(`could not refresh stores before export: ${e instanceof Error ? e.message : String(e)}`);
  }

  let bundle: ExportBundle;
  try {
    // An export is a read of every secret it carries, so it obeys the same
    // per-object View and Copy secrets gate the editors do (issue #190).
    // CSV carries no secrets, so it reads none and an unreadable one can't block it.
    const gate = opts.format === "csv" ? () => false : await mayExportSecretsGate();
    bundle = await buildBundle(enabled, storeSlicesOf(), opts.vaultIds, {}, gate);
  } catch (e) {
    return failed(e instanceof Error ? e.message : String(e));
  }

  const counts = bundleCounts(bundle);
  const secrets = secretBearingTypes(bundle);
  if (secrets.length > 0 && !opts.passphrase) {
    return failed(
      `this export carries secrets (${secrets.join(", ")}); pass a passphrase to receive it encrypted, `
      + "or narrow `types` to a selection that carries none",
    );
  }

  try {
    const plain = opts.format === "csv" ? connectionsToCSV(bundle.connections) : toJSON(bundle);
    if (!opts.passphrase) return { ok: true, result: { content: plain, encrypted: false, counts } };
    return { ok: true, result: { content: await encryptText(plain, opts.passphrase), encrypted: true, counts } };
  } catch (e) {
    return failed(e instanceof Error ? e.message : String(e));
  }
}

const LOCKED_MESSAGE = {
  backup: "this bundle is encrypted; pass the passphrase it was exported with",
  securecrt: "this SecureCRT configuration has a config passphrase; pass it to import its saved passwords",
};

export async function importObjects(opts: {
  content: string;
  vaultId: string;
  passphrase?: string;
  dryRun: boolean;
}): Promise<DomainResult<ImportResult>> {
  let bundle: ExportBundle;
  try {
    const parsed = await parseImport(opts.content);
    if (isLocked(parsed)) {
      if (!opts.passphrase) return failed(LOCKED_MESSAGE[parsed.kind]);
      try {
        bundle = await parsed.unlock(opts.passphrase);
      } catch {
        return failed("could not decrypt this content; the passphrase does not match");
      }
    } else {
      bundle = parsed;
    }
  } catch (e) {
    return failed(e instanceof Error ? e.message : String(e));
  }

  const counts = bundleCounts(bundle);
  const newer = madeByNewerVoltius(bundle, await clientVersion())
    ? { newerSchemaWarning: "this file was written by a newer Voltius; anything that version added and this one doesn't know is left out" }
    : {};
  if (opts.dryRun) return { ok: true, result: { imported: 0, errors: 0, counts, dryRun: true, ...newer } };

  // Same staleness risk as export: a stale duplicate-detection list would
  // re-import an object that already exists over MCP as a "duplicate" and
  // skip it, or (worse) miss a real duplicate and double it. No writes have
  // happened yet, so a reload failure here fails outright rather than
  // proceeding on an unknown store state.
  try {
    await reloadAll(reloadFnsOf());
  } catch (e) {
    return failed(`could not refresh stores before import: ${e instanceof Error ? e.message : String(e)}`);
  }

  let imported: number;
  let errors: number;
  let unresolved: UnresolvedLink[];
  let skipped: string[];
  try {
    ({ imported, errors, unresolved, skipped } = await importIntoVault(bundle, opts.vaultId, noReload));
  } catch (e) {
    return failed(e instanceof Error ? e.message : String(e));
  }

  // The items are already written at this point — a reload failure (e.g. a
  // network hiccup re-fetching team data) must not turn a successful import
  // into a reported failure. Surface it as a warning alongside the real counts.
  const notes = { ...newer, ...(unresolved.length > 0 ? { unresolved } : {}), ...(skipped.length > 0 ? { skipped } : {}) };
  try {
    await reloadAll(reloadFnsOf());
  } catch (e) {
    return {
      ok: true,
      result: {
        imported, errors, counts, dryRun: false, ...notes,
        reloadWarning: `import succeeded but reloading stores afterward failed: ${e instanceof Error ? e.message : String(e)}`,
      },
    };
  }
  return { ok: true, result: { imported, errors, counts, dryRun: false, ...notes } };
}
