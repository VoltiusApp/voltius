import { create } from "zustand";
import { logFailure } from "@/lib/logger";
import { pendingApproval, type ApprovalRequest } from "@/services/deviceApproval";
import { getServerCapability, refreshServerCapabilities } from "@/services/serverCapabilities";
import { getAccountMode } from "@/services/account";

interface DeviceApprovalStore {
  request: ApprovalRequest | null;
  refresh: () => Promise<void>;
}

/** The new device asking for this account's password, as last seen on the server. */
export const useDeviceApprovalStore = create<DeviceApprovalStore>((set) => ({
  request: null,
  refresh: async () => {
    if ((await getAccountMode().catch(() => null)) !== "server") return;
    await refreshServerCapabilities();
    if (!getServerCapability("deviceApprovals")) return;
    await pendingApproval().then((request) => set({ request })).catch(logFailure("pending device approval"));
  },
}));
