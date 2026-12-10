import i18n from "@/i18n";
import type { Connection } from "@/types";
import { appToast } from "@/services/appToast";
import { isSupportedConnectionType } from "@/utils/connectionType";

type Typed = Pick<Connection, "connection_type">;

const needsNewerVersion = () => i18n.t("common.error.hostNeedsNewerVersion");

/** Why a host type saved by a newer version can't be opened, edited or copied here. */
export function newerVersionReason(c: Typed): string | undefined {
  return isSupportedConnectionType(c) ? undefined : needsNewerVersion();
}

export class UnsupportedHostTypeError extends Error {
  constructor() {
    super(needsNewerVersion());
    this.name = "UnsupportedHostTypeError";
  }
}

export function assertSupportedHost(c: Typed): void {
  if (!isSupportedConnectionType(c)) throw new UnsupportedHostTypeError();
}

export function refuseUnsupportedHost(c: Typed | undefined): boolean {
  const reason = c && newerVersionReason(c);
  if (!reason) return false;
  appToast("info", reason);
  return true;
}
