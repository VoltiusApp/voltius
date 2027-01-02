import { z } from "zod";
import type { Tool } from "../types";
import type { ToolSurfacePorts } from "../coreTools";
import { filedIn } from "../placement";
import { makeGate, objectOp, toPatch } from "./helpers";
import { camelKeys, snakeKeys, type NoExtra } from "@/plugins/objectFields";
import { IDENTITY } from "@/plugins/objectTables";
import type { PluginIdentity } from "@/plugins/api";

export const IDENTITY_PERMISSIONS = ["identities:read", "identities:write", "audit"] as const;

const toView = (i: PluginIdentity): NoExtra<PluginIdentity, ReturnType<typeof IDENTITY.view>> => IDENTITY.view({ ...i, folder_id: i.folder_id ?? undefined });

export function buildIdentityTools(ports: ToolSurfacePorts): Tool[] {
  const gate = makeGate(ports);
  const op = objectOp(ports, gate);
  return [
    {
      name: "identity_list",
      description:
        "List the saved identities (a username plus an optional key) that connections authenticate "
        + "with, and the vault and folder each is filed in.",
      risk: "auto",
      schema: z.object({}),
      execute: async () => {
        const identities = await ports.api.identities.list();
        return identities.map(toView);
      },
    },
    {
      name: "identity_create",
      description:
        "Create an identity: a username, and optionally the id of a key from key_list to "
        + "authenticate with. Returns the new identity's id.",
      risk: "prompt",
      schema: z.object({ ...camelKeys(IDENTITY.create), ...filedIn("keychain") }),
      execute: async (raw) =>
        op("identity_create", "agent.object_created", { objectType: "identity" }, raw, async (a) =>
          toView(await ports.api.identities.create(
            { tags: [], ...snakeKeys(a) } as unknown as Parameters<typeof ports.api.identities.create>[0],
          ))),
    },
    {
      name: "identity_update",
      description:
        "Change fields on a saved identity; only those given are altered. `keyId` null detaches the key.",
      risk: "prompt",
      schema: z.object({ ...camelKeys(IDENTITY.patch), id: z.string() }),
      execute: async (raw) =>
        op("identity_update", "agent.object_updated", { objectType: "identity", objectId: String(raw.id) }, raw, (a) =>
          ports.api.identities.update(String(a.id), toPatch(snakeKeys(a)))),
    },
    {
      name: "identity_delete",
      description:
        "Delete a saved identity by id. Connections referencing it will fall back to their own "
        + "username.",
      risk: "prompt",
      schema: z.object({ id: z.string() }),
      execute: async (raw) =>
        op("identity_delete", "agent.object_deleted", { objectType: "identity", objectId: String(raw.id) }, raw, (a) =>
          ports.api.identities.delete(String(a.id))),
    },
  ];
}
