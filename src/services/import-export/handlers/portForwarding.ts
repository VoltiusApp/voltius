import type { PortForwardingRule } from "@/types";
import type { DataTypeHandler } from "../handler";
import type { ExportBundle, PortForwardingRuleExport } from "../formats";
import type { ExportCtx, ImportCtx, ImportTally, LinkKind, ReloadFns } from "../context";
import { dupesOf, importItem, linkTo, selectionMethods, skipItem } from "../context";

export const portForwardingHandler: DataTypeHandler = {
  key: "portForwardingRules",
  label: "Port Forwarding",
  jsonOnly: true,

  ...selectionMethods<PortForwardingRule>("portForwardingRules", "portForwarding", s => s.pfRules, "port_forwarding"),

  async buildExports(items: unknown[], ctx: ExportCtx, bundle: ExportBundle) {
    bundle.portForwardingRules = (items as PortForwardingRule[]).map((r, i): PortForwardingRuleExport => ({
      _eid: `p${i}`,
      name: r.name,
      local_port: r.local_port,
      remote_port: r.remote_port,
      remote_host: r.remote_host,
      tunnel_type: r.tunnel_type !== "local" ? r.tunnel_type : undefined,
      bind_host: r.bind_host !== "127.0.0.1" ? r.bind_host : undefined,
      target_host: r.target_host !== "127.0.0.1" ? r.target_host : undefined,
      description: r.description,
      _connection_eids: r.connection_ids
        .map(id => ctx.connectionEidMap.get(id))
        .filter((eid): eid is string => !!eid),
      _folder_eid: r.folder_id ? ctx.folderEidMap.get(r.folder_id) : undefined,
    }));
  },

  async importItems(bundle: ExportBundle, ctx: ImportCtx) {
    const tally: ImportTally = { imported: 0, errors: 0 };
    for (const rule of bundle.portForwardingRules) {
      if (skipItem(ctx, rule, dupesOf(ctx).pfRule(rule))) continue;
      const link = (eidMap: ReadonlyMap<string, string>, eid: string | undefined, kind: LinkKind) =>
        linkTo(ctx, eidMap, eid, rule.name, kind);
      await importItem(ctx, tally, rule, async () => {
        await ctx.stores.createPfRule({
          name: rule.name,
          local_port: rule.local_port,
          remote_port: rule.remote_port,
          remote_host: rule.remote_host,
          tunnel_type: (rule.tunnel_type as import("@/types").TunnelType | undefined) ?? "local",
          bind_host: rule.bind_host ?? "127.0.0.1",
          target_host: rule.target_host ?? "127.0.0.1",
          description: rule.description,
          connection_ids: rule._connection_eids
            .map(eid => link(ctx.connectionEidMap, eid, "connection"))
            .filter((id): id is string => !!id),
          folder_id: link(ctx.folderEidMap, rule._folder_eid, "folder"),
          vault_id: ctx.vault_id,
        });
      });
    }
    return tally;
  },

  async reload(r: ReloadFns) { await r.loadPfRules(); },
};
