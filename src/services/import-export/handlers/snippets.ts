import type { Snippet, SnippetFormData, SnippetStep } from "@/types";
import { refEids, stepsFromExport, stepsToExport } from "../snippetRefs";
import type { DataTypeHandler } from "../handler";
import type { ExportBundle, SnippetExport } from "../formats";
import type { ExportCtx, ImportCtx, ReloadFns } from "../context";
import { dupesOf, linkTo, selectionMethods, skipItem } from "../context";
import { normalizeSnippetSteps } from "@/services/snippetSteps";
import { portableScope } from "@/lib/database/savedQueries";

export const snippetsHandler: DataTypeHandler = {
  key: "snippets",
  label: "Snippets",
  jsonOnly: true,

  ...selectionMethods<Snippet>("snippets", "snippets", s => s.snippets, "snippet"),

  async buildExports(items: unknown[], ctx: ExportCtx, bundle: ExportBundle) {
    // Nested calls travel as `_eid`, so the target must be resolved against the
    // whole selection before any step is written.
    ctx.snippetEidMap.clear();
    (items as Snippet[]).forEach((s, i) => ctx.snippetEidMap.set(s.id, `s${i}`));
    bundle.snippets = (items as Snippet[]).map((s, i): SnippetExport => ({
      _eid: `s${i}`,
      name: s.name,
      steps: stepsToExport(s.steps, ctx.snippetEidMap, s.name),
      description: s.description,
      database: portableScope(s),
      tags: [...s.tags],
      favorite: s.favorite,
      only_for_connection_tags: [...s.only_for_connection_tags],
      only_for_distros: [...s.only_for_distros],
      _folder_eid: s.folder_id ? ctx.snippetFolderEidMap.get(s.folder_id) : undefined,
    }));
  },

  async importItems(bundle: ExportBundle, ctx: ImportCtx) {
    let imported = 0; let errors = 0;
    // A dupe we skip still satisfies calls that point at it — resolve those to
    // the snippet already on this machine rather than failing the caller.
    const eidToId = ctx.snippetEidMap;
    // The bundle's own record, which `ctx.saved` reports on, behind each normalized copy.
    const rawOf = new Map<object, object>();
    const toCreate = bundle.snippets
      .filter(raw => !skipItem(ctx, raw, dupesOf(ctx).snippet(raw), eidToId))
      .map(raw => {
        const normalized = normalizeSnippetSteps(raw);
        rawOf.set(normalized, raw);
        return normalized;
      });

    // Refs are checked before anything is written, so an unresolvable call
    // costs an error instead of leaving a half-built snippet behind.
    const creatable = new Set(toCreate.map(s => s._eid).filter(Boolean) as string[]);
    const resolvable = toCreate.filter((s) => {
      const refs = refEids(s.steps);
      if (refs.every(eid => eid && (creatable.has(eid) || eidToId.has(eid)))) return true;
      errors++;
      return false;
    });

    // Resolved once: both passes write the folder, a lost one is reported once.
    const folderOf = new Map(resolvable.map(s => [s, linkTo(ctx, ctx.snippetFolderEidMap, s._folder_eid, s.name, "folder")]));
    const formData = (s: (typeof resolvable)[number], steps: SnippetStep[]): SnippetFormData => ({
      name: s.name,
      steps,
      description: s.description,
      database: s.database,
      tags: ctx.tag ? [...s.tags, ctx.tag] : s.tags,
      favorite: s.favorite,
      only_for_connection_tags: s.only_for_connection_tags,
      only_for_distros: s.only_for_distros,
      folder_id: folderOf.get(s),
      vault_id: ctx.vault_id,
    });

    // Pass 1 — create every snippet so all ids exist. Nested calls go in with a
    // placeholder, since a bundle may reference forwards or cycle.
    const created: { snippet: (typeof resolvable)[number]; id: string }[] = [];
    for (const s of resolvable) {
      try {
        const placeholder = s.steps.map(st => st.kind === "snippet" ? { ...st, snippet_id: "" } : st);
        const row = await ctx.stores.createSnippet(formData(s, placeholder as SnippetStep[]));
        if (s._eid) eidToId.set(s._eid, row.id);
        created.push({ snippet: s, id: row.id });
        imported++;
      } catch { errors++; }
    }

    // Pass 2 — patch the placeholders now that every id is known.
    for (const { snippet, id } of created) {
      try {
        if (refEids(snippet.steps).length > 0) {
          await ctx.stores.updateSnippet(id, formData(snippet, stepsFromExport(snippet.steps, eidToId, snippet.name)));
        }
        ctx.saved.add(rawOf.get(snippet) ?? snippet);
      } catch { errors++; }
    }
    return { imported, errors };
  },

  async reload(r: ReloadFns) {
    await Promise.all([r.loadSnippets(), r.loadSnippetFolders()]);
  },
};
