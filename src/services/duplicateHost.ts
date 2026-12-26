import type { Connection } from "@/types";
import { connectionTarget, refuseWhilePreviewing } from "@/services/previewGuard";
import { refuseUnsupportedHost } from "@/services/unsupportedHost";
import { storeObjectPorts } from "@/services/vaultObjectStores";
import { duplicateInPlace } from "@/services/vaultObjectWrites";

export async function duplicateHost(conn: Connection): Promise<void> {
  if (refuseWhilePreviewing(connectionTarget(conn.id)) || refuseUnsupportedHost(conn)) return;
  await duplicateInPlace(storeObjectPorts, "connection", conn);
}
