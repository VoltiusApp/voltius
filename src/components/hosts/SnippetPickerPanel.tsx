import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { useSnippetStore } from "@/stores/snippetStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useUIStore } from "@/stores/uiStore";
import { useAllConnections } from "@/hooks/useAllConnections";
import { createOrUpdate, useCreateOnce } from "@/hooks/useCreateOnce";
import { injectEach } from "@/services/snippetInject";
import { surfaceSessions } from "@/services/tabActivation";
import { interactionWindow, runInWindow } from "@/stores/workspaceWindowScope";
import { parseVariables, needsUserInput, buildDefaultValues, buildSharedValues, type ParsedVariable } from "@/services/snippetParser";
import { snippetTextFor } from "@/services/snippetRunCore";
import { sudoPasswordUse } from "@/services/sudoPassword";
import { runSudoPasswordSnippet } from "@/services/sudoPasswordRun";
import { snippetScriptText } from "@/services/snippetSteps";
import { runSnippetSequence, reportSequenceResult } from "@/services/snippetSequence";
import type { RunTarget } from "@/services/sftpTarget";
import { SnippetVariableModal } from "@/components/terminal/SnippetVariableModal";
import { PanelShell, PanelHeader, PanelHeaderIconButton } from "@/components/shared/Panel";
import { useFilterShortcut } from "@/components/shared/ToolbarViewControls";
import { SnippetForm } from "@/components/snippets/SnippetForm";
import { SnippetChooserList } from "@/components/snippets/SnippetChooserList";
import type { Snippet, SnippetFormData, TerminalSession } from "@/types";
import { reasonTitle } from "@/components/shared/greyed";
import { targetBlock } from "@/services/snippetTargets";
import { refuseWhilePreviewing, snippetTarget } from "@/services/previewGuard";
import { isRawTerminalProtocol } from "@/utils/connectionType";

interface PendingInject {
  snippet: Snippet;
  userVars: ParsedVariable[];
  initialValues: Record<string, string>;
  execute: boolean;
}

const liveSession = (sessions: TerminalSession[], connectionId: string) =>
  sessions.find((s) => s.connectionId === connectionId && s.status === "connected" && (s.type === "ssh" || s.type === "local"));

interface Props {
  connectionIds: string[];
  onClose: () => void;
}

export function SnippetPickerPanel({ connectionIds, onClose }: Props) {
  const { t } = useTranslation();
  const { loadSnippets, trackUsed, createSnippet, updateSnippet } = useSnippetStore();
  const { sessions, connectMany } = useSessionStore();
  const setActiveNav = useUIStore((s) => s.setActiveNav);
  const connections = useAllConnections();

  useEffect(() => { void loadSnippets(); }, [loadSnippets]);

  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  useFilterShortcut(searchRef);
  const [pendingInject, setPendingInject] = useState<PendingInject | null>(null);
  const [error, setError] = useState<string | null>(null);

  // ── Inline create (reuses full SnippetForm) ───────────────────────────────
  const [isCreating, setIsCreating] = useState(false);
  const saveSnippetOnce = useCreateOnce<Snippet>(isCreating ? "new" : "", () => {});
  const handleFormSubmit = (data: SnippetFormData) =>
    saveSnippetOnce(null, createOrUpdate(data, createSnippet, updateSnippet));
  const handleFormClose = () => setIsCreating(false);

  // ── Inject logic ──────────────────────────────────────────────────────────

  const doInjectText = useCallback(async (snippet: Snippet, values: Record<string, string>, execute: boolean) => {
    setError(null);
    const scope = interactionWindow();
    try {
      const textFor = snippetTextFor(snippetScriptText(snippet), values, connections);
      const toConnect: string[] = [];
      const toInject: TerminalSession[] = [];

      for (const connId of connectionIds) {
        const conn = connections.find((c) => c.id === connId);
        if (!conn || isRawTerminalProtocol(conn)) continue;
        const live = liveSession(sessions, connId);
        if (live) {
          toInject.push(live);
        } else {
          toConnect.push(connId);
        }
      }

      await injectEach(toInject, textFor, execute);

      const newSessionIds = toConnect.length > 0 ? await runInWindow(scope, () => connectMany(toConnect)) : [];
      surfaceSessions([...toInject.map((x) => x.id), ...newSessionIds], scope);
      trackUsed(snippet.id);
      onClose();
    } catch (err) {
      setError(String(err));
    }
  }, [connectionIds, connections, sessions, connectMany, trackUsed, onClose]);

  const handleTrigger = useCallback((snippet: Snippet, execute: boolean) => {
    if (refuseWhilePreviewing(snippetTarget(snippet.id))) return;
    if (sudoPasswordUse(snippet)) {
      const live = connectionIds.flatMap((id) => liveSession(sessions, id) ?? []);
      trackUsed(snippet.id);
      onClose();
      void runSudoPasswordSnippet(snippet, live, execute);
      return;
    }
    if (snippet.steps.some((s) => s.kind !== "script")) {
      const targets: RunTarget[] = connectionIds.flatMap((connId) => {
        const conn = connections.find((c) => c.id === connId);
        if (!conn || isRawTerminalProtocol(conn)) return [];
        const live = liveSession(sessions, connId);
        return [live
          ? { kind: "session" as const, sessionId: live.id, sessionType: live.type }
          : { kind: "connection" as const, connection: conn }];
      });
      if (targets.length === 0) return;
      trackUsed(snippet.id);
      onClose();
      runSnippetSequence(snippet, targets, useSnippetStore.getState().enqueuePendingSequence).then((r) => {
        if (r !== "prompting") reportSequenceResult(r);
      }).catch((e) => console.error(e));
      return;
    }

    const text = snippetScriptText(snippet);
    const vars = parseVariables(text);
    const userVars = vars.filter((v) => !v.dynamic);
    const initialValues = { ...buildDefaultValues(userVars), ...buildSharedValues(vars) };

    if (userVars.some(needsUserInput)) {
      setPendingInject({ snippet, userVars, initialValues, execute });
    } else {
      void doInjectText(snippet, initialValues, execute);
    }
  }, [doInjectText, connectionIds, connections, sessions, trackUsed, onClose]);

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <>
      {isCreating ? (
        <SnippetForm
          onSubmit={handleFormSubmit}
          onClose={handleFormClose}
        />
      ) : (
        <PanelShell>
          <PanelHeader
            icon="lucide:braces"
            title={t("hosts.snippetPicker.title")}
            onClose={onClose}
            actions={
              <PanelHeaderIconButton
                icon="lucide:external-link"
                title={t("hosts.snippetPicker.goToSnippets")}
                onClick={() => { setActiveNav("snippets"); onClose(); }}
              />
            }
          />

          {/* Toolbar: search + New Snippet */}
          <div className="flex items-center gap-2 px-3 py-2 shrink-0 bg-(--t-bg-toolbar)">
            <div className="relative flex-1">
              <Icon
                icon="lucide:search"
                width={13}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-(--t-text-dim)"
              />
              <input
                ref={searchRef}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t("hosts.snippetPicker.filterPlaceholder")}
                className="form-input w-full pl-8 pr-2 h-8 rounded-lg text-xs outline-hidden bg-(--t-bg-input) border border-(--t-border) text-(--t-text-primary)"
              />
            </div>
            <button
              title={t("hosts.snippetPicker.newSnippetTitle")}
              onClick={() => setIsCreating(true)}
              className="flex items-center gap-1 shrink-0 px-2.5 h-8 rounded-lg text-xs font-medium transition-colors whitespace-nowrap"
              style={{ background: "var(--t-bg-input)", color: "var(--t-text-primary)" }}
              onMouseEnter={(e) => (e.currentTarget.style.background = "var(--t-bg-input-hover)")}
              onMouseLeave={(e) => (e.currentTarget.style.background = "var(--t-bg-input)")}
            >
              <Icon icon="lucide:plus" width={13} />
              {t("hosts.snippetPicker.new")}
            </button>
          </div>

          {/* Snippet list */}
          <div className="flex-1 overflow-y-auto py-1 bg-(--t-bg-terminal)">
            <SnippetChooserList
              search={search}
              onPick={() => {}}
              renderActions={(snippet) => (
                <SnippetRowActions
                  snippet={snippet}
                  blocked={connectionIds.map((id) => targetBlock(snippet, id, connections)).find(Boolean)}
                  onTrigger={handleTrigger}
                />
              )}
              emptyAction={
                <button
                  onClick={() => setIsCreating(true)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors text-(--t-accent) border border-(--t-border-hover)"
                  style={{ background: "var(--t-bg-elevated)" }}
                >
                  <Icon icon="lucide:plus" width={12} />
                  {t("hosts.snippetPicker.createSnippet")}
                </button>
              }
            />
          </div>

          {/* Footer */}
          <div className="shrink-0 border-t border-t-(--t-bg-terminal) bg-(--t-bg-status-bar)">
            {error && (
              <div className="px-4 py-2 text-xs" style={{ color: "var(--t-status-error)" }}>
                {error}
              </div>
            )}
            <div className="flex items-center gap-2 px-4 py-2.5">
              <Icon icon="lucide:server" width={12} className="text-(--t-text-dim) shrink-0" />
              <p className="text-xs text-(--t-text-dim)">
                {t("hosts.snippetPicker.hostsSelected", { count: connectionIds.length })}
              </p>
            </div>
          </div>
        </PanelShell>
      )}

      {pendingInject && (
        <SnippetVariableModal
          snippetName={pendingInject.snippet.name}
          partialTemplate={snippetScriptText(pendingInject.snippet)}
          userVars={pendingInject.userVars}
          initialValues={pendingInject.initialValues}
          onInject={(values, execute) => {
            const snap = pendingInject;
            setPendingInject(null);
            void doInjectText(snap.snippet, values, execute);
          }}
          onClose={() => setPendingInject(null)}
        />
      )}
    </>
  );
}

// ─── Snippet row actions ────────────────────────────────────────────────────

function SnippetRowActions({ snippet, blocked, onTrigger }: { snippet: Snippet; blocked?: string | null; onTrigger: (s: Snippet, execute: boolean) => void }) {
  const { t } = useTranslation();
  return (
    <>
      <button
        {...reasonTitle(blocked, t("hosts.snippetPicker.insert"))}
        disabled={!!blocked}
        onClick={() => onTrigger(snippet, false)}
        className="w-6 h-6 flex items-center justify-center rounded-sm transition-colors text-(--t-text-dim) disabled:opacity-30"
        onMouseEnter={(e) => {
          e.currentTarget.style.background = "var(--t-bg-card-hover)";
          e.currentTarget.style.color = "var(--t-text-primary)";
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = "transparent";
          e.currentTarget.style.color = "var(--t-text-dim)";
        }}
      >
        <Icon icon="lucide:arrow-down-to-line" width={12} />
      </button>
      <button
        {...reasonTitle(blocked, t("hosts.snippetPicker.execute"))}
        disabled={!!blocked}
        onClick={() => onTrigger(snippet, true)}
        className="w-6 h-6 flex items-center justify-center rounded-sm transition-colors disabled:opacity-30"
        style={{ color: "var(--t-accent)" }}
        onMouseEnter={(e) => (e.currentTarget.style.background = "var(--t-bg-card-hover)")}
        onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
      >
        <Icon icon="lucide:play" width={12} />
      </button>
    </>
  );
}
