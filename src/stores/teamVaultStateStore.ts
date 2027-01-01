import { create } from "zustand";
import type { DecodeFailure, DecodeFailureCounts } from "@/services/teamObjectRows";

export type TeamVaultStatus =
  | "idle"
  | "loading"
  | "loaded"
  | "offline"
  | "forbidden"
  | "plan_lapsed"
  | "payment_required"
  | "update_required"
  | "awaiting_key"
  | "company_sign_in"
  | "key_mismatch"
  | "undecryptable"
  | "error";

/**
 * Statuses where the vault's pages have nothing truthful to render, so a shell
 * shows the explanatory panel instead. `loading` is excluded on purpose — it
 * resolves on its own and flashing a panel through it reads as an error.
 */
const BLOCKED_STATUSES = new Set<TeamVaultStatus>([
  "offline",
  "forbidden",
  "plan_lapsed",
  "payment_required",
  "update_required",
  "awaiting_key",
  "company_sign_in",
  "key_mismatch",
  "undecryptable",
  "error",
]);

export function undecryptableTotal(counts: DecodeFailureCounts | undefined): number {
  return Object.values(counts ?? {}).reduce((sum, n) => sum + (n ?? 0), 0);
}

function sameCounts(a: DecodeFailureCounts | undefined, b: DecodeFailureCounts): boolean {
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b)]) as Set<DecodeFailure>;
  return [...keys].every((k) => (a?.[k] ?? 0) === (b[k] ?? 0));
}

export function isBlockedTeamVaultStatus(status: TeamVaultStatus | undefined | null): boolean {
  return !!status && BLOCKED_STATUSES.has(status);
}

interface TeamVaultStateStore {
  statusByTeamId: Record<string, TeamVaultStatus>;
  errorByTeamId: Record<string, string | null>;
  /**
   * Teams whose stored credentials could not be pulled into the local keychain.
   * Distinct from a blocked status: the vault itself loaded and its hosts are
   * browsable, but any host needing a stored password, key, or passphrase will
   * fail at connect time. A member deserves to know that before pressing
   * connect rather than after an authentication failure (issue #190).
   */
  credentialsUnavailableByTeamId: Record<string, boolean>;
  /**
   * Rows still holding plaintext metadata written before #229, per team, as
   * last recorded by `runReencryptionPass`. Computed from the whole team's
   * objects regardless of what this member can edit — a team can be
   * partially migrated by a member who lacks some edit rights, and the
   * warning must describe the team as a whole, not this session's
   * permissions.
   */
  unencryptedCountByTeamId: Record<string, number>;
  /** Live rows the last load could not decode, by cause: still on the server, missing from the stores. */
  undecryptableByTeamId: Record<string, DecodeFailureCounts>;
  setStatus: (teamId: string, s: TeamVaultStatus, error?: string) => void;
  setCredentialsUnavailable: (teamId: string, unavailable: boolean) => void;
  setUnencryptedCount: (teamId: string, count: number) => void;
  setUndecryptable: (teamId: string, counts: DecodeFailureCounts) => void;
  clearAll: () => void;
}

export const useTeamVaultStateStore = create<TeamVaultStateStore>((set) => ({
  statusByTeamId: {},
  errorByTeamId: {},
  credentialsUnavailableByTeamId: {},
  unencryptedCountByTeamId: {},
  undecryptableByTeamId: {},

  setStatus: (teamId, s, error) =>
    set((state) => ({
      statusByTeamId: { ...state.statusByTeamId, [teamId]: s },
      errorByTeamId: { ...state.errorByTeamId, [teamId]: error ?? null },
    })),

  setCredentialsUnavailable: (teamId, unavailable) =>
    set((state) =>
      (state.credentialsUnavailableByTeamId[teamId] ?? false) === unavailable
        ? state
        : {
            credentialsUnavailableByTeamId: {
              ...state.credentialsUnavailableByTeamId,
              [teamId]: unavailable,
            },
          },
    ),

  setUnencryptedCount: (teamId, count) =>
    set((state) =>
      (state.unencryptedCountByTeamId[teamId] ?? 0) === count
        ? state
        : {
            unencryptedCountByTeamId: {
              ...state.unencryptedCountByTeamId,
              [teamId]: count,
            },
          },
    ),

  setUndecryptable: (teamId, counts) =>
    set((state) =>
      sameCounts(state.undecryptableByTeamId[teamId], counts)
        ? state
        : { undecryptableByTeamId: { ...state.undecryptableByTeamId, [teamId]: counts } },
    ),

  clearAll: () =>
    set({
      statusByTeamId: {},
      errorByTeamId: {},
      credentialsUnavailableByTeamId: {},
      unencryptedCountByTeamId: {},
      undecryptableByTeamId: {},
    }),
}));
