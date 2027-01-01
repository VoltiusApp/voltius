import { Channel, invoke } from "@/lib/invoke";
import { prepareSshDial } from "@/services/sftpTarget";
import { resolveGatewayCredentials, type ResolvedCredentials } from "@/services/credentials";
import { withConnectPrompts } from "@/services/authPrompt";
import { readClipboard, writeClipboard } from "@/utils/clipboard";
import { appToast } from "@/services/appToast";
import { base64ToBytes } from "@/utils/base64";
import { useSessionStore } from "@/stores/sessionStore";
import { windowOf } from "@/stores/workspaceWindowScope";
import { desktopProtocol, desktopSettings, type DesktopProtocol } from "@/utils/connectionType";
import { describeError } from "@/services/backendErrors";
import { onTransferProgress, type TransferProgress } from "@/services/sftp";
import { clearStaged, stageContentFiles, type ContentFile } from "@/services/uploads";
import { useTransferQueueStore } from "@/stores/transferQueueStore";
import type { Pointer } from "@/lib/desktop/pointer";
import { autoFetch, localPathsFor, remoteList, type FileItem, type RemoteFile, type RemoteList, type TrayItem, type WrittenPath } from "@/lib/desktop/remoteFiles";
import i18n from "@/i18n";
import { baseName } from "@/lib/paths";
import type { Connection } from "@/types";

export type DesktopSecurity = "none" | "vnc_password" | "vencrypt_x509" | "ard" | "rdp_tls" | "rdp_nla";

const ENCRYPTED = new Set<DesktopSecurity>(["vencrypt_x509", "rdp_tls", "rdp_nla"]);

export interface DesktopOpened {
  width: number;
  height: number;
  name: string;
  security: DesktopSecurity;
  tunnelled: boolean;
}

export const unencrypted = ({ security, tunnelled }: Pick<DesktopOpened, "security" | "tunnelled">) => !tunnelled && !ENCRYPTED.has(security);

export type DesktopInput =
  | { t: "key"; code: string; key: string; down: boolean }
  | { t: "pointer"; x: number; y: number; buttons: number }
  | { t: "wheel"; dx: number; dy: number }
  | { t: "locks"; caps: boolean; num: boolean; scroll: boolean };

export interface DesktopCursor { width: number; height: number; hotX: number; hotY: number; rgba: string }

export type DesktopEvent =
  | ({ kind: "resized" } & DesktopSize)
  | ({ kind: "cursor" } & DesktopCursor)
  | { kind: "cursorDefault" }
  | { kind: "clipboard"; text: string }
  | { kind: "clipboardTooLarge"; bytes: number }
  | { kind: "bell" }
  | { kind: "resizeSupported" }
  | { kind: "resizeRejected" }
  | { kind: "fileCopySupported" }
  | { kind: "remoteFiles"; listId: number; files: RemoteFile[] }
  | { kind: "closed"; reason: string | null; dropped: boolean };

export interface DesktopSize { width: number; height: number }
type Point = { x: number; y: number };
export interface DesktopRect { x: number; y: number; w: number; h: number }
export interface FrameRect extends DesktopRect { data: Uint8Array<ArrayBuffer> }
export interface Frame extends DesktopSize { rects: FrameRect[] }

export type DesktopScale = "fit" | "actual" | "remote";

export interface DesktopState extends DesktopSize {
  info: DesktopOpened | null;
  cursor: Pointer;
  scale: DesktopScale;
  canResize: boolean;
  viewOnly: boolean;
  protocol: DesktopProtocol;
  fileCopy: boolean;
  remoteFiles: RemoteList | null;
  fileItems: Record<number, FileItem>;
}

const REMOTE_MIN: DesktopSize = { width: 320, height: 200 };
const REMOTE_MAX = 8192;

/** `scale` is the display scaling in percent, so the server draws text at the size the viewer expects. */
export interface RemoteSize extends DesktopSize { scale: number }

export function remoteSize(cssWidth: number, cssHeight: number, dpr: number): RemoteSize {
  const clamp = (v: number, min: number) => Math.min(Math.max(Math.floor(v * dpr), min), REMOTE_MAX);
  return { width: clamp(cssWidth, REMOTE_MIN.width) & ~1, height: clamp(cssHeight, REMOTE_MIN.height), scale: Math.round(dpr * 100) };
}

const FRAME_TAG = 0;
const FRAME_HEADER = 7;
const RECT_HEADER = 8;

export function parseFrame(bytes: Uint8Array<ArrayBuffer>): Frame | null {
  if (bytes.length < FRAME_HEADER || bytes[0] !== FRAME_TAG) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint16(1, true);
  const height = view.getUint16(3, true);
  const count = view.getUint16(5, true);
  const rects: FrameRect[] = [];
  let at = FRAME_HEADER;
  for (let i = 0; i < count && at + RECT_HEADER <= bytes.length; i++) {
    const x = view.getUint16(at, true);
    const y = view.getUint16(at + 2, true);
    const w = view.getUint16(at + 4, true);
    const h = view.getUint16(at + 6, true);
    at += RECT_HEADER;
    const len = w * h * 4;
    if (at + len > bytes.length) break;
    if (len > 0) rects.push({ x, y, w, h, data: bytes.subarray(at, at + len) });
    at += len;
  }
  return { width, height, rects };
}

export function frameBytes(message: unknown): Uint8Array<ArrayBuffer> | null {
  if (message instanceof ArrayBuffer) return new Uint8Array(message);
  if (message instanceof Uint8Array) return new Uint8Array(message);
  if (Array.isArray(message)) return Uint8Array.from(message as number[]);
  return null;
}

const imageOf = (data: Uint8Array<ArrayBuffer>, w: number, h: number) =>
  new ImageData(new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), w, h);

function pointerOf({ width, height, hotX, hotY, rgba }: DesktopCursor): Pointer {
  if (!width || !height) return "none";
  const pixels = base64ToBytes(rgba);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx || pixels.length !== width * height * 4) return "default";
  ctx.putImageData(imageOf(pixels, width, height), 0, 0);
  return { canvas, hotX, hotY };
}


const sessions = new Map<string, DesktopSession>();
const carried = new Map<string, Carried>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((fn) => fn());

interface Carried { scale: DesktopScale; scaleChosen: boolean; viewOnly: boolean; warningDismissed: boolean }

export class DesktopSession {
  state: DesktopState;
  warningDismissed = false;
  closedReason: string | null | undefined;
  readonly frames = new Channel<unknown>();
  readonly events = new Channel<DesktopEvent>();
  private readonly surface = document.createElement("canvas");
  private readonly ctx = this.surface.getContext("2d");
  private view: HTMLCanvasElement | null = null;
  private dirty: DesktopRect[] = [];
  private paintGen = 0;
  private paintPending = false;
  private clipboard = "";
  private queue = Promise.resolve();
  private scaleChosen = false;
  private requested: DesktopSize | null = null;
  private visible = true;
  private fetchCalls = 0;
  private autoFetched = 0;

  constructor(readonly id: string, protocol: DesktopProtocol = "rdp") {
    this.state = {
      info: null, width: 0, height: 0, cursor: "default", scale: "fit", canResize: false, viewOnly: false,
      protocol, fileCopy: false, remoteFiles: null, fileItems: {},
    };
    this.frames.onmessage = (message) => this.frame(message);
    this.events.onmessage = (event) => this.event(event);
  }

  attach(canvas: HTMLCanvasElement): () => void {
    this.view = canvas;
    this.repaintAll();
    this.restartPaint();
    return () => {
      if (this.view !== canvas) return;
      this.view = null;
      this.restartPaint();
    };
  }

  input(events: DesktopInput[]) {
    if (this.state.viewOnly) return;
    this.inOrder(() => desktopInput(this.id, events));
  }

  setViewOnly(viewOnly: boolean) {
    this.setState({ viewOnly, scale: this.autoScale(viewOnly, this.state.canResize) });
  }

  private autoScale(viewOnly: boolean, canResize: boolean): DesktopScale {
    const { scale } = this.state;
    if (viewOnly) return scale === "remote" ? "fit" : scale;
    return canResize && !this.scaleChosen ? "remote" : scale;
  }

  setScale(scale: DesktopScale) {
    this.scaleChosen = true;
    this.requested = null;
    this.setState({ scale });
  }

  requestSize(size: RemoteSize) {
    const { canResize, scale, width, height, viewOnly } = this.state;
    const same = (other: DesktopSize | null) => other?.width === size.width && other.height === size.height;
    if (viewOnly || !canResize || scale !== "remote" || same({ width, height }) || same(this.requested)) return;
    this.requested = size;
    this.inOrder(() => desktopResize(this.id, size));
  }

  setVisible(visible: boolean) {
    this.visible = visible;
    this.inOrder(() => desktopVisible(this.id, visible));
  }

  carry(): Carried {
    const { scale, viewOnly } = this.state;
    // "remote" waits for the new server to announce resizing again.
    const remote = scale === "remote";
    return { scale: remote ? "fit" : scale, scaleChosen: this.scaleChosen && !remote, viewOnly, warningDismissed: this.warningDismissed };
  }

  restore({ scale, scaleChosen, viewOnly, warningDismissed }: Carried) {
    this.scaleChosen = scaleChosen;
    this.warningDismissed = warningDismissed;
    this.setState({ scale, viewOnly });
  }

  async syncClipboard() {
    if (this.state.viewOnly) return;
    const text = await readClipboard().catch(() => null);
    if (text == null || text === this.clipboard) return;
    this.clipboard = text;
    this.inOrder(() => desktopClipboard(this.id, text));
  }

  // Separate invokes may be handled out of order; a key up must never overtake its key down.
  private inOrder(run: () => Promise<void>) {
    this.queue = this.queue.then(run).catch(() => {});
  }

  opened(info: DesktopOpened) {
    if (!this.state.width) this.resize(info.width, info.height);
    this.setState({ info });
    // A hidden tab may have asked before the backend session existed.
    if (!this.visible) this.setVisible(false);
  }

  autoFetchOnce() {
    const list = this.state.remoteFiles;
    if (!list || this.state.viewOnly || this.autoFetched === list.listId || !autoFetch(list.files)) return;
    this.autoFetched = list.listId;
    const idle = list.rows.filter((row) => (this.state.fileItems[row.index]?.status ?? "idle") === "idle");
    if (idle.length) void this.fetchFiles(idle.flatMap((row) => row.indices)).catch(() => {});
  }

  async fetchFiles(indices: number[], dest?: string): Promise<WrittenPath[]> {
    const list = this.state.remoteFiles;
    if (!list || indices.length === 0) return [];
    const { listId, files } = list;
    const rows = list.rows.filter((row) => row.indices.some((index) => indices.includes(index)));
    const label = rows.length === 1 ? rows[0].name : i18n.t("desktop.files.transferLabel", { count: rows.length });
    return this.rowTransfer(listId, rows, "fetching", !dest, label, (tid) =>
      invoke<WrittenPath[]>("desktop_files_fetch", { sessionId: this.id, transferId: tid, listId, indices, dest: dest ?? null }),
    (row, paths) => (dest ? { status: "idle" } : { status: "ready", paths: localPathsFor(row, files, paths) }));
  }

  zipFolder(listId: number, index: number): Promise<string> {
    const list = this.state.remoteFiles;
    const rows = list?.listId === listId ? list.rows.filter((row) => row.index === index) : [];
    const label = `${rows[0]?.name ?? index}.zip`;
    return this.rowTransfer(listId, rows, "zipping", false, label, (tid) =>
      invoke<string>("desktop_files_zip", { sessionId: this.id, transferId: tid, listId, index }),
    () => ({ status: "idle" }), true);
  }

  private async rowTransfer<T>(
    listId: number,
    rows: TrayItem[],
    status: "fetching" | "zipping",
    claimAll: boolean,
    label: string,
    work: (tid: string) => Promise<T>,
    settled: (row: TrayItem, result: T) => FileItem,
    once = false,
  ): Promise<T> {
    const call = ++this.fetchCalls;
    const update = (change: (row: TrayItem) => FileItem, claim = false) => {
      if (this.state.remoteFiles?.listId !== listId) return;
      const fileItems = { ...this.state.fileItems };
      for (const row of rows) {
        const current = fileItems[row.index];
        const takes = claim ? claimAll || !current || current.status === "idle" : current?.owner === call;
        if (takes) fileItems[row.index] = { ...change(row), owner: call };
      }
      this.setState({ fileItems });
    };
    update(() => ({ status }), true);
    const failed = (e: unknown) => update(() => (/cancel/i.test(String(e))
      ? { status: "idle" }
      : { status: "error", error: describeError(e, i18n.t) }));
    let result: T | undefined;
    let failure: unknown = new Error("cancelled");
    let ran = false;
    let done = false;
    // Retries rerun this function, so it settles the rows itself.
    await useTransferQueueStore.getState().runTransfer(label, "←", async (tid) => {
      ran = true;
      update(() => ({ status, transferId: tid }));
      let off = () => {};
      try {
        off = await onTransferProgress(tid, ({ transferred, total }) =>
          update(() => ({ status, transferId: tid, transferred, total })));
        const value = await work(tid);
        update((row) => settled(row, value));
        result = value;
        done = true;
      } catch (e) {
        failure = e;
        failed(e);
        throw e;
      } finally {
        off();
      }
    }, undefined, undefined, undefined, once ? { once } : undefined);
    if (!ran) failed(failure);
    if (!done) throw failure;
    return result as T;
  }

  offerFiles(paths: string[], pasteAt?: Point): Promise<void> {
    return this.offer(paths.map(baseName), pasteAt, async () => paths);
  }

  sendContent(files: ContentFile[], pasteAt?: Point): Promise<void> {
    const stage = async (tid: string, progress: (p: TransferProgress) => void) => {
      const paths = await stageContentFiles(files, tid, progress);
      progress({ transferred: 0, total: 0 });
      return paths;
    };
    return this.offer(files.map((file) => file.name), pasteAt, stage, clearStaged);
  }

  private async offer(
    names: string[],
    pasteAt: Point | undefined,
    prepare: (tid: string, progress: (p: TransferProgress) => void) => Promise<string[]>,
    release?: (tid: string) => Promise<void>,
  ): Promise<void> {
    if (names.length === 0) return;
    const label = names.length === 1 ? names[0] : i18n.t("fileTransfer.common.itemsCount", { count: names.length });
    let row = "";
    let unpasted = pasteAt;
    const queue = useTransferQueueStore.getState;
    await queue().runTransfer(
      label,
      "→",
      async (tid, progress) => {
        row = tid;
        const at = unpasted;
        unpasted = undefined;
        try {
          const paths = await prepare(tid, progress);
          if (!at) appToast("info", i18n.t("desktop.files.readyToPaste"), { duration: 8000 });
          const text = await readClipboard().catch(() => null);
          if (text != null) this.clipboard = text;
          await invoke("desktop_files_offer", { sessionId: this.id, transferId: tid, paths, pasteAt: at ? [at.x, at.y] : null });
        } finally {
          await release?.(tid);
        }
      },
      () => {
        const skipped = queue().transfers.find((t) => t.id === row)?.skipped?.length ?? 0;
        if (skipped) appToast("warning", i18n.t("desktop.files.pastedLeftOut", { count: skipped }));
        else appToast("success", i18n.t("desktop.files.pasted", { count: names.length }));
      },
      undefined,
      undefined,
      release ? { detached: true, once: true } : { detached: true },
    );
  }

  async dragOut(index: number, paths: string[]) {
    try {
      await desktopDragOut(paths);
    } catch (e) {
      if (this.state.fileItems[index]?.status !== "ready") return;
      const error = describeError(e, i18n.t);
      this.setState({ fileItems: { ...this.state.fileItems, [index]: { status: "error", error, owner: ++this.fetchCalls } } });
    }
  }

  dispose() {
    this.frames.onmessage = () => {};
    this.events.onmessage = () => {};
    this.paintGen++;
    this.view = null;
  }

  private setState(patch: Partial<DesktopState>) {
    this.state = { ...this.state, ...patch };
    notify();
  }

  private frame(message: unknown) {
    const bytes = frameBytes(message);
    const frame = bytes && parseFrame(bytes);
    if (frame) this.resize(frame.width, frame.height);
    for (const r of frame?.rects ?? []) {
      this.ctx?.putImageData(imageOf(r.data, r.w, r.h), r.x, r.y);
      this.dirty.push({ x: r.x, y: r.y, w: r.w, h: r.h });
    }
    this.requestPaint();
  }

  // Frames and the resized event travel on separate channels: each frame carries the size it was drawn at.
  private resize(w: number, h: number) {
    if (w === this.surface.width && h === this.surface.height) return;
    const keepW = Math.min(w, this.surface.width);
    const keepH = Math.min(h, this.surface.height);
    const kept = keepW > 0 && keepH > 0 ? this.ctx?.getImageData(0, 0, keepW, keepH) : undefined;
    this.surface.width = w;
    this.surface.height = h;
    if (kept) this.ctx?.putImageData(kept, 0, 0);
    this.setState({ width: w, height: h });
    this.repaintAll();
  }

  private repaintAll() {
    const view = this.view;
    if (!view) return;
    const { width, height } = this.surface;
    if (view.width !== width || view.height !== height) {
      view.width = width;
      view.height = height;
    }
    if (width && height) view.getContext("2d")?.drawImage(this.surface, 0, 0);
  }

  private requestPaint() {
    if (this.paintPending) return;
    this.paintPending = true;
    const gen = this.paintGen;
    windowOf(this.view).requestAnimationFrame(() => {
      if (gen !== this.paintGen) return;
      this.paintPending = false;
      const rects = this.dirty;
      this.dirty = [];
      const ctx = this.view?.getContext("2d");
      for (const { x, y, w, h } of rects) ctx?.drawImage(this.surface, x, y, w, h, x, y, w, h);
      desktopFrameDone(this.id).catch(() => {});
    });
  }

  // A frame waiting on a window that went away (closed, hidden) would never be acknowledged.
  private restartPaint() {
    if (!this.paintPending) return;
    this.paintGen++;
    this.paintPending = false;
    this.requestPaint();
  }

  private event(event: DesktopEvent) {
    switch (event.kind) {
      case "resized":
        this.resize(event.width, event.height);
        break;
      case "cursor":
        this.setState({ cursor: pointerOf(event) });
        break;
      case "cursorDefault":
        this.setState({ cursor: "default" });
        break;
      case "clipboard":
        this.clipboard = event.text;
        writeClipboard(event.text).catch(() => {});
        break;
      case "clipboardTooLarge":
        appToast("warning", i18n.t("desktop.clipboardTooLarge", { size: Math.ceil(event.bytes / 2 ** 20) }));
        break;
      case "resizeSupported":
        this.setState({ canResize: true, scale: this.autoScale(this.state.viewOnly, true) });
        break;
      case "resizeRejected":
        this.requested = null;
        this.setState({ scale: "fit" });
        break;
      case "fileCopySupported":
        this.setState({ fileCopy: true });
        break;
      case "remoteFiles":
        this.setState({
          remoteFiles: remoteList(event.listId, event.files),
          ...(this.state.remoteFiles?.listId !== event.listId && { fileItems: {} }),
        });
        break;
      case "closed":
        this.closed(event.reason, event.dropped);
        break;
    }
  }

  private closed(reason: string | null, dropped: boolean) {
    if (sessions.get(this.id) !== this) return;
    const opened = !!this.state.info;
    if (dropped) keepForReconnect(this);
    drop(this.id);
    this.closedReason = reason;
    if (!opened) return;
    if (dropped) void import("@/stores/reconnectBackoff").then(({ sessionClosed }) => sessionClosed("desktop", this.id, false));
    else useSessionStore.getState().markError(this.id, reason ?? i18n.t("desktop.closed"));
  }
}

function keepForReconnect(desk: DesktopSession | undefined) {
  if (desk?.state.info) carried.set(desk.id, desk.carry());
}

function drop(sessionId: string) {
  const desk = sessions.get(sessionId);
  if (!desk) return;
  sessions.delete(sessionId);
  desk.dispose();
  notify();
}

export function subscribeDesktops(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const getDesktop = (sessionId: string): DesktopSession | undefined => sessions.get(sessionId);

export function desktopInput(sessionId: string, events: DesktopInput[]): Promise<void> {
  return invoke("desktop_input", { sessionId, events });
}

export function desktopDragOut(paths: string[]): Promise<void> {
  return invoke("desktop_drag_out", { paths });
}

export function desktopClipboard(sessionId: string, text: string): Promise<void> {
  return invoke("desktop_clipboard", { sessionId, text });
}

export function desktopResize(sessionId: string, { width, height, scale }: RemoteSize): Promise<void> {
  return invoke("desktop_resize", { sessionId, width, height, scale });
}

export function desktopVisible(sessionId: string, visible: boolean): Promise<void> {
  return invoke("desktop_visible", { sessionId, visible });
}

export function desktopFrameDone(sessionId: string): Promise<void> {
  return invoke("desktop_frame_done", { sessionId });
}

export function desktopClose(sessionId: string, reconnecting = false): Promise<void> {
  if (reconnecting) keepForReconnect(sessions.get(sessionId));
  else carried.delete(sessionId);
  drop(sessionId);
  return invoke("desktop_close", { sessionId, reconnecting });
}

/** Ends the session because the user asked to. The tab stays, so they can connect again. */
export function disconnectDesktop(sessionId: string): void {
  void desktopClose(sessionId).catch(() => {});
  useSessionStore.getState().markDisconnected(sessionId);
}

function desktopGateway(conn: Connection, own: ResolvedCredentials | undefined) {
  const endpoint = conn.rdp_gateway?.host.trim();
  if (!endpoint || desktopProtocol(conn) !== "rdp") return undefined;
  return { endpoint, username: own?.username || undefined, password: own?.password || undefined };
}

/** `interactive`: the caller shows `sessionId`'s connection overlay (steps, sign-in questions, certificate prompts). */
export async function openDesktop(
  conn: Connection,
  { sessionId = crypto.randomUUID(), interactive = false }: { sessionId?: string; interactive?: boolean } = {},
): Promise<string> {
  const [[creds, jumpHosts, { proxy, knock }], gatewayCreds] = await Promise.all([
    prepareSshDial(conn, `ssh-step-${sessionId}`),
    resolveGatewayCredentials(conn),
  ]);
  drop(sessionId);
  const desk = new DesktopSession(sessionId, desktopProtocol(conn) ?? "vnc");
  const settings = desktopSettings(conn);
  desk.setViewOnly(!!settings?.view_only);
  const kept = carried.get(sessionId);
  carried.delete(sessionId);
  if (kept) desk.restore(kept);
  sessions.set(sessionId, desk);
  try {
    const info = await withConnectPrompts("ssh-auth-prompt", sessionId, conn, interactive, () => invoke<DesktopOpened>("desktop_open", {
      sessionId,
      options: {
        protocol: conn.connection_type,
        host: conn.host,
        port: conn.port,
        username: creds.username || undefined,
        password: creds.password || undefined,
        domain: settings?.domain || undefined,
        kdc: settings?.kdc || undefined,
        gateway: desktopGateway(conn, gatewayCreds),
      },
      jumpHosts: jumpHosts.length ? jumpHosts : null,
      proxy: proxy ?? null,
      knock: knock ?? null,
      interactive,
      frames: desk.frames,
      events: desk.events,
    }));
    if (desk.closedReason !== undefined) throw new Error(desk.closedReason ?? i18n.t("desktop.closed"));
    desk.opened(info);
  } catch (e) {
    if (sessions.get(sessionId) === desk) drop(sessionId);
    if (kept && !carried.has(sessionId)) carried.set(sessionId, kept);
    throw e;
  }
  return sessionId;
}
