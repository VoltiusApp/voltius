import i18n from "@/i18n";
import type { Connection } from "@/types";
import { appToast } from "@/services/appToast";
import { isSupportedConnectionType, newerVersionReason } from "@/utils/connectionType";

type Typed = Pick<Connection, "connection_type">;

export class UnsupportedHostTypeError extends Error {
  constructor() {
    super(i18n.t("common.error.hostNeedsNewerVersion"));
    this.name = "UnsupportedHostTypeError";
  }
}

export function assertSupportedHost(c: Typed): void {
  if (!isSupportedConnectionType(c)) throw new UnsupportedHostTypeError();
}

export function refuseUnsupportedHost(c: Typed | undefined): boolean {
  const reason = c && newerVersionReason(c, i18n.t.bind(i18n));
  if (!reason) return false;
  appToast("info", reason);
  return true;
}
