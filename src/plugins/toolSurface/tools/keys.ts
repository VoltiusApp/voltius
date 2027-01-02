import { z } from "zod";
import type { Tool } from "../types";
import type { ToolSurfacePorts } from "../coreTools";
import { filedIn } from "../placement";
import { makeGate, objectOp, toPatch } from "./helpers";
import { isSafeFilename, isSafeRelativeDir } from "@/services/sshKeyPath";
import { camelKeys, snakeKeys, type NoExtra } from "@/plugins/objectFields";
import { KEY } from "@/plugins/objectTables";
import type { PluginKey } from "@/plugins/api";

export const KEY_PERMISSIONS = ["keys:read", "keys:write", "connections:read", "audit"] as const;

/** The same rule `addKeyToHost` enforces, at the schema so the refusal is early
 *  and names the offending field. The service is the boundary that holds — the
 *  plugin API reaches it without passing through here. */
const relativeDir = z.string().refine(isSafeRelativeDir, "must be a relative path under the remote home");
const safeFilename = z.string().refine(isSafeFilename, "must be a filename with no path separator");

const toView = (k: PluginKey): NoExtra<PluginKey, ReturnType<typeof KEY.view>> => KEY.view({ ...k, folder_id: k.folder_id ?? undefined });

/** The type describes the key material, which never changes. */
const { keyType: _fixed, ...KEY_PATCH } = camelKeys(KEY.patch);

export function buildKeyTools(ports: ToolSurfacePorts): Tool[] {
  const gate = makeGate(ports);
  const op = objectOp(ports, gate);
  return [
    {
      name: "key_list",
      description:
        "List the SSH keys saved in the vault (id, name, type, tags, and the vault and folder each "
        + "is filed in). Private key material is never returned.",
      risk: "auto",
      schema: z.object({}),
      execute: async () => {
        const keys = await ports.api.keys.list();
        return keys.map(toView);
      },
    },
    {
      name: "key_create",
      description:
        "Save an SSH key pair in the vault. `privateKey` is the full PEM/OpenSSH text. Returns the "
        + "new key's id.",
      risk: "prompt",
      schema: z.object({ ...camelKeys(KEY.create), ...filedIn("keychain"), privateKey: z.string(), publicKey: z.string().optional() }),
      execute: async (raw) =>
        op("key_create", "agent.object_created", { objectType: "key" }, raw, async ({ privateKey, publicKey, ...a }) =>
          toView(await ports.api.keys.create(
            { tags: [], ...snakeKeys(a) }, String(privateKey), publicKey as string | undefined,
          ))),
    },
    {
      name: "key_update",
      description:
        "Rename a saved SSH key, retag it, pin it, or set its OpenSSH certificate (null removes it). "
        + "Key material is never changed.",
      risk: "prompt",
      schema: z.object({ ...KEY_PATCH, id: z.string() }),
      execute: async (raw) =>
        op("key_update", "agent.object_updated", { objectType: "key", objectId: String(raw.id) }, raw, (a) =>
          ports.api.keys.update(String(a.id), toPatch(snakeKeys(a)))),
    },
    {
      name: "key_delete",
      description:
        "Delete a saved SSH key by id. Cannot be undone, and any connection using it will stop "
        + "authenticating.",
      risk: "prompt",
      schema: z.object({ id: z.string() }),
      execute: async (raw) =>
        op("key_delete", "agent.object_deleted", { objectType: "key", objectId: String(raw.id) }, raw, (a) =>
          ports.api.keys.delete(String(a.id))),
    },
    {
      name: "key_add_to_host",
      description:
        "Append an SSH key's public half to a host's authorized_keys over SSH, using the "
        + "connection's stored credentials. This writes to the remote machine.",
      risk: "prompt",
      schema: z.object({
        key_id: z.string(),
        connection_id: z.string(),
        location: relativeDir.optional(),
        filename: safeFilename.optional(),
      }),
      execute: async (raw) =>
        op(
          "key_add_to_host",
          "agent.object_updated",
          { objectType: "key", objectId: String(raw.key_id), connectionId: String(raw.connection_id) },
          raw,
          async (a) => {
            await ports.api.keys.addToHost({
              keyId: String(a.key_id),
              connectionId: String(a.connection_id),
              location: a.location ? String(a.location) : ".ssh",
              filename: a.filename ? String(a.filename) : "authorized_keys",
            });
            return null;
          },
        ),
    },
  ];
}
