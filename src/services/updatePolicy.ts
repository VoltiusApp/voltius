import { lockedBool, useLockedBool } from "@/stores/policyStore";

export const UPDATES_CHECK_KEY = "updates.check";
export const UPDATES_AUTO_DOWNLOAD_KEY = "updates.autoDownload";

export const updateChecksOff = (): boolean => lockedBool(UPDATES_CHECK_KEY) === false;

export const useUpdateChecksOff = (): boolean => useLockedBool(UPDATES_CHECK_KEY) === false;

export const useAutoDownloadPolicyKey = (): string =>
  useUpdateChecksOff() ? UPDATES_CHECK_KEY : UPDATES_AUTO_DOWNLOAD_KEY;
