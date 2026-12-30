import { z } from "zod";
import type { Tool } from "../types";
import type { ToolSurfacePorts } from "../coreTools";
import { refusal } from "../refusal";
import { makeGate, objectOp, unwrapDomain } from "./helpers";

export const IMPORT_EXPORT_PERMISSIONS = ["importexport:read", "importexport:write", "fs"] as const;

// Declared here, not in the domain: this is the only value the tool layer
// needs from import-export, and the domain module drags in all seven object
// stores. Anything under toolSurface/ that imports a domain module by value
// pulls that whole graph into the MCP bundle; the domain re-exports this
// from here instead so nothing else changes.
export const EXPORT_TYPES = ["connections", "identities", "keys", "snippets", "pf_rules"] as const;
export type ExportType = typeof EXPORT_TYPES[number];

export function buildImportExportTools(ports: ToolSurfacePorts): Tool[] {
  const gate = makeGate(ports);
  const op = objectOp(ports, gate);

  return [
    {
      name: "export_objects",
      description:
        "Export saved objects — connections, identities, SSH keys, snippets, port-forwarding rules "
        + "— from one or more vaults. If the selection carries any secret (a password, a private "
        + "key, a passphrase, a connection note), the call is refused unless you pass a passphrase, "
        + "and the result is then encrypted with it: you get ciphertext, not the secrets. A CSV "
        + "export never carries secrets, so it needs no passphrase. With "
        + "`path`, the bundle is written to that file — which must be under the user's home "
        + "directory — and only the path and per-type counts come back; without it, the bundle is "
        + "returned inline.",
      risk: "prompt",
      schema: z.object({
        vault_ids: z.array(z.string()).optional(),
        types: z.array(z.enum(EXPORT_TYPES)).optional(),
        format: z.enum(["json", "csv"]).optional(),
        passphrase: z.string().optional(),
        path: z.string().optional(),
      }),
      execute: async (raw) =>
        op("export_objects", "agent.objects_exported", (a) => ({
          // The shape of the call only: never the path, the content, or the
          // passphrase — this reads every secret the user owns in one call.
          types: (a.types as string[] | undefined) ?? [...EXPORT_TYPES],
          vaultIds: (a.vault_ids as string[] | undefined) ?? ["personal"],
          encrypted: a.passphrase !== undefined,
          destination: a.path ? "path" : "inline",
        }), raw, async (a) => {
          const result = await ports.api.importExport.export({
            vaultIds: (a.vault_ids as string[] | undefined) ?? ["personal"],
            types: (a.types as ExportType[] | undefined) ?? [...EXPORT_TYPES],
            format: (a.format as "json" | "csv" | undefined) ?? "json",
            passphrase: a.passphrase as string | undefined,
          });
          if (!result.ok) return refusal(result.error);
          const { content, encrypted, counts } = result.result;
          const path = a.path as string | undefined;
          if (!path) return { content, encrypted, counts };
          await ports.api.fs.writeText(path, content ?? "");
          // The content is deliberately withheld once it is on disk: putting it in
          // the response too would defeat the point of asking for a path.
          return { path, encrypted, counts };
        }),
    },
    {
      name: "import_objects",
      description:
        "Import a bundle produced by export_objects, or a Termius, MobaXterm, ZOC, PuTTY, SecureCRT (session "
        + ".ini or XML export), CSV or OpenSSH client config, into one vault. Give it `content` or a `path` — a path "
        + "must be under the user's home directory. An encrypted bundle needs the passphrase it was "
        + "exported with, and a SecureCRT config protected by a config passphrase needs that. Importing "
        + "only ever adds: existing items are matched (a host by host, port and username) and skipped, "
        + "never overwritten; their names come back in `skipped`. With "
        + "dry_run: true, nothing is written and you get the per-type counts the bundle contains.",
      risk: "prompt",
      schema: z.object({
        content: z.string().optional(),
        path: z.string().optional(),
        vault_id: z.string().optional(),
        passphrase: z.string().optional(),
        dry_run: z.boolean().optional(),
      }),
      execute: async (raw) => {
        // Doomed before the gate: nothing to import raises no approval card.
        if (raw.content === undefined && raw.path === undefined) {
          return refusal("import_objects needs either content or path");
        }
        return op("import_objects", "agent.objects_imported", (a) => ({
          vaultId: String(a.vault_id ?? "personal"),
          dryRun: a.dry_run === true,
          // Bundle contents are the user's own data; only the shape of the call
          // goes on a row that can leave the device.
          source: a.path ? "path" : "inline",
        }), raw, async (a) => {
          const content = a.content !== undefined
            ? String(a.content)
            : await ports.api.fs.readText(String(a.path));
          return unwrapDomain(await ports.api.importExport.import({
            content,
            vaultId: String(a.vault_id ?? "personal"),
            passphrase: a.passphrase as string | undefined,
            dryRun: a.dry_run === true,
          }));
        });
      },
    },
    {
      name: "ssh_config_sync",
      description:
        "Read ~/.ssh/config now and bring the hosts it manages up to date (desktop only). Returns how many "
        + "hosts were created, updated and removed, and which aliases are not synced and why. Refused when the "
        + "user has not turned on continuous sync in Settings › Hosts; this tool cannot turn it on.",
      risk: "prompt",
      schema: z.object({}),
      execute: async (raw) =>
        op("ssh_config_sync", "agent.objects_imported", () => ({ source: "ssh_config" }), raw, async () =>
          unwrapDomain(await ports.api.importExport.sshConfigSync())),
    },
  ];
}
