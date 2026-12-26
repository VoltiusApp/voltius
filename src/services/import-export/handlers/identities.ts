import type { Identity } from "@/types";
import { storeSecret } from "@/services/vault";
import { reportUploadFailure } from "@/services/secretRouting";
import type { DataTypeHandler } from "../handler";
import type { ExportBundle, IdentityExport } from "../formats";
import type { ExportCtx, ImportCtx, ImportTally, ReloadFns } from "../context";
import { dupesOf, importItem, linkTo, resolveRefs, selectionMethods, skipItem } from "../context";
import { fetchIdentitySecrets, storeIdentitySecrets } from "../secretsLogic";

export const identitiesHandler: DataTypeHandler = {
  key: "identities",
  label: "Identities",
  jsonOnly: true,

  ...selectionMethods<Identity>("identities", "identities", s => s.identities, "keychain"),

  async buildExports(items: unknown[], ctx: ExportCtx, bundle: ExportBundle) {
    // Cascade: pull in identities referenced by connections too
    const selected = items as Identity[];
    const connIdentityIds = new Set(
      (bundle.connections ?? []).map(c => c._identity_eid).filter(Boolean)
    );
    // Cascade is resolved by the orchestrator (it passes effectiveIdentities);
    // export what we received.
    ctx.identityEidMap.clear();
    selected.forEach((i, idx) => ctx.identityEidMap.set(i.id, `i${idx}`));
    bundle.identities = await Promise.all(selected.map(async (i): Promise<IdentityExport> => ({
      _eid: ctx.identityEidMap.get(i.id),
      name: i.name,
      username: i.username,
      ...(await fetchIdentitySecrets(i.id, ctx.readSecret(i))),
      tags: i.tags,
      _key_eid: i.key_id ? ctx.keyEidMap.get(i.key_id) : undefined,
      _folder_eid: i.folder_id ? ctx.folderEidMap.get(i.folder_id) : undefined,
    })));
    bundle.identityRefs = ctx.identityRefs.flatMap((i, idx) => {
      if (!i.name) return [];
      ctx.identityEidMap.set(i.id, `ir${idx}`);
      return [{ _eid: `ir${idx}`, name: i.name, username: i.username }];
    });
    void connIdentityIds; // cascade resolved in registry orchestrator
  },

  async importItems(bundle: ExportBundle, ctx: ImportCtx) {
    const tally: ImportTally = { imported: 0, errors: 0 };
    resolveRefs(bundle.identityRefs, dupesOf(ctx).identity, ctx.identityEidMap);
    for (const identity of bundle.identities) {
      if (skipItem(ctx, identity, dupesOf(ctx).identity(identity), ctx.identityEidMap)) continue;
      const label = identity.name ?? identity.username;
      await importItem(ctx, tally, identity, async () => {
        const saved = await ctx.stores.saveIdentity({
          name: identity.name,
          username: identity.username,
          key_id: linkTo(ctx, ctx.keyEidMap, identity._key_eid, label, "key"),
          tags: ctx.tag ? [...(identity.tags ?? []), ctx.tag] : identity.tags ?? [],
          folder_id: linkTo(ctx, ctx.folderEidMap, identity._folder_eid, label, "folder"),
          vault_id: ctx.vault_id,
        });
        if (identity._eid) ctx.identityEidMap.set(identity._eid, saved.id);
        await storeIdentitySecrets(identity, saved.id, (key, value) =>
          storeSecret(key, value).catch(reportUploadFailure("import")),
        );
      });
    }
    return tally;
  },

  async reload(r: ReloadFns) { await r.loadIdentities(); },
};
