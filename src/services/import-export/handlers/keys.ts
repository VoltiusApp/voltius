import { storeSecret } from "@/services/vault";
import type { SshKey } from "@/types";
import type { DataTypeHandler } from "../handler";
import type { ExportBundle, KeyExport, KeyRefExport } from "../formats";
import type { ExportCtx, ImportCtx, ImportTally, ReloadFns } from "../context";
import { dupesOf, importItem, linkTo, resolveRefs, selectionMethods, skipItem } from "../context";
import { reportUploadFailure } from "@/services/secretRouting";
import { fetchKeySecrets, storeKeySecrets } from "../secretsLogic";

export const keysHandler: DataTypeHandler = {
  key: "keys",
  label: "SSH Keys",
  jsonOnly: true,

  ...selectionMethods<SshKey>("keys", "keys", s => s.keys, "keychain"),

  async buildExports(items: unknown[], ctx: ExportCtx, bundle: ExportBundle) {
    const keys = items as SshKey[];
    ctx.keyEidMap.clear();
    keys.forEach((k, i) => ctx.keyEidMap.set(k.id, `k${i}`));
    bundle.keys = await Promise.all(keys.map(async (k): Promise<KeyExport> => ({
      _eid: ctx.keyEidMap.get(k.id),
      name: k.name,
      key_type: k.key_type,
      ...(k.certificate ? { certificate: k.certificate } : {}),
      tags: k.tags,
      ...(await fetchKeySecrets(k.id, ctx.readSecret(k))),
      _folder_eid: k.folder_id ? ctx.folderEidMap.get(k.folder_id) : undefined,
    })));
    const refs = await Promise.all(ctx.keyRefs.map(async (k, i): Promise<KeyRefExport | null> => {
      const public_key = await ctx.publicKey(k);
      return public_key ? { _eid: `kr${i}`, name: k.name, public_key } : null;
    }));
    bundle.keyRefs = refs.filter((r): r is KeyRefExport => r !== null);
    ctx.keyRefs.forEach((k, i) => { if (refs[i]) ctx.keyEidMap.set(k.id, `kr${i}`); });
  },

  async importItems(bundle: ExportBundle, ctx: ImportCtx) {
    const tally: ImportTally = { imported: 0, errors: 0 };
    resolveRefs(bundle.keyRefs, dupesOf(ctx).keyRef, ctx.keyEidMap);
    for (const key of bundle.keys) {
      if (skipItem(ctx, key, dupesOf(ctx).key(key), ctx.keyEidMap)) continue;
      await importItem(ctx, tally, key, async () => {
        const saved = await ctx.stores.saveKey({
          name: key.name, key_type: key.key_type,
          ...(key.certificate ? { certificate: key.certificate } : {}),
          tags: ctx.tag ? [...(key.tags ?? []), ctx.tag] : key.tags ?? [],
          folder_id: linkTo(ctx, ctx.folderEidMap, key._folder_eid, key.name, "folder"),
          vault_id: ctx.vault_id,
        });
        await storeKeySecrets(key, saved.id, (k, value) =>
          storeSecret(k, value).catch(reportUploadFailure("import")),
        );
        if (key._eid) ctx.keyEidMap.set(key._eid, saved.id);
      });
    }
    return tally;
  },

  async reload(r: ReloadFns) { await r.loadKeys(); },
};
