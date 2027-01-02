import { z } from "zod";
import type {
  FolderFormData, IdentityFormData, PortForwardingRuleFormData, SnippetFormData, SnippetStep, SshKeyFormData,
} from "@/types";
import { hidden, objectFields, objectTable } from "./objectFields";

const text = z.string();
const flag = z.boolean();
const texts = z.array(z.string());
const port = z.number().int().min(1).max(65535);
const MOVED = "given beside these on create; object_move files a saved object";

const step = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("script"), content: z.string() }),
  z.object({
    kind: z.literal("transfer"),
    from: z.enum(["local", "remote"]),
    to: z.enum(["local", "remote"]),
    from_path: z.string(),
    to_path: z.string(),
    is_dir: z.boolean(),
    mode: z.enum(["copy", "move"]),
    on_conflict: z.enum(["overwrite", "skip", "fail"]),
  }),
  z.object({ kind: z.literal("snippet"), snippet_id: z.string() }),
]);

export const SNIPPET = objectTable<SnippetFormData>()({
  fields: objectFields<SnippetFormData>()({
    name: text,
    steps: z.array(step),
    description: text,
    database: hidden("marks a saved database query, which is not listed as a snippet"),
    targets: z.object({
      connection_ids: texts.describe("Hosts, as ids from list_connections."),
      tags: z.array(z.object({ tag: z.string(), vault_id: z.string().optional() }))
        .describe("Every host carrying one of these tags. vault_id defaults to the snippet's own vault."),
      background: z.boolean().optional()
        .describe("Run without opening terminals, with one result per host. Left out, it runs in terminals."),
    }).describe(
      "The saved hosts the snippet runs on in one click; it is refused on any other host. Replaces the "
      + "current ones; with no host and no tag it runs nowhere. Left out, the snippet runs anywhere and asks for the host "
      + "each time; on an update, null goes back to that.",
    ),
    tags: texts,
    folder_id: text,
    favorite: flag,
    only_for_connection_tags: texts,
    only_for_distros: texts,
    vault_id: text,
  }),
  required: ["name", "steps"],
  clearable: ["description", "targets"],
  defaults: {
    name: "", steps: [] as SnippetStep[], tags: [], favorite: false, only_for_connection_tags: [], only_for_distros: [],
  },
});

export const PORT_FORWARD = objectTable<PortForwardingRuleFormData>()({
  fields: objectFields<PortForwardingRuleFormData>()({
    name: text,
    local_port: port,
    remote_port: z.number().int().min(0).max(65535)
      .describe("0 for a local rule whose remote_host is a Unix socket path on the server."),
    remote_host: text,
    tunnel_type: z.enum(["local", "remote", "dynamic"]),
    bind_host: text,
    target_host: text,
    description: text,
    connection_ids: texts,
    folder_id: text,
    vault_id: text,
  }),
  required: ["name", "local_port", "remote_port", "remote_host", "tunnel_type"],
  clearable: ["description"],
  defaults: {
    name: "", local_port: 0, remote_port: 0, remote_host: "localhost", tunnel_type: "local",
    bind_host: "127.0.0.1", target_host: "localhost", connection_ids: [],
  },
});

export const IDENTITY = objectTable<IdentityFormData>()({
  fields: objectFields<IdentityFormData>()({
    name: text,
    username: text,
    key_id: text,
    tags: texts,
    folder_id: hidden(MOVED),
    vault_id: hidden(MOVED),
    pinned: flag,
  }),
  required: ["username"],
  clearable: ["key_id"],
  defaults: { username: "", tags: [] },
});

export const KEY = objectTable<SshKeyFormData>()({
  fields: objectFields<SshKeyFormData>()({
    name: text,
    key_type: text,
    certificate: text,
    tags: texts,
    folder_id: hidden(MOVED),
    vault_id: hidden(MOVED),
    pinned: flag,
  }),
  required: [],
  clearable: ["certificate"],
  defaults: { tags: [] },
});

export const FOLDER = objectTable<FolderFormData>()({
  fields: objectFields<FolderFormData>()({
    name: text,
    parent_folder_id: hidden("object_move files a folder"),
    object_type: hidden("fixed when the folder is created"),
    vault_id: hidden("object_move files a folder"),
    color: text,
    icon: text,
    pinned: flag,
  }),
  required: ["name"],
  clearable: ["color", "icon"],
  defaults: { name: "", object_type: "" },
});
