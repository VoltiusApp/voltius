import type { TerminalSession } from "@/types";
import type { RecentTarget } from "@/stores/snippetRecentStore";

/** Targets worth remembering for replay. A local command tab (e.g. sftp) is
 * not a shell, so replaying it would otherwise open a real shell and type
 * commands meant for the program into it. */
export function recordableRecentTargets(sessions: readonly TerminalSession[]): RecentTarget[] {
  return sessions
    .filter((s) => !(s.type === "local" && s.localCommand))
    .map((s) => ({
      connectionId: s.connectionId,
      connectionName: s.connectionName,
      sessionType: s.type as RecentTarget["sessionType"],
      localShell: s.localShell,
    }));
}
