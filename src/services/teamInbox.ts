import i18n from "@/i18n";
import { APP_SOURCE, useNotificationStore } from "@/stores/notificationStore";
import type { InboxAction, InboxEntry, InboxKind, ToastEntry } from "@/stores/notificationStore";
import { useTeamStore } from "@/stores/teamStore";
import { useTeamSessionStore } from "@/stores/teamSessionStore";
import { sessionWindowScope } from "@/stores/terminalWindowStore";
import { mainSessionStore, useSessionStore } from "@/stores/sessionStore";
import { useUIStore } from "@/stores/uiStore";
import { findLeaf, getPaneSessionIds, useLayoutStore } from "@/stores/layoutStore";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import { guestCanType } from "@/utils/multiplayerControl";
import type { MultiplayerSessionState } from "@/stores/teamSessionStore";
import { useTeamVaultStateStore } from "@/stores/teamVaultStateStore";
import type { TeamVaultStatus } from "@/stores/teamVaultStateStore";
import { acceptInvitation, declineInvitation } from "@/services/invitationActions";
import { joinTeamSessionAndOpenTab } from "@/services/teamSessionJoin";
import { getPlatform, isMobileShell } from "@/utils/platform";
import { declineSessionInvite, getMyUserId } from "@/services/teamService";
import type { MyPendingInvitation } from "@/services/teamService";
import type { ActiveSession } from "@/services/multiplayerService";
import { sessionDisplayName } from "@/services/teamSharing";
import { resolvePeerName } from "@/services/peerName";
import { getServerUrl } from "@/services/authTokens";
import { enrollFailureText, joinRefusal, redeemEnrollment, tokenHost, type MyJoinRequest } from "@/services/enrollment/enrollmentPublic";
import { userFacingReason } from "@/services/errorReason";
import { subscribeAccountMode } from "@/utils/accountMode";
import { machineEnrollmentToken } from "@/services/enrollment/machineToken";
import { accountKey, useEnrollmentStore } from "@/stores/enrollmentStore";
import { usePolicyStore } from "@/stores/policyStore";
import { serverAllowed } from "@/services/policy/serverPolicy";
import { sameServer } from "@/utils/serverInstance";

// Deny has no server-side state to delete: the connection still reports the
// requester, so without this the next reconcile re-derives the entry and
// re-toasts it. An id leaves the set once the source stops carrying that
// request, so a fresh request from the same guest knocks again.
const deniedRequests = new Set<string>();
// Sessions whose "you have control" toast already fired, so it posts once per
// grant instead of on every reconcile.
const controlHeldSessions = new Set<string>();
const joiningTeams = new Set<string>();

export type EnrollAccount = { serverUrl: string | null; accountId: string };
let enrollAccount: EnrollAccount | null = null;

/** Clears the per-reconcile memory that has no source of truth to re-derive from. */
export function resetTeamInboxState(): void {
  deniedRequests.clear();
  controlHeldSessions.clear();
  joiningTeams.clear();
  enrollAccount = null;
}

/**
 * `inboxId` marks the toast as an echo of an inbox entry, which keeps it out of
 * the dismissed-notification history — see `ToastEntry.inboxId`. Omit it only
 * for toasts that have no inbox entry behind them.
 */
function toast(message: string, duration: number, inboxId?: string, severity: ToastEntry["severity"] = "info"): void {
  useNotificationStore.getState().addToast({
    source: APP_SOURCE,
    type: "toast",
    message,
    severity,
    duration,
    inboxId,
  });
}

/**
 * Upserts the given entries and retracts any existing entry of the same kinds that is
 * no longer present. Every reconciler below is one call to this.
 */
function reconcile(
  kinds: InboxKind[],
  entries: Array<
    Omit<InboxEntry, "createdAt" | "source" | "state"> & { state?: InboxEntry["state"]; resolution?: string }
  >,
): void {
  const store = useNotificationStore.getState();
  const wanted = new Set(entries.map((e) => e.id));
  for (const existing of store.inbox) {
    if (kinds.includes(existing.kind) && !wanted.has(existing.id)) {
      store.retractInbox(existing.id);
    }
  }
  for (const entry of entries) {
    store.upsertInbox({ ...entry, source: APP_SOURCE });
  }
}

export function reconcileInvites(invites: MyPendingInvitation[]): void {
  reconcile(
    ["invite"],
    invites.map((inv) => ({
      id: `invite:${inv.id}`,
      kind: "invite" as const,
      message: i18n.t("notifications.inbox.invite.message", {
        inviter: inv.inviter_display_name ?? i18n.t("notifications.inbox.someone"),
        team: inv.team_name,
      }),
      actions: [
        { label: i18n.t("notifications.inbox.invite.accept"), run: () => acceptInvitation(inv.id, inv.team_id) },
        { label: i18n.t("notifications.inbox.invite.decline"), run: () => declineInvitation(inv.id) },
      ],
    })),
  );
}

// The server un-redacts a knock ~100–200ms after it admits the WebSocket, which
// a single immediate refetch loses to — a live run lost it on every attempt, so
// the tab read "Shared terminal" permanently. Poll on a short backoff instead,
// bounded: a session that legitimately stays redacted must keep the placeholder
// rather than spin forever.
const REVEAL_DELAYS_MS = [0, 150, 300, 600, 1200, 2000];

async function revealJoinedSessionName(sessionId: string, localSessionId: string): Promise<void> {
  for (const delay of REVEAL_DELAYS_MS) {
    if (delay > 0) await new Promise<void>((r) => setTimeout(r, delay));
    // A transient fetch failure costs this attempt, not the remaining ones.
    await useTeamSessionStore.getState().fetchActiveSessions().catch(() => {});
    const revealed = useTeamSessionStore
      .getState()
      .activeSessions.find((s) => s.id === sessionId)?.connection_name;
    if (!revealed) continue;
    mainSessionStore.setState((s) => ({
      sessions: s.sessions.map((sess) =>
        sess.id === localSessionId ? { ...sess, connectionName: revealed } : sess,
      ),
    }));
    return;
  }
}

async function joinSharedSession(session: ActiveSession): Promise<void> {
  const localSessionId = await joinTeamSessionAndOpenTab({
    sessionId: session.id,
    connectionName: sessionDisplayName(session),
  });

  // Detached: the join itself is done, and the inbox entry stays in its "acting"
  // state for as long as this promise runs.
  if (session.connection_name === null) void revealJoinedSessionName(session.id, localSessionId);
}

/**
 * Decline retracts locally as well as server-side: the grant row is gone, so the
 * next reconcile would not re-derive the entry anyway — but the user tapped
 * Decline and the entry must go now, not on the next poll.
 */
async function declineKnock(sessionId: string, permanent: boolean): Promise<void> {
  await declineSessionInvite(sessionId, { permanent });
  useNotificationStore.getState().retractInbox(`session:${sessionId}`);
  useTeamSessionStore.getState().fetchActiveSessions().catch(() => {});
}

export function reconcileSessions(
  sessions: ActiveSession[],
  joinedSessionIds: Set<string>,
  myUserId: string | null,
): void {
  const entries = sessions
    // A session I host is not a knock — I am the one who shared it. The rail
    // deliberately keeps my own sessions so I don't lose track of them; the
    // inbox must not tell me a teammate shared my own terminal.
    .filter((s) => s.host_user_id !== myUserId)
    .map((s) => {
      const joined = joinedSessionIds.has(s.id);
      // A session reached through an individual invite (#66) knocks with
      // inviter-specific wording rather than the generic broadcast share. A
      // null connection_name means the server has redacted the session — the
      // inviter is a stranger the recipient hasn't accepted yet — so that
      // case knocks as "sessionKnock" instead, built from the inviter's
      // identity alone and never from sessionDisplayName.
      const invited = !!s.invited_by && s.invited_by !== myUserId;
      const knock = invited && s.connection_name === null;
      // A knock renders the server-resolved handle and nothing else. A
      // participant's handle names that participant, not the inviter, so
      // falling back to one here would let a stranger knock as "Voltius Support"
      // — the exact impersonation the reserved-handle list exists to refuse.
      // Only invited_by_handle is authoritative for who is knocking; absent
      // (an older server, or a race before the inviter resolves) it degrades
      // to "Someone", never to a name the sender chose.
      const inviter = knock
        ? s.invited_by_handle
          ? `@${s.invited_by_handle}`
          : i18n.t("notifications.inbox.someone")
        : invited
          ? peerLabel(s.invited_by as string, s.participants?.find((p) => p.user_id === s.invited_by)?.handle) ??
              i18n.t("notifications.inbox.someone")
          : "";
      const kind: InboxKind = knock ? "sessionKnock" : invited ? "sessionInvite" : "sessionShared";
      const name = sessionDisplayName(s);
      return {
        id: `session:${s.id}`,
        kind,
        message: knock
          ? i18n.t("notifications.inbox.sessionKnock.message", { inviter })
          : invited
            ? i18n.t("notifications.inbox.sessionInvite.message", { inviter, name })
            : i18n.t("notifications.inbox.session.message", { name }),
        // Spelled out rather than left undefined: upsertInbox keeps the
        // previous state when it is omitted, which pinned an entry as
        // "resolved" — hiding its Join button — after a guest left and the
        // session became joinable again.
        state: joined ? ("resolved" as const) : ("pending" as const),
        resolution: joined ? i18n.t("notifications.inbox.session.joined") : undefined,
        actions:
          joined
            ? []
            : knock
              ? [
                  { label: i18n.t("notifications.inbox.sessionKnock.join"), run: () => joinSharedSession(s) },
                  {
                    label: i18n.t("notifications.inbox.sessionKnock.decline"),
                    run: () => declineKnock(s.id, false),
                  },
                  {
                    label: i18n.t("notifications.inbox.sessionKnock.blockPermanently"),
                    run: () => declineKnock(s.id, true),
                  },
                ]
              : [{ label: i18n.t("notifications.inbox.session.join"), run: () => joinSharedSession(s) }],
      };
    });

  // Toast only for invites and knocks not already in the inbox, so repeated
  // reconciles stay silent and a broadcast share never toasts at all.
  const known = new Set(
    useNotificationStore
      .getState()
      .inbox.filter((e) => e.kind === "sessionInvite" || e.kind === "sessionKnock")
      .map((e) => e.id),
  );
  for (const e of entries) {
    if ((e.kind === "sessionInvite" || e.kind === "sessionKnock") && !known.has(e.id)) toast(e.message, 8000, e.id);
  }

  reconcile(["sessionShared", "sessionInvite", "sessionKnock"], entries);
}

function peerLabel(userId: string, fallbackHandle: string | undefined): string | null {
  const peer = resolvePeerName(useTeamStore.getState().membersByTeam, userId, { fallbackHandle });
  return peer.name ?? (peer.handle ? `@${peer.handle}` : null);
}

// The session's MultiplayerBar is on screen and already says what a toast would, under it.
function sessionOnScreen(localSessionId: string): boolean {
  if (isMobileShell()) {
    const nav = useMobileNavStore.getState();
    return nav.tab === "terminal" && nav.stack.length === 0 && useSessionStore.getState().activeSessionId === localSessionId;
  }
  const scope = sessionWindowScope(localSessionId);
  const { activeNav, sftpPanelOpen } = useUIStore.forWindow(scope).getState();
  if (activeNav !== "terminal" || sftpPanelOpen) return false;
  const layout = useLayoutStore.forWindow(scope).getState();
  if (!layout.splitTabActive) {
    const active = scope ? useSessionStore.forWindow(scope).getState().activeSessionId : mainSessionStore.getState().activeSessionId;
    return active === localSessionId;
  }
  const shown = layout.maximizedPaneId
    ? [findLeaf(layout.root, layout.maximizedPaneId)?.sessionId]
    : getPaneSessionIds(layout.root);
  return shown.includes(localSessionId);
}

export function reconcileControlRequests(connections: Record<string, MultiplayerSessionState>): void {
  const onScreenIds = new Set<string>();
  const derived = Object.entries(connections)
    .filter(
      ([, c]) => !c.ended && c.role === "host" && c.controlRequester !== null && c.controlRequester !== c.myUserId,
    )
    .map(([localSessionId, c]) => {
      const requesterId = c.controlRequester as string;
      const id = `control:${localSessionId}:${requesterId}`;
      if (sessionOnScreen(localSessionId)) onScreenIds.add(id);
      const requester =
        peerLabel(requesterId, c.participants.find((p) => p.user_id === requesterId)?.handle) ??
        i18n.t("notifications.inbox.someone");
      return {
        id,
        kind: "controlRequest" as const,
        message: i18n.t("notifications.inbox.control.request", { requester }),
        actions: [
          {
            label: i18n.t("notifications.inbox.control.grant"),
            run: async () => useTeamSessionStore.getState().grantControl(localSessionId, requesterId),
          },
          {
            label: i18n.t("notifications.inbox.control.deny"),
            run: async () => {
              deniedRequests.add(id);
              useNotificationStore.getState().retractInbox(id);
            },
          },
        ],
      };
    });

  const derivedIds = new Set(derived.map((e) => e.id));
  for (const id of deniedRequests) {
    if (!derivedIds.has(id)) deniedRequests.delete(id);
  }
  const entries = derived.filter((e) => !deniedRequests.has(e.id));

  // Toast only for requests not already in the inbox, so repeated reconciles stay silent.
  const known = new Set(
    useNotificationStore.getState().inbox.filter((e) => e.kind === "controlRequest").map((e) => e.id),
  );
  for (const e of entries) {
    if (!known.has(e.id) && !onScreenIds.has(e.id)) toast(e.message, 8000, e.id);
  }

  reconcile(["controlRequest"], entries);

  // Spec C4: the guest gets a brief confirmation the moment control lands on
  // them. Derived from the same connection state, deduped like the request
  // toast so it fires once per grant.
  for (const id of controlHeldSessions) {
    if (!(id in connections)) controlHeldSessions.delete(id);
  }
  for (const [localSessionId, c] of Object.entries(connections)) {
    if (!guestCanType(c)) {
      controlHeldSessions.delete(localSessionId);
    } else if (!controlHeldSessions.has(localSessionId)) {
      controlHeldSessions.add(localSessionId);
      if (!sessionOnScreen(localSessionId)) toast(i18n.t("notifications.inbox.control.granted"), 4000);
    }
  }
}

export function reconcileAwaitingKeys(statusByTeamId: Record<string, TeamVaultStatus>): void {
  const teams = useTeamStore.getState().teams;
  reconcile(
    ["awaitingKey"],
    Object.entries(statusByTeamId)
      .filter(([, status]) => status === "awaiting_key")
      .map(([teamId]) => ({
        id: `awaiting-key:${teamId}`,
        kind: "awaitingKey" as const,
        message: i18n.t("notifications.inbox.awaitingKey.message", {
          team: teams.find((t) => t.id === teamId)?.name ?? teamId,
        }),
        actions: [],
      })),
  );
}

const accountService = () => import("@/services/account");

/** Inbox entries for the machine enrolment token and the active account's own join requests. */
export function reconcileEnrollment(account: EnrollAccount | null = enrollAccount): void {
  enrollAccount = account;
  const entries = account ? enrollmentEntries(account) : [];
  reconcile(["enrollInvite", "enrollPending", "enrollDeclined"], entries.map((e) => ({ ...e, state: "pending" })));
}

const toastJoined = (team: string) => toast(i18n.t("notifications.inbox.enroll.joined", { team }), 8000, undefined, "success");

function enrollmentEntries(account: EnrollAccount): Parameters<typeof reconcile>[1] {
  const store = useEnrollmentStore.getState();
  const teams = useTeamStore.getState().teams;
  const member = new Set(teams.map((t) => t.id));
  // A server account's requests and teams may already cover the token's team, so it waits for both.
  if (account.serverUrl !== null && (store.myRequests === null || !useTeamStore.getState().teamsLoaded)) return [];
  const requests = Array.isArray(store.myRequests) ? store.myRequests : [];
  const key = accountKey(account.serverUrl ?? "", account.accountId);
  const act = (label: string, run: () => unknown): InboxAction => ({
    label,
    run: async () => {
      await run();
      reconcileEnrollment();
    },
  });
  const dismiss = (run: () => void) => act(i18n.t("common.action.dismiss"), run);
  const loadRequests = () => useEnrollmentStore.getState().loadMyRequests();

  for (const r of requests) {
    if (r.status === "pending" && !member.has(r.teamId)) joiningTeams.add(r.teamId);
    else if (r.status === "denied") joiningTeams.delete(r.teamId);
  }
  for (const team of teams.filter((t) => joiningTeams.has(t.id))) {
    joiningTeams.delete(team.id);
    toastJoined(team.name);
  }

  const token = machineEnrollmentToken();
  const resolved = token ? store.resolved[token.id]?.result : undefined;
  const offered = token && serverAllowed(token.serverUrl) && !store.records[`${token.id}|${key}`] ? token : null;
  if (offered && !resolved) void store.resolve(offered).catch(() => {});

  const askAgain = (r: MyJoinRequest) => {
    if (!token || !resolved || resolved.teamId !== r.teamId || !sameServer(token.serverUrl, account.serverUrl)) return [];
    return [act(i18n.t("notifications.inbox.enroll.askAgain"), async () => {
      try {
        const outcome = await redeemEnrollment(token, "active");
        useEnrollmentStore.getState().record(token.id, key, outcome);
        if (outcome.status !== "pending") toastJoined(r.teamName);
      } catch (e) {
        const refusal = joinRefusal(e);
        const t = (k: string, o?: Record<string, unknown>) => i18n.t(k, o);
        const ctx = { team: r.teamName, host: tokenHost(token.serverUrl), domains: resolved.allowedDomains };
        toast(refusal ? enrollFailureText(refusal, t, ctx) : userFacingReason(e), 8000, undefined, "error");
        throw e;
      }
      await loadRequests();
    })];
  };

  const entries: Parameters<typeof reconcile>[1] = [];
  if (offered && resolved && !member.has(resolved.teamId) && !requests.some((r) => r.teamId === resolved.teamId)) {
    entries.push({
      id: `enroll-invite:${offered.id}`,
      kind: "enrollInvite",
      message: i18n.t("notifications.inbox.enroll.invite", { team: resolved.teamName }),
      actions: [
        act(i18n.t("notifications.inbox.enroll.signIn"), () => useUIStore.getState().openEnroll(offered, "machine")),
        dismiss(() => store.record(offered.id, key, "dismissed")),
      ],
    });
  }
  for (const r of requests.filter((r) => !member.has(r.teamId))) {
    if (r.status === "pending") {
      entries.push({
        id: `enroll-pending:${r.teamId}`,
        kind: "enrollPending",
        message: i18n.t(`notifications.inbox.enroll.pending.${r.reason ?? "approval"}`, { team: r.teamName }),
        actions: r.reason !== "email_unverified" ? [] : [
          act(i18n.t("notifications.emailVerification.banner.resend"), async () => {
            await (await accountService()).resendVerificationEmail();
            toast(i18n.t("notifications.emailVerification.toast.sent"), 3500);
          }),
          act(i18n.t("notifications.emailVerification.banner.verified"), async () => {
            await (await accountService()).refreshVerificationState();
            await loadRequests();
          }),
        ],
      });
    } else if (!store.dismissedRequests.includes(r.id)) {
      entries.push({
        id: `enroll-declined:${r.id}`,
        kind: "enrollDeclined",
        message: i18n.t("notifications.inbox.enroll.declined", { team: r.teamName }),
        actions: [...askAgain(r), dismiss(() => store.dismissRequest(r.id))],
      });
    }
  }
  return entries;
}

export function startTeamInbox(): () => void {
  resetTeamInboxState();
  reconcileInvites(useTeamStore.getState().myPendingInvitations);
  const unsubInvites = useTeamStore.subscribe((s, prev) => {
    if (s.myPendingInvitations !== prev.myPendingInvitations) {
      reconcileInvites(s.myPendingInvitations);
    }
    if (s.teams !== prev.teams || s.teamsLoaded !== prev.teamsLoaded) syncEnrollment();
  });

  let stopped = false;
  let myUserId: string | null = null;
  const syncSessions = (st: ReturnType<typeof useTeamSessionStore.getState>) => {
    const joined = new Set(Object.values(st.connections).map((c) => c.multiplayerSessionId));
    reconcileSessions(st.activeSessions, joined, myUserId);
    reconcileControlRequests(st.connections);
  };
  syncSessions(useTeamSessionStore.getState());
  // Both are async, so the first pass above runs with a null user id (cannot
  // filter my own sessions) and an unprimed platform (isMobileShell is false).
  // Re-run once they land, to retract what slipped through and to drop a Join
  // action that mobile cannot honour.
  Promise.all([getMyUserId(), getPlatform()])
    .then(([id]) => {
      if (stopped) return;
      myUserId = id;
      syncSessions(useTeamSessionStore.getState());
    })
    .catch(() => {});
  const unsubSessions = useTeamSessionStore.subscribe((s, prev) => {
    if (s.activeSessions !== prev.activeSessions || s.connections !== prev.connections) {
      syncSessions(s);
    }
  });

  reconcileAwaitingKeys(useTeamVaultStateStore.getState().statusByTeamId);
  const unsubVaultState = useTeamVaultStateStore.subscribe((s, prev) => {
    if (s.statusByTeamId !== prev.statusByTeamId) {
      reconcileAwaitingKeys(s.statusByTeamId);
    }
  });

  let accountReads = 0;
  function syncEnrollment(): void {
    const read = ++accountReads;
    Promise.all([getServerUrl(), accountService().then((m) => m.getAccountId())])
      .then(([serverUrl, accountId]) => {
        if (!stopped && read === accountReads) reconcileEnrollment(accountId ? { serverUrl, accountId } : null);
      })
      .catch(() => {});
  }
  syncEnrollment();
  const unsubEnrollment = useEnrollmentStore.subscribe(syncEnrollment);
  const unsubAccountMode = subscribeAccountMode(syncEnrollment);
  const unsubPolicy = usePolicyStore.subscribe((s, prev) => {
    if (s.machine !== prev.machine) syncEnrollment();
  });

  return () => {
    stopped = true;
    unsubInvites();
    unsubSessions();
    unsubVaultState();
    unsubEnrollment();
    unsubAccountMode();
    unsubPolicy();
  };
}

/** Upserts an inbox entry directly and echoes it as a toast; it stays until acted on. */
export function notifyOneShot(id: string, kind: InboxKind, message: string, actions: InboxAction[]): void {
  useNotificationStore.getState().upsertInbox({
    id,
    kind,
    source: APP_SOURCE,
    message,
    actions,
  });

  toast(message, 10000, id);
}

export function notifyMembershipEnded(teamName: string): void {
  const id = `membership-ended:${teamName}`;
  notifyOneShot(id, "membershipEnded", i18n.t("notifications.inbox.membershipEnded.message", { team: teamName }), [{
    label: i18n.t("notifications.inbox.membershipEnded.review"),
    run: async () => {
      const { useUIStore } = await import("@/stores/uiStore");
      useUIStore.getState().setActiveNav("keychain");
    },
  }]);
}

/**
 * The offboarding wipe left the departed team's plaintext credentials on this
 * device. It retries by itself at the next login; the action is there so a user
 * who has just been removed does not have to wait for one (#233).
 */
export function notifySecretsNotWiped(teamId: string, teamName: string): void {
  const id = `secrets-not-wiped:${teamId}`;
  notifyOneShot(id, "secretsNotWiped", i18n.t("notifications.inbox.secretsNotWiped.message", { team: teamName }), [{
    label: i18n.t("notifications.inbox.secretsNotWiped.retry"),
    run: async () => {
      const { drainPendingSecretWipes } = await import("@/services/teamVaultSync");
      await drainPendingSecretWipes();
      const { usePendingSecretWipeStore } = await import("@/stores/pendingSecretWipeStore");
      if (!usePendingSecretWipeStore.getState().keysByTeamId[teamId]) {
        useNotificationStore.getState().retractInbox(id);
      }
    },
  }]);
}
