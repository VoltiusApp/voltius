import type { TeamVaultStatus } from "@/stores/teamVaultStateStore";

export type TeamObjectListErrorAction =
  | "fallback"
  | Extract<TeamVaultStatus, "offline" | "forbidden" | "payment_required" | "update_required">;

/** What `getTeamVaultKey` throws; every value is also a vault status. */
export const TEAM_KEY_ERRORS = ["offline", "forbidden", "payment_required", "update_required", "awaiting_key", "key_mismatch", "error"] as const;
export type TeamKeyError = typeof TEAM_KEY_ERRORS[number];

export function isTeamKeyError(err: unknown): err is TeamKeyError {
  return TEAM_KEY_ERRORS.includes(err as TeamKeyError);
}

export function classifyTeamObjectListError(err: unknown): TeamObjectListErrorAction {
  // Prefer machine-readable classification data (set by fetchTeamApi via
  // apiError) over matching translated message text, which is locale-dependent
  // and breaks for any non-English UI language.
  const meta = err as { status?: number; offline?: boolean } | null;
  if (meta?.offline) return "offline";
  if (meta?.status === 403) return "forbidden";
  if (meta?.status === 402) return "payment_required";
  if (meta?.status === 426) return "update_required";

  // Legacy fallback for callers/errors that don't set status/offline.
  const message = err instanceof Error ? err.message : String(err);
  if (message.includes("403") || message.toLowerCase().includes("permission")) return "forbidden";
  if (message.includes("402") || message.toLowerCase().includes("subscription")) return "payment_required";
  if (message.toLowerCase().includes("network") || message.toLowerCase().includes("connected")) return "offline";
  return "fallback";
}

const REVOKED_CODES = new Set(["forbidden", "payment_required", "awaiting_key", "key_mismatch"]);
const REVOKED_STATUSES = new Set([402, 403, 404]);

/** A 403 that ends with the member's next company sign-in. */
export const isCompanySignInNeeded = (err: unknown): boolean => (err as { companySignIn?: boolean } | null)?.companySignIn === true;

export function isAccessRevoked(err: unknown): boolean {
  if (isCompanySignInNeeded(err)) return false;
  if (typeof err === "string") return REVOKED_CODES.has(err);
  const status = (err as { status?: number } | null)?.status;
  return status !== undefined && REVOKED_STATUSES.has(status);
}
