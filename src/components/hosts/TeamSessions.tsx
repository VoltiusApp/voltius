import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { useTeamSessionStore } from "@/stores/teamSessionStore";
import { useSessionStore } from "@/stores/sessionStore";
import { ownerOfSession } from "@/stores/terminalWindowStore";
import { useWorkspaceWindow } from "@/stores/workspaceWindowScope";
import { revealSession } from "@/services/tabActivation";
import { useTeamSessionStore as useMpStore } from "@/stores/teamSessionStore";
import { getMyUserId } from "@/services/teamService";
import { useUIStore } from "@/stores/uiStore";
import { useAccessibleVaultIds } from "@/hooks/useAccessibleVaultIds";
import { AvatarStack, MiniAvatar } from "@/components/shared/AvatarStack";
import { BaseCard } from "@/components/shared/BaseCard";
import { StatusDot } from "@/components/shared/StatusDot";
import { isJoinInput, resolveJoinInput } from "@/services/resolveJoinInput";
import { joinTeamSessionAndOpenTab } from "@/services/teamSessionJoin";
import { showTerminalNav } from "@/services/terminalNav";
import { sessionDisplayName } from "@/services/teamSharing";
import { avatarLabel, usePeerResolver } from "@/services/peerName";
import { formatRelative } from "@/utils/localeFormat";
import { usePermissions } from "@/hooks/usePermission";
import { usePreviewActive } from "@/hooks/previewScope";
import { useGreyedUnless } from "@/hooks/useGreyedUnless";
import { refuseWhilePreviewing } from "@/services/previewGuard";
import { previewAreaLock } from "@/components/preview/previewAreaLocks";
import { reasonTitle } from "@/components/shared/greyed";

function JoinByCodeButton({ onClick, disabledReason }: { onClick: () => void; disabledReason?: string }) {
  const { t } = useTranslation();
  return (
    <button
      disabled={!!disabledReason}
      {...reasonTitle(disabledReason)}
      className="disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1 px-2 py-0.5 rounded-sm text-xs font-medium transition-colors border border-(--t-border) text-(--t-text-dim) hover:text-(--t-text-primary)"
      onClick={onClick}
    >
      <Icon icon="lucide:link" width={11} />
      {t("hosts.teamSessions.joinByCode")}
    </button>
  );
}

export function TeamSessions() {
  const scope = useWorkspaceWindow();
  const { t } = useTranslation();
  const peer = usePeerResolver();
  const { activeSessions: rawSessions, fetchActiveSessions } = useTeamSessionStore();
  const setActive = useSessionStore((s) => s.setActive);
  const homeView = useUIStore((s) => s.homeView);
  const accessibleVaultIds = useAccessibleVaultIds();
  const can = usePermissions();
  const preview = usePreviewActive();
  const sessionsLock = previewAreaLock({ area: "sessions", previewing: !!preview, can, vaultId: preview?.vaultId ?? null });
  const joinLocked = !!preview && !can("JOIN_TERMINAL_SESSION", preview.vaultId);
  const joinGrey = useGreyedUnless()(!joinLocked);
  const [myUserId, setMyUserId] = useState<string | null>(null);

  useEffect(() => {
    getMyUserId().then(setMyUserId).catch(() => {});
  }, []);

  // Scope sessions to the current vault unless we're on the home dashboard.
  // - homeView: show everything
  // - vault selected: show sessions whose vault_ids overlap accessibleVaultIds
  // - always include sessions I host, or reach through an individual grant (#66) —
  //   a `direct` session has no vault_ids by construction, so it'd otherwise vanish
  const activeSessions = useMemo(() => {
    if (homeView) return rawSessions;
    return rawSessions.filter((s) => {
      if (myUserId && s.host_user_id === myUserId) return true;
      if (s.invited_by) return true;
      const vids = s.vault_ids;
      if (!vids || vids.length === 0) return false;
      return vids.some((v) => accessibleVaultIds.includes(v));
    });
  }, [rawSessions, homeView, accessibleVaultIds, myUserId]);

  const [showJoinModal, setShowJoinModal] = useState(false);
  const [inviteCode, setInviteCode] = useState("");
  const [joinLoading, setJoinLoading] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetchActiveSessions().catch(() => {});
  }, [fetchActiveSessions]);

  useEffect(() => {
    if (showJoinModal) {
      setInviteCode("");
      setJoinError(null);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [showJoinModal]);

  const myMpSessionIds = new Set(
    Object.values(useMpStore.getState().connections).map((c) => c.multiplayerSessionId),
  );

  const doJoinSession = async (sessionId: string, inviteToken?: string) => {
    await joinTeamSessionAndOpenTab({
      sessionId,
      // Session not found (not yet loaded) collapses to the same redacted state as a null name.
      connectionName: sessionDisplayName({
        connection_name: activeSessions.find((a) => a.id === sessionId)?.connection_name ?? null,
      }),
      inviteToken,
    }, scope ?? undefined);
  };

  const handleJoinCard = async (session: (typeof activeSessions)[0]) => {
    if (joinLocked || refuseWhilePreviewing()) return;
    if (myMpSessionIds.has(session.id)) {
      const localId = Object.entries(useMpStore.getState().connections).find(
        ([, v]) => v.multiplayerSessionId === session.id,
      )?.[0];
      if (localId) {
        if (ownerOfSession(localId)?.id !== scope?.id) revealSession(localId);
        else {
          setActive(localId);
          showTerminalNav();
        }
      }
      return;
    }
    try {
      await doJoinSession(session.id);
    } catch (err) {
      console.error("Failed to join session:", err);
    }
  };

  const handleJoinByCode = async () => {
    const code = inviteCode.trim();
    if (!code || refuseWhilePreviewing()) return;

    if (!isJoinInput(code)) {
      setJoinError(t("hosts.teamSessions.invalidCodeFormat"));
      return;
    }

    setJoinLoading(true);
    setJoinError(null);
    try {
      // A short code is exchanged for a session and a secret here; the other two
      // shapes already carry theirs.
      const { sessionId, inviteToken } = await resolveJoinInput(code);
      await doJoinSession(sessionId, inviteToken);
      setShowJoinModal(false);
    } catch (err) {
      setJoinError(err instanceof Error ? err.message : t("hosts.teamSessions.failedToJoinSession"));
    } finally {
      setJoinLoading(false);
    }
  };

  if (sessionsLock) {
    return (
      <div className="mb-6">
        <h2 className="text-xs font-bold uppercase section-label tracking-widest mb-3 text-(--t-text-dim)">
          {t("hosts.teamSessions.title")}
        </h2>
        <p className="flex items-center gap-1.5 text-xs opacity-60 text-(--t-text-dim)">
          <Icon icon="lucide:lock" width={12} />
          {t(sessionsLock)}
        </p>
      </div>
    );
  }

  if (activeSessions.length === 0) {
    // Show minimal "Join by code" entry point even when no public sessions visible
    return (
      <div className="mb-6">
        <div className="flex items-center gap-2 mb-3">
          <h2 className="text-xs font-bold uppercase section-label tracking-widest text-(--t-text-dim)">
            {t("hosts.teamSessions.title")}
          </h2>
          <JoinByCodeButton onClick={() => setShowJoinModal(true)} disabledReason={joinGrey.title} />
        </div>
        <p className="text-xs mb-3 text-(--t-text-dim)">
          {t("hosts.teamSessions.emptyHint")}
        </p>
        {showJoinModal && renderJoinPanel()}
      </div>
    );
  }

  function renderJoinPanel() {
    return (
      <div
        className="mb-3 p-3 rounded-xl"
        style={{ background: "var(--t-bg-card)", border: "1px solid var(--t-border)" }}
      >
        <p className="text-xs font-medium mb-2" style={{ color: "var(--t-text-secondary)" }}>
          {t("hosts.teamSessions.pasteInviteCode")}
        </p>
        <div className="flex gap-2">
          <input
            ref={inputRef}
            value={inviteCode}
            onChange={(e) => { setInviteCode(e.target.value); setJoinError(null); }}
            onKeyDown={(e) => { if (e.key === "Enter") void handleJoinByCode(); if (e.key === "Escape") setShowJoinModal(false); }}
            placeholder={t("hosts.teamSessions.inviteCodePlaceholder")}
            aria-label={t("hosts.teamSessions.pasteInviteCode")}
            className="flex-1 text-xs px-2.5 py-1.5 rounded-lg outline-hidden"
            style={{
              background: "var(--t-bg-elevated)",
              border: "1px solid var(--t-border)",
              color: "var(--t-text-primary)",
              fontFamily: "monospace",
            }}
          />
          <button
            disabled={joinLoading || !inviteCode.trim()}
            onClick={() => void handleJoinByCode()}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-opacity disabled:opacity-50"
            style={{ background: "var(--t-accent)", color: "var(--t-on-accent)" }}
          >
            {joinLoading
              ? <Icon icon="lucide:loader-circle" width={12} className="animate-spin" />
              : <Icon icon="lucide:log-in" width={12} />}
            {t("hosts.teamSessions.join")}
          </button>
          <button
            onClick={() => setShowJoinModal(false)}
            className="px-2 py-1.5 rounded-lg text-xs transition-opacity"
            aria-label={t("common.action.close")}
            style={{ color: "var(--t-text-dim)" }}
          >
            <Icon icon="lucide:x" width={13} />
          </button>
        </div>
        {joinError && (
          <p role="alert" className="mt-1.5 text-xs text-(--t-status-error)">{joinError}</p>
        )}
      </div>
    );
  }

  return (
    <div className="mb-6">
      <div className="flex items-center gap-2 mb-3">
        <h2 className="text-xs font-bold uppercase section-label tracking-widest text-(--t-text-dim)">
          {t("hosts.teamSessions.title")}
        </h2>
        <span
          className="flex items-center gap-1 px-1.5 py-0.5 rounded-sm text-xs font-semibold"
          style={{
            background: "color-mix(in srgb, var(--t-accent) 15%, transparent)",
            color: "var(--t-accent)",
          }}
        >
          <StatusDot tone="accent" size="sm" motion="pulse" />
          {t("hosts.teamSessions.live")}
        </span>
        <div className="ml-auto">
          <JoinByCodeButton onClick={() => setShowJoinModal((v) => !v)} disabledReason={joinGrey.title} />
        </div>
      </div>

      {showJoinModal && renderJoinPanel()}

      <div className="flex gap-3 overflow-x-auto p-8 -m-8" style={{ scrollbarWidth: "none" }}>
        {activeSessions.map((session) => {
          const alreadyIn = myMpSessionIds.has(session.id);

          // Resolve live participant names: prefer WebSocket data for sessions
          // we're in, then fall back to server-provided participants (if any).
          const liveLocalId = Object.entries(useMpStore.getState().connections).find(
            ([, v]) => v.multiplayerSessionId === session.id,
          )?.[0];
          const liveParticipants = liveLocalId
            ? useMpStore.getState().connections[liveLocalId]?.participants
            : undefined;
          // The sharer already has the big avatar on the left, so list only the people who joined.
          const participants = (liveParticipants ?? session.participants)
            ?.filter((p) => p.user_id !== session.host_user_id)
            .map((p) => ({
              name: avatarLabel(peer(p.user_id, { fallbackHandle: p.handle })),
            }));

          const host = peer(session.host_user_id);
          const hostLabel = avatarLabel(host);
          const hostName = host.primary;
          const since = Number.isNaN(Date.parse(session.created_at)) ? null : formatRelative(session.created_at);

          return (
            <BaseCard
              key={session.id}
              glass
              isSelected={alreadyIn}
              onClick={() => void handleJoinCard(session)}
              className="shrink-0"
              style={{ minWidth: 260, maxWidth: 340 }}
            >
              <div className="flex-1 min-w-0 flex items-center gap-3">
                {/* Who is sharing, with the live dot on their avatar */}
                <div className="relative shrink-0">
                  <MiniAvatar name={hostLabel} size={34} />
                  <StatusDot tone="accent" size="md" corner motion="ping" halo="var(--t-bg-card)" />
                </div>

                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold truncate text-(--t-text-bright)">
                    {sessionDisplayName(session)}
                  </p>
                  <p className="text-xs truncate text-(--t-text-dim)">
                    {t("hosts.teamSessions.sharedBy", { name: hostName })}
                    {since && ` · ${since}`}
                  </p>
                </div>

                {/* Renders nothing when nobody has joined yet */}
                <AvatarStack
                  participants={participants}
                  count={session.participant_count}
                  size={20}
                  maxVisible={3}
                  ringColor="var(--t-bg-card)"
                />

                {/* Join / Resume */}
                <button
                  onClick={(e) => { e.stopPropagation(); void handleJoinCard(session); }}
                  {...joinGrey}
                  className={`disabled:opacity-40 disabled:cursor-not-allowed shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    alreadyIn
                      ? "border border-(--t-border) bg-(--t-bg-terminal) text-(--t-accent)"
                      : "bg-(--t-accent) text-(--t-on-accent) hover:brightness-110"
                  }`}
                >
                  <Icon icon={alreadyIn ? "lucide:monitor-play" : "lucide:log-in"} width={12} />
                  {alreadyIn ? t("hosts.teamSessions.resume") : t("hosts.teamSessions.join")}
                </button>
              </div>
            </BaseCard>
          );
        })}
      </div>
    </div>
  );
}
