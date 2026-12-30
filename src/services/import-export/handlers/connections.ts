import { storeSecret } from "@/services/vault";
import type { Connection, JumpHost } from "@/types";
import type { DataTypeHandler } from "../handler";
import type { ConnectionExport, JumpHostExport, ExportBundle, LegacyConnectionIds } from "../formats";
import type { ExportCtx, ImportCtx, ImportTally, ReloadFns } from "../context";
import { dupesOf, importItem, linker, selectionMethods, skipItem } from "../context";
import { reportUploadFailure } from "@/services/secretRouting";
import { omitSecrets, fetchConnectionSecrets, storeConnectionSecrets, resolveConnectionKeyEid } from "../secretsLogic";

export function assignConnectionEids(connections: Connection[], ctx: ExportCtx): void {
  ctx.connectionEidMap.clear();
  connections.forEach((c, i) => ctx.connectionEidMap.set(c.id, `c${i}`));
}

export const connectionsHandler: DataTypeHandler = {
  key: "connections",
  label: "Connections",
  jsonOnly: false,

  ...selectionMethods<Connection>("connections", "connections", s => s.connections, "connection"),

  async buildExports(items: unknown[], ctx: ExportCtx, bundle: ExportBundle) {
    const connections = items as Connection[];
    assignConnectionEids(connections, ctx);
    bundle.connections = await Promise.all(connections.map(async (c, i): Promise<ConnectionExport> => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { id, identity_id, key_id, folder_id, vault_id, pre_snippet_id, post_snippet_id, created_at, last_used_at, updated_at, deleted_at, clocks, distro, jump_hosts, rdp_gateway, ...passthrough } = c;
      const secrets = await fetchConnectionSecrets(c.id, ctx.readSecret(c));
      return {
        ...passthrough,
        _eid: `c${i}`,
        ...secrets,
        _key_eid: resolveConnectionKeyEid(c.key_id, ctx.keyEidMap),
        _identity_eid: c.identity_id ? ctx.identityEidMap.get(c.identity_id) : undefined,
        _folder_eid: c.folder_id ? ctx.folderEidMap.get(c.folder_id) : undefined,
        _pre_snippet_eid: pre_snippet_id ? ctx.snippetEidMap.get(pre_snippet_id) : undefined,
        _post_snippet_eid: post_snippet_id ? ctx.snippetEidMap.get(post_snippet_id) : undefined,
        rdp_gateway: rdp_gateway && {
          host: rdp_gateway.host,
          _identity_eid: rdp_gateway.identity_id ? ctx.identityEidMap.get(rdp_gateway.identity_id) : undefined,
        },
        jump_hosts: jump_hosts?.map((jh): JumpHostExport => {
          // Jump hosts are live references; materialize the referenced
          // connection's address into the export so other formats / cross-vault
          // imports that can't resolve _connection_eid still have an address.
          const ref = connections.find((x) => x.id === jh.connection_id);
          return {
            id: jh.id,
            host: ref?.host ?? jh.host ?? "",
            port: ref?.port ?? jh.port ?? 22,
            username: ref?.username ?? jh.username ?? "",
            _identity_eid: (ref?.identity_id ?? jh.identity_id) ? ctx.identityEidMap.get((ref?.identity_id ?? jh.identity_id)!) : undefined,
            _connection_eid: jh.connection_id ? ctx.connectionEidMap.get(jh.connection_id) : undefined,
          };
        }),
      };
    }));
  },

  async importItems(bundle: ExportBundle, ctx: ImportCtx) {
    const tally: ImportTally = { imported: 0, errors: 0 };

    // Topological sort: connections whose jump host deps are already resolved come first.
    const pending = [...bundle.connections];
    let maxPasses = pending.length + 1;
    while (pending.length > 0 && maxPasses-- > 0) {
      const remaining: ConnectionExport[] = [];
      let anyProgress = false;
      for (const conn of pending) {
        const unresolvedDep = (conn.jump_hosts ?? []).some(
          jh => jh._connection_eid && !ctx.connectionEidMap.has(jh._connection_eid)
        );
        if (unresolvedDep) { remaining.push(conn); continue; }
        anyProgress = true;
        await importOne(conn);
      }
      pending.splice(0, pending.length, ...remaining);
      if (!anyProgress) {
        // Circular or unresolvable deps — import the rest without resolution.
        for (const conn of pending) await importOne(conn);
        break;
      }
    }
    return tally;

    async function importOne(conn: ConnectionExport) {
      if (skipItem(ctx, conn, dupesOf(ctx).connection(conn), ctx.connectionEidMap)) return;
      const link = linker(ctx, conn.name);
      await importItem(ctx, tally, conn, async () => {
        // key_id and the snippet ids only appear in bundles from older builds.
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { _eid, _match_address, _identity_eid, _key_eid, _folder_eid, _pre_snippet_eid, _post_snippet_eid,
          key_id, pre_snippet_id, post_snippet_id, tags, jump_hosts, rdp_gateway, ...rest } = conn as ConnectionExport & LegacyConnectionIds;
        const passthrough = omitSecrets(rest);
        const resolvedJumpHosts: JumpHost[] | undefined = jump_hosts?.map(jh => ({
          id: crypto.randomUUID(),
          connection_id: link(ctx.connectionEidMap, jh._connection_eid, "connection") ?? "",
          host: jh.host,
          port: jh.port,
          username: jh.username,
          identity_id: link(ctx.identityEidMap, jh._identity_eid, "identity", jh.identity_id),
        }));
        const saved = await ctx.stores.saveConnection({
          ...passthrough,
          tags: ctx.tag ? [...tags, ctx.tag] : tags,
          identity_id: link(ctx.identityEidMap, _identity_eid, "identity"),
          key_id: link(ctx.keyEidMap, _key_eid, "key", key_id),
          folder_id: link(ctx.folderEidMap, _folder_eid, "folder"),
          pre_snippet_id: link(ctx.snippetEidMap, _pre_snippet_eid, "snippet", pre_snippet_id),
          post_snippet_id: link(ctx.snippetEidMap, _post_snippet_eid, "snippet", post_snippet_id),
          vault_id: ctx.vault_id,
          jump_hosts: resolvedJumpHosts?.length ? resolvedJumpHosts : undefined,
          rdp_gateway: rdp_gateway && { host: rdp_gateway.host, identity_id: link(ctx.identityEidMap, rdp_gateway._identity_eid, "identity") },
        });
        if (conn._eid) ctx.connectionEidMap.set(conn._eid, saved.id);
        await storeConnectionSecrets(conn, saved.id, (key, value) =>
          storeSecret(key, value).catch(reportUploadFailure("import")),
        );
      });
    }
  },

  async reload(r: ReloadFns) { await r.loadConnections(); },
};
