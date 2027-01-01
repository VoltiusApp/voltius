import { openUrl } from "@tauri-apps/plugin-opener";
import i18n from "@/i18n";
import { invoke } from "@/lib/invoke";
import { bytesToBase64Url } from "@/utils/base64";
import { getPlatform, isMobilePlatform } from "@/utils/platform";

/** Where the browser sends the code: a listener on this machine, or the app's own link on a phone. */
export type ReturnTo = { kind: "loopback"; port: number; state: string } | { kind: "app"; state: string };
export type OpenInBrowser = (returnTo: ReturnTo) => Promise<{ url: string }>;

export class BrowserCancelledError extends Error {
  constructor() {
    super("browser step cancelled");
    this.name = "BrowserCancelledError";
  }
}

/** Which browser step is running; also the path or link the code comes back on. */
type BrowserStep = "passkey" | "external";

type Returned = { code: string } | { denied: string };

/** The browser step ended without a code; `reason` is the server's word for it. */
export class BrowserDeniedError extends Error {
  constructor(readonly reason: string) {
    super(`browser step denied: ${reason}`);
    this.name = "BrowserDeniedError";
  }
}

const WAIT_MS = 5 * 60_000;
const CODE_RE = /^[A-Za-z0-9_-]{16,128}$/;
const REASON_RE = /^[a-z_]{1,32}$/;

interface Listener {
  returnTo: ReturnTo;
  returned: Promise<Returned>;
  stop: () => void;
}

let awaitedLink: { step: BrowserStep; state: string; deliver: (returned: Returned) => void } | null = null;
let cancelCurrent: (() => void) | null = null;

function randomState(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return bytesToBase64Url(bytes);
}

async function listenOnLoopback(step: BrowserStep, state: string): Promise<Listener> {
  const port = await invoke<number>("browser_return_start", {
    step,
    state,
    title: i18n.t("layout.twoFactor.passkeyDoneTitle"),
    message: i18n.t("layout.twoFactor.passkeyDoneBody"),
  });
  return {
    returnTo: { kind: "loopback", port, state },
    returned: invoke<Returned>("browser_return_wait"),
    stop: () => void invoke("browser_return_stop").catch(() => {}),
  };
}

function listenForLink(step: BrowserStep, state: string): Listener {
  let fail: (reason: Error) => void = () => {};
  const returned = new Promise<Returned>((resolve, reject) => {
    awaitedLink = { step, state, deliver: resolve };
    fail = reject;
  });
  const timer = setTimeout(() => fail(new Error("timed out")), WAIT_MS);
  return {
    returnTo: { kind: "app", state },
    returned,
    stop: () => {
      clearTimeout(timer);
      awaitedLink = null;
      fail(new Error("stopped"));
    },
  };
}

/**
 * Claims a `voltius://passkey` or `voltius://external` link. It answers a step this app opened, so it
 * never joins the deep-link queue, and one that matches nothing waiting is dropped.
 */
export function acceptBrowserReturn(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "voltius:" || !["passkey", "external"].includes(parsed.hostname)) return false;
  if (awaitedLink?.step !== parsed.hostname || parsed.searchParams.get("s") !== awaitedLink.state) return true;
  const code = parsed.searchParams.get("c") ?? "";
  const denied = parsed.searchParams.get("e") ?? "";
  if (REASON_RE.test(denied)) awaitedLink.deliver({ denied });
  else if (CODE_RE.test(code)) awaitedLink.deliver({ code });
  return true;
}

export function cancelBrowserRoundTrip(): void {
  cancelCurrent?.();
}

/** Runs a step in the system browser and resolves with the code it hands back. */
async function browserRoundTrip(step: BrowserStep, open: OpenInBrowser, incompleteKey: string): Promise<string> {
  cancelCurrent?.();
  const listener = isMobilePlatform(await getPlatform()) ? listenForLink(step, randomState()) : await listenOnLoopback(step, randomState());
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
    listener.stop();
  };
  cancelCurrent = cancel;
  const code = listener.returned.then(
    (returned) => {
      if ("denied" in returned) throw new BrowserDeniedError(returned.denied);
      return returned.code;
    },
    () => {
      throw cancelled ? new BrowserCancelledError() : new Error(i18n.t(incompleteKey));
    },
  );
  code.catch(() => {});
  try {
    const { url } = await open(listener.returnTo);
    await openUrl(url);
    return await code;
  } finally {
    listener.stop();
    if (cancelCurrent === cancel) cancelCurrent = null;
  }
}

export const passkeyRoundTrip = (open: OpenInBrowser): Promise<string> =>
  browserRoundTrip("passkey", open, "common.error.passkeyIncomplete");

export const providerRoundTrip = (open: OpenInBrowser): Promise<string> =>
  browserRoundTrip("external", open, "common.error.providerIncomplete");
