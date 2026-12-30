import { focusedWorkspaceWindow, runInWindow } from "@/stores/workspaceWindowScope";
import { describeError } from "./backendErrors";
import { surfaceSessions } from "./tabActivation";
import {
  sftpClose, fsExists, sftpExists, fsRename, sftpRename, fsDelete, sftpDelete, sftpCancelTransfer,
} from "@/services/sftp";
import { transferItem } from "@/services/sftpTransferCore";
import { genId } from "@/components/filetransfer/SFTPTypes";
import { flattenSnippetSteps, type LeafStep } from "./snippetFlatten";
import { collectSequenceVars, resolveLeafSteps, leafTemplateText } from "./snippetSequenceCore";
import { buildDynamicContext, sharedInputsFor } from "./snippetRunCore";
import { buildSharedValues, parseVariables, unknownValues, type SharedInputs } from "./snippetParser";
import { unsafeValues } from "./snippetShellSafety";
import { SUDO_PASSWORD_TOKEN, SUDO_PASSWORD_VAR } from "./sudoPassword";
import { resolveSftpIdForTarget, type RunTarget } from "./sftpTarget";
import { snippetInject } from "./snippetInject";
import { useSnippetStore } from "@/stores/snippetStore";
import { useSessionStore } from "@/stores/sessionStore";
import { allConnections } from "@/stores/connectionStore";
import { waitForConnectedSessionIds } from "@/components/shared/sessionPickerTargets";
import i18n from "@/i18n";
import type { Snippet, Connection, TerminalSession } from "@/types";
import type { ParsedVariable, DynamicContext } from "./snippetParser";
import { opensTerminal } from "@/utils/connectionType";
import { assertNotAborted } from "@/utils/abort";
import { notifySnippets } from "./snippetNotify";
import { targetBlock } from "./snippetTargets";

type TransferStep = Extract<LeafStep, { kind: "transfer" }>;

export type TransferOutcome = "done" | "skipped";

export interface TransferChannels {
  remoteSftpId: string | null;
  remoteSftpId2: string | null;
}

export interface TransferOps {
  fsExists: typeof fsExists;
  sftpExists: typeof sftpExists;
  fsRename: typeof fsRename;
  sftpRename: typeof sftpRename;
  fsDelete: typeof fsDelete;
  sftpDelete: typeof sftpDelete;
  transferItem: typeof transferItem;
  sftpCancelTransfer: typeof sftpCancelTransfer;
}

export const defaultTransferOps: TransferOps = {
  fsExists, sftpExists, fsRename, sftpRename, fsDelete, sftpDelete, transferItem, sftpCancelTransfer,
};

/** Which SFTP channels a transfer set needs against the target host.
 *  A second channel is only required for a remote→remote *copy*
 *  (sftpTransfer needs distinct src/dst); a remote→remote move is a rename
 *  on one channel. */
export function transferRemoteNeeds(steps: LeafStep[]): { needsRemote: boolean; needsSecond: boolean } {
  const ts = steps.filter((s): s is TransferStep => s.kind === "transfer");
  const needsRemote = ts.some((s) => s.from === "remote" || s.to === "remote");
  const needsSecond = ts.some((s) => s.from === "remote" && s.to === "remote" && s.mode === "copy");
  return { needsRemote, needsSecond };
}

export async function runTransferStep(
  step: TransferStep,
  channels: TransferChannels,
  ops: TransferOps = defaultTransferOps,
  signal?: AbortSignal,
): Promise<TransferOutcome> {
  const transferId = genId();
  const srcSftpId = step.from === "remote" ? channels.remoteSftpId ?? undefined : undefined;
  const dstSftpId = step.to === "remote"
    ? (step.from === "remote" ? channels.remoteSftpId2 ?? undefined : channels.remoteSftpId ?? undefined)
    : undefined;
  const sameSide = step.from === step.to;

  // Probe the destination on the primary channel: the destination always lives on
  // the target host, and remoteSftpId is always open whenever to === "remote".
  // (dstSftpId is remoteSftpId2 for a R→R copy — which isn't opened for a move —
  // so probing dstSftpId would silently no-op the conflict policy for R→R moves.)
  const dstExists = step.to === "remote"
    ? (channels.remoteSftpId ? await ops.sftpExists(channels.remoteSftpId, step.to_path) : false)
    : await ops.fsExists(step.to_path);
  assertNotAborted(signal);

  if (dstExists) {
    if (step.on_conflict === "skip") return "skipped";
    if (step.on_conflict === "fail") throw new Error(i18n.t("snippets.sequence.error.destExists", { path: step.to_path }));
    // overwrite: a same-side move is a rename, which won't clobber — clear dest first.
    if (step.mode === "move" && sameSide) {
      if (step.to === "remote") { if (srcSftpId) await ops.sftpDelete(srcSftpId, step.to_path); }
      else await ops.fsDelete(step.to_path);
    }
  }

  if (step.mode === "move" && sameSide) {
    if (step.from === "remote") {
      if (!srcSftpId) throw new Error(i18n.t("snippets.sequence.error.noSftp"));
      await ops.sftpRename(srcSftpId, step.from_path, step.to_path);
    } else {
      await ops.fsRename(step.from_path, step.to_path);
    }
    return "done";
  }

  // A local copy writes straight to its destination, so cancelling it would leave half a file.
  const cancel = () => {
    if (step.from === "remote" || step.to === "remote") void ops.sftpCancelTransfer(transferId).catch(() => {});
  };
  signal?.addEventListener("abort", cancel);
  try {
    await ops.transferItem({
      from: step.from, to: step.to, srcSftpId, dstSftpId,
      srcPath: step.from_path, dstPath: step.to_path,
      isDir: step.is_dir, useTar: step.is_dir, transferId,
    });
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
  assertNotAborted(signal);

  if (step.mode === "move") {
    if (step.from === "remote") { if (srcSftpId) await ops.sftpDelete(srcSftpId, step.from_path); }
    else await ops.fsDelete(step.from_path);
  }
  return "done";
}

// ─── Sequence aggregation core ──────────────────────────────────────────────

export interface TargetRunResult { label: string; ok: boolean; error?: string }
export interface SequenceRunResult {
  targets: TargetRunResult[];
  flattenErrors: string[];
  /** Sessions this run connected on the fly for saved-host targets. Only set by
   *  the orchestrator; headless callers read them back to reach those terminals. */
  openedSessionIds?: string[];
  /** Set when the run shows its own results. */
  report?: () => void;
}

/** Runs the script steps on connections of their own instead of terminals. */
export interface HeadlessRun {
  /** False when the snippet is running already. */
  start(hosts: Connection[]): boolean;
  /** Aborted once the user stops the host. */
  signal(host: Connection): AbortSignal | undefined;
  script(host: Connection, content: string): Promise<void>;
  settled(host: Connection, error?: string): void;
  report(): void;
}

export interface TargetExec {
  runScript(content: string): Promise<void>;
  runTransfer(step: TransferStep): Promise<void>;
  close(): Promise<void>;
}

export interface PreparedTarget { label: string; steps: LeafStep[]; exec: TargetExec; signal?: AbortSignal; onSettled?: (error?: string) => void }

async function runOneTarget({ steps, exec, signal }: PreparedTarget): Promise<void> {
  try {
    for (const step of steps) {
      assertNotAborted(signal);
      if (step.kind === "script") await exec.runScript(step.content);
      else await exec.runTransfer(step);
    }
  } finally {
    await exec.close().catch(() => {});
  }
}

export async function executeSequenceForTargets(
  targets: PreparedTarget[],
  flattenErrors: string[] = [],
): Promise<SequenceRunResult> {
  const results = await Promise.all(
    targets.map(async (t): Promise<TargetRunResult> => {
      try {
        await runOneTarget(t);
        t.onSettled?.();
        return { label: t.label, ok: true };
      } catch (e) {
        const error = describeError(e, i18n.t);
        t.onSettled?.(error);
        return { label: t.label, ok: false, error };
      }
    }),
  );
  return { targets: results, flattenErrors };
}

// ─── Orchestrator ───────────────────────────────────────────────────────────

export interface SequencePrompt {
  windowId?: string | null;
  snippet: Snippet;
  userVars: ParsedVariable[];
  partialTemplate: string;
  initialValues: Record<string, string>;
  resume: (values: Record<string, string>) => Promise<SequenceRunResult>;
  /** Shown under the snippet name, e.g. "web-01 — Pre-command". */
  contextLabel?: string;
  /** Called when the modal is closed without submitting. */
  onDismissed?: () => void;
}

function connectionIdOf(target: RunTarget): string | undefined {
  if (target.kind === "connection") return target.connection.id;
  return target.connectionId ?? useSessionStore.getState().sessions.find((s) => s.id === target.sessionId)?.connectionId;
}

function targetLabel(target: RunTarget): string {
  if (target.kind === "connection") return target.connection.name ?? target.connection.host;
  if (target.label) return target.label;
  const s = useSessionStore.getState().sessions.find((x) => x.id === target.sessionId);
  return s?.connectionName ?? target.sessionId;
}

export function needsTerminal(leaf: LeafStep[]): boolean {
  return leaf.some((s) => s.kind === "script");
}

/** A saved-host target either resolved to a live session (connected on the fly)
 *  or failed to connect and is reported as a failed target. */
export type TerminalResolution =
  | { kind: "target"; target: RunTarget }
  | { kind: "failed"; connection: Connection };

export interface TerminalConnectDeps {
  connectMany: (ids: string[]) => Promise<string[]>;
  getSessions: () => TerminalSession[];
  subscribe: (listener: () => void) => () => void;
}

/**
 * When a sequence has script steps, saved-host targets need a live terminal.
 * Connect them on the fly (via `connectMany`), wait for them to reach a terminal
 * session, and rewrite each into a `{ kind: "session" }` target. Hosts that fail
 * to connect (or have no terminal, e.g. FTP or WebDAV) become `{ kind: "failed" }`.
 * Existing session targets pass through untouched.
 *
 * `openedSessionIds` are the freshly-connected sessions, for the caller to
 * surface in the UI. Dependency-injected so it is testable without the stores.
 */
export async function resolveTerminalTargets(
  targets: RunTarget[],
  deps: TerminalConnectDeps,
): Promise<{ resolutions: TerminalResolution[]; openedSessionIds: string[] }> {
  const connectable = targets.filter(
    (t): t is Extract<RunTarget, { kind: "connection" }> =>
      t.kind === "connection" && opensTerminal(t.connection),
  );
  if (connectable.length === 0) {
    return {
      resolutions: targets.map((t) =>
        t.kind === "connection"
          ? { kind: "failed" as const, connection: t.connection }
          : { kind: "target" as const, target: t },
      ),
      openedSessionIds: [],
    };
  }

  let sessionIds: string[] = [];
  try {
    sessionIds = await deps.connectMany(connectable.map((t) => t.connection.id));
  } catch {
    sessionIds = [];
  }

  const connected = new Set(await waitForConnectedSessionIds(sessionIds, deps.getSessions, deps.subscribe));

  // connectMany dedups by id; snippet targets are distinct connections, so
  // sessionIds[i] corresponds to connectable[i].
  const sessionByConn = new Map<string, string>();
  connectable.forEach((t, i) => {
    if (sessionIds[i]) sessionByConn.set(t.connection.id, sessionIds[i]);
  });

  const openedSessionIds: string[] = [];
  const resolutions = targets.map((t): TerminalResolution => {
    if (t.kind !== "connection") return { kind: "target", target: t };
    const sid = sessionByConn.get(t.connection.id);
    if (sid && connected.has(sid)) {
      openedSessionIds.push(sid);
      const sType = deps.getSessions().find((s) => s.id === sid)?.type ?? "ssh";
      return { kind: "target", target: { kind: "session", sessionId: sid, sessionType: sType } };
    }
    return { kind: "failed", connection: t.connection };
  });

  return { resolutions, openedSessionIds };
}

/** Build the dynamic-variable context for a single target, so per-target variables differ
 *  across a fan-out. `inputs` (clipboard, selection) are read once per run. */
export function buildTargetContext(target: RunTarget, inputs: SharedInputs = {}): DynamicContext {
  if (target.kind === "connection") {
    const c = target.connection;
    return {
      connectionHost: c.host, connectionUsername: c.username, connectionName: c.name ?? c.host,
      connectionPort: c.port, connectionOs: c.distro, ...inputs,
    };
  }
  if (target.context) return { ...target.context, ...inputs };
  const sess = useSessionStore.getState().sessions.find((s) => s.id === target.sessionId);
  return buildDynamicContext(sess, allConnections(), inputs);
}

/** Consecutive scripts share one shell, as they do in a terminal. */
function joinScripts(steps: LeafStep[]): LeafStep[] {
  return steps.reduce<LeafStep[]>((joined, step) => {
    const last = joined[joined.length - 1];
    if (step.kind !== "script" || last?.kind !== "script") return [...joined, step];
    return [...joined.slice(0, -1), { ...last, content: `${last.content}\n${step.content}` }];
  }, []);
}

async function prepareTarget(target: RunTarget, steps: LeafStep[], execute: boolean, headless?: HeadlessRun): Promise<PreparedTarget> {
  const { needsRemote, needsSecond } = transferRemoteNeeds(steps);
  let remoteSftpId: string | null = null;
  let remoteSftpId2: string | null = null;
  if (needsRemote) remoteSftpId = await resolveSftpIdForTarget(target);
  if (needsSecond) {
    try {
      remoteSftpId2 = await resolveSftpIdForTarget(target);
    } catch (e) {
      if (remoteSftpId) await sftpClose(remoteSftpId).catch(() => {});
      throw e;
    }
  }

  const sessionId = target.kind === "session" ? target.sessionId : undefined;
  const sessionType = target.kind === "session" ? target.sessionType : "ssh";
  const channels: TransferChannels = { remoteSftpId, remoteSftpId2 };
  const signal = target.kind === "connection" ? headless?.signal(target.connection) : undefined;

  const exec: TargetExec = {
    async runScript(content) {
      if (headless && target.kind === "connection") return headless.script(target.connection, content);
      if (!sessionId) throw new Error(i18n.t("snippets.sequence.error.needsTerminal"));
      await snippetInject(sessionId, sessionType, content, execute);
    },
    async runTransfer(step) {
      await runTransferStep(step, channels, undefined, signal);
    },
    async close() {
      // We always own any channel we opened; tear both down. For a live session
      // this only closes the sftp channel(s), not the terminal session.
      if (remoteSftpId) await sftpClose(remoteSftpId);
      if (remoteSftpId2) await sftpClose(remoteSftpId2);
    },
  };
  return { label: targetLabel(target), steps, exec, signal };
}

function flattenFromStore(snippet: Snippet) {
  const s = useSnippetStore.getState();
  const all = [...s.snippets, ...Object.values(s.teamSnippets).flat()];
  return flattenSnippetSteps(snippet, new Map(all.map((x) => [x.id, x])));
}

const EMPTY_CONTEXT: DynamicContext = {
  connectionHost: "", connectionUsername: "", connectionName: "", clipboard: "",
};

/**
 * Keep only the sequence's own user variables. A caller must not be able to
 * supply `connection.host` or `clipboard`: those are dynamic variables the run
 * resolves per target, and a supplied value would shadow every target's with one
 * uniform string. The UI path cannot do this — its modal only yields userVars.
 */
function pickUserValues(
  userVars: ParsedVariable[],
  supplied: Record<string, string> | undefined,
): Record<string, string> {
  if (!supplied) return {};
  const out: Record<string, string> = {};
  for (const v of userVars) {
    if (supplied[v.name] !== undefined) out[v.name] = supplied[v.name];
  }
  return out;
}

/** The steps a target would actually execute: dynamic vars resolved against that
 *  target, user values applied last. The one place that ordering is decided. */
/** Shared values are taken once per run, so `{{uuid}}` and `{{time}}` agree across targets. */
const sharedOf = (steps: LeafStep[], inputs: SharedInputs) => buildSharedValues(parseVariables(leafTemplateText(steps)), inputs);

function stepsForTarget(
  steps: LeafStep[],
  target: RunTarget,
  userValues: Record<string, string>,
  shared: Record<string, string>,
): { steps: LeafStep[]; unknown: string[] } {
  const dyn = { ...collectSequenceVars(steps, buildTargetContext(target)).dynValues, ...shared };
  const unsafe = steps.flatMap((s) => (s.kind === "script" ? unsafeValues(s.content, dyn) : []));
  return {
    steps: resolveLeafSteps(steps, { ...dyn, ...userValues }),
    unknown: [...new Set([...unknownValues(leafTemplateText(steps), dyn), ...unsafe])],
  };
}

export interface SequencePreview {
  targets: { label: string; steps: LeafStep[] }[];
  errors: string[];
}

/**
 * The steps a run would execute, per target, without executing or connecting
 * anything — the same flatten → per-target dynamic vars → user values path
 * `runSnippetSequence` takes. A user variable nobody supplied is left as its
 * `{{name}}` template. `{{clipboard}}` resolves empty: a preview must not
 * trigger a clipboard-permission prompt.
 */
export function previewSnippetSequence(
  snippet: Snippet,
  targets: RunTarget[],
  variables?: Record<string, string>,
): SequencePreview {
  const flat = flattenFromStore(snippet);
  const vars = collectSequenceVars(flat.steps, EMPTY_CONTEXT);
  const userValues = { ...vars.initialValues, ...pickUserValues(vars.userVars, variables) };
  return {
    targets: targets.map((t) => ({
      label: targetLabel(t),
      steps: stepsForTarget(flat.steps, t, userValues, sharedOf(flat.steps, {})).steps,
    })),
    errors: flat.errors,
  };
}

/** The targets every snippet in the sequence may run on, and the others with the reason. */
function splitAllowed(snippets: Snippet[], targets: RunTarget[]): { accepted: RunTarget[]; refusals: Map<RunTarget, string> } {
  const connections = allConnections();
  const refusals = new Map<RunTarget, string>();
  const accepted = targets.filter((t) => {
    const error = snippets.map((s) => targetBlock(s, connectionIdOf(t), connections)).find(Boolean);
    if (error) refusals.set(t, error);
    return !error;
  });
  return { accepted, refusals };
}

const refusedResults = (refusals: Map<RunTarget, string>): TargetRunResult[] =>
  [...refusals].map(([t, error]) => ({ label: targetLabel(t), ok: false, error }));

export interface SequenceOptions {
  /** False types the scripts without running them, and skips file transfers. */
  execute?: boolean;
  /** Picks the targets again once the variables are filled in: a tab can have become busy meanwhile. */
  retarget?: () => Promise<RunTarget[]>;
  /** Runs without terminals. */
  headless?: HeadlessRun;
}

/**
 * Run a snippet sequence against targets. If the flattened sequence has
 * unfilled user variables, invokes onPrompt (which must eventually call
 * prompt.resume(values)) and returns "prompting". Otherwise runs immediately.
 *
 * `initialValues` pre-fills user variables by name, so a caller that already
 * holds them (a headless one, which has nobody to answer a prompt) runs straight
 * through. Values given here are not prompted for; keys that are not user
 * variables of this sequence are ignored.
 */
export async function runSnippetSequence(
  snippet: Snippet,
  targets: RunTarget[],
  onPrompt: (p: SequencePrompt) => void,
  initialValues?: Record<string, string>,
  { execute = true, retarget, headless }: SequenceOptions = {},
): Promise<SequenceRunResult | "prompting"> {
  const origin = focusedWorkspaceWindow();
  const windowId = origin?.id ?? null;
  const flat = flattenFromStore(snippet);
  let { accepted, refusals } = splitAllowed(flat.snippets, targets);
  const settle = (target: RunTarget, error?: string) => {
    if (target.kind === "connection") headless?.settled(target.connection, error);
  };
  if (refusals.size > 0 && accepted.length === 0) return { targets: refusedResults(refusals), flattenErrors: flat.errors };
  if (parseVariables(leafTemplateText(flat.steps)).some((v) => v.name === SUDO_PASSWORD_VAR)) {
    return { targets: [], flattenErrors: [i18n.t("snippets.sudo.mixed", { name: snippet.name, variable: SUDO_PASSWORD_TOKEN })] };
  }

  if (!execute) {
    if (!needsTerminal(flat.steps)) return { targets: [], flattenErrors: [...flat.errors, i18n.t("snippets.targets.nothingToInsert")] };
    // One paste: separate ones would run into each other on the prompt line.
    flat.steps = joinScripts(flat.steps.filter((s) => s.kind === "script"));
  }

  // User-variable pass is one-shot (which vars prompt, modal preview): dynamic
  // vars never prompt and user vars are target-independent. Context here is only
  // used for the modal's partial-template preview, so the first target is fine.
  const firstTarget = accepted[0];
  const inputs = await sharedInputsFor(leafTemplateText(flat.steps), firstTarget?.kind === "session" ? firstTarget.sessionId : undefined);
  const shared = sharedOf(flat.steps, inputs);

  const previewCtx = firstTarget
    ? buildTargetContext(firstTarget, inputs)
    : { ...EMPTY_CONTEXT, ...inputs };
  const vars = collectSequenceVars(flat.steps, previewCtx);

  const runWith = async (userValues: Record<string, string>): Promise<SequenceRunResult> => {
    // Script steps need a live terminal: connect saved-host targets on the fly.
    // Transfer-only sequences skip this and connect SFTP directly per target.
    let effectiveTargets = accepted;
    let opened: string[] = [];
    const preFailures = refusedResults(refusals);
    if (headless) {
      const started = headless.start(targets.flatMap((t) => (t.kind === "connection" ? [t.connection] : [])));
      if (!started) return { targets: [], flattenErrors: [], report: () => {} };
      refusals.forEach((error, t) => settle(t, error));
    } else if (needsTerminal(flat.steps)) {
      const { resolutions, openedSessionIds } = await resolveTerminalTargets(accepted, {
        connectMany: (ids) => runInWindow(origin, () => useSessionStore.getState().connectMany(ids)),
        getSessions: () => useSessionStore.getState().sessions,
        subscribe: (listener) => useSessionStore.subscribe(listener),
      });
      surfaceSessions(openedSessionIds, origin);
      opened = openedSessionIds;
      effectiveTargets = [];
      for (const r of resolutions) {
        if (r.kind === "target") effectiveTargets.push(r.target);
        else preFailures.push({
          label: r.connection.name ?? r.connection.host,
          ok: false,
          error: i18n.t("snippets.sequence.connectFailed"),
        });
      }
    }

    const prepared = await Promise.all(
      effectiveTargets.map(async (t): Promise<PreparedTarget> => {
        // Resolve dynamic vars PER TARGET so {{connection.*}} differs per host.
        const { steps, unknown } = stepsForTarget(flat.steps, t, userValues, shared);
        const resolved = headless ? joinScripts(steps) : steps;
        const onSettled = (error?: string) => settle(t, error);
        const failed = (e: unknown): PreparedTarget => ({
          label: targetLabel(t),
          steps: resolved,
          onSettled,
          exec: {
            runScript: async () => { throw e; },
            runTransfer: async () => { throw e; },
            close: async () => {},
          },
        });
        if (unknown.length) {
          return failed(new Error(i18n.t("snippets.variable.unknownHere", { variables: unknown.map((v) => `{{${v}}}`).join(", ") })));
        }
        try {
          return { ...await prepareTarget(t, resolved, execute, headless), onSettled };
        } catch (e) {
          return failed(e);
        }
      }),
    );
    const result = await executeSequenceForTargets(prepared, flat.errors);
    return {
      targets: [...result.targets, ...preFailures],
      flattenErrors: result.flattenErrors,
      openedSessionIds: opened,
      report: headless?.report,
    };
  };

  const seeded = { ...vars.initialValues, ...pickUserValues(vars.userVars, initialValues) };
  const stillMissing = vars.missing.filter((v) => seeded[v.name] === undefined);

  if (stillMissing.length > 0) {
    onPrompt({
      windowId,
      snippet,
      userVars: vars.userVars,
      partialTemplate: vars.partialTemplate,
      initialValues: seeded,
      resume: async (values) => {
        if (retarget) ({ accepted, refusals } = splitAllowed(flat.snippets, await retarget()));
        return runWith(values);
      },
    });
    return "prompting";
  }
  return runWith(seeded);
}

// ─── Run-summary reporting ──────────────────────────────────────────────────

export function buildSummaryMessage(result: SequenceRunResult): { message: string; severity: "success" | "warning" | "error" } {
  const failed = result.targets.filter((t) => !t.ok);
  const parts: string[] = [];
  for (const f of failed) parts.push(`${f.label}: ${f.error ?? i18n.t("snippets.sequence.summary.failed")}`);
  for (const e of result.flattenErrors) parts.push(e);
  const okCount = result.targets.length - failed.length;

  if (parts.length === 0) {
    return { message: i18n.t("snippets.sequence.summary.success", { count: okCount }), severity: "success" };
  }
  const severity = okCount > 0 ? "warning" : "error";
  return {
    message: i18n.t("snippets.sequence.summary.partial", { count: okCount, details: parts.join("; ") }),
    severity,
  };
}

export { notifySnippets };

export function reportSequenceResult(result: SequenceRunResult): void {
  result.report?.();
  if (result.report && result.flattenErrors.length === 0) return;
  const { message, severity } = buildSummaryMessage(result);
  notifySnippets(message, severity, severity === "success" ? 4000 : 8000);
}
