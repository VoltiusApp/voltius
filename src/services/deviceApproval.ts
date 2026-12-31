import i18n from "@/i18n";
import { invoke } from "@/lib/invoke";
import { fetchAuth, fetchAuthJson } from "@/services/authFetch";
import { authDevice } from "@/services/authTokens";
import { requireServerUrl } from "@/services/teamObjects";
import { postPublic, providerError, ServerRefusal } from "@/services/providerSignIn";

/** A key pair and nonce made for one request: `message` travels, `private` stays here. */
interface Share { private: string; message: string; commitment: string }
interface Exchange { accountId: string; requestId: string; commitment: string; answer: string; opening: string }
interface Numbers { digits: string; confirmation: string }
type Stage = "waiting" | "answered" | "opened" | "approved" | "refused";
interface Progress { state: Stage; answer: string | null; sealed: string | null }

export interface ApprovalRequest {
  id: string;
  state: Stage;
  device_name: string | null;
  device_platform: string | null;
  commitment: string | null;
  answer: string | null;
  opening: string | null;
  expires_at: string;
}

export const APPROVAL_DIGITS = 6;
const POLL_TIMEOUT_MS = 40_000;
const LIFETIME_MS = 5 * 60_000;
const RETRY_MS = 2_000;
const MAX_ANSWERS_PER_HOUR = 5;
const HOUR_MS = 3_600_000;

const newShare = (accountId: string) => invoke<Share>("device_approval_share", { accountId });
const numbersFor = (exchange: Exchange) => invoke<Numbers>("device_approval_numbers", { exchange });
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class ApprovalRefusedError extends Error {
  constructor() {
    super(i18n.t("common.error.approvalRefused"));
    this.name = "ApprovalRefusedError";
  }
}

/** Repeating a step is safe on the server, so a lost connection is retried until the request expires. */
async function untilExpiry<T>(expiresAt: number, cancelled: () => boolean, step: () => Promise<T>): Promise<T> {
  for (;;) {
    if (cancelled()) throw new ApprovalRefusedError();
    if (Date.now() > expiresAt) throw new Error(i18n.t("common.error.approvalExpired"));
    try {
      return await step();
    } catch (e) {
      if (!(e instanceof ConnectionLost)) throw e;
      await pause(RETRY_MS);
    }
  }
}

class ConnectionLost extends Error {}

/** On the new device: asks the account's other devices for its password. */
export function requestApproval(target: { serverUrl: string; accountId: string; ticket: string }, screen: {
  /** The other device answered: show these for the user to type over there. */
  showDigits: (digits: string) => void;
  /** The other device approved: resolves with the number the user reads on it. */
  askConfirmation: () => Promise<string>;
}): { password: Promise<string>; cancel: () => void } {
  let cancelled = false;
  let withdraw = () => {};
  const call = <T,>(path: string, body: unknown, timeoutMs?: number) =>
    postPublic<T>(target.serverUrl, `approvals${path}`, body, timeoutMs);

  const run = async (): Promise<string> => {
    const share = await newShare(target.accountId);
    const { id, secret } = await call<{ id: string; secret: string }>("", {
      ticket: target.ticket, commitment: share.commitment, device: await authDevice(),
    });
    withdraw = () => void call(`/${id}/cancel`, { secret }).catch(() => {});
    if (cancelled) withdraw();
    // Measured here: the two clocks can differ by more than the whole wait.
    const expiresAt = Date.now() + LIFETIME_MS;
    const step = <T,>(path: string, body: object, timeoutMs?: number) =>
      untilExpiry(expiresAt, () => cancelled, () => call<T>(`/${id}/${path}`, { secret, ...body }, timeoutMs).catch(retriable));
    const past = async (seen: Stage): Promise<Progress> => {
      for (;;) {
        const progress = await step<Progress>("wait", { seen }, POLL_TIMEOUT_MS);
        if (progress.state === "refused") throw new ApprovalRefusedError();
        if (progress.state !== seen) return progress;
        await pause(RETRY_MS / 4);
      }
    };

    const { answer } = await past("waiting");
    if (!answer) throw new Error(i18n.t("common.error.approvalFailed"));
    const exchange = { accountId: target.accountId, requestId: id, commitment: share.commitment, answer, opening: share.message };
    const { digits, confirmation } = await numbersFor(exchange);
    await step("reveal", { opening: share.message });
    screen.showDigits(digits);

    const { sealed } = await past("opened");
    if (!sealed) throw new Error(i18n.t("common.error.approvalFailed"));
    // Without this, a server could have answered itself and sent a password of its choice.
    if ((await screen.askConfirmation()) !== confirmation) throw new Error(i18n.t("common.error.approvalWrongNumber"));
    return invoke<string>("device_approval_open", { exchange, private: share.private, sealed });
  };

  return {
    password: run(),
    cancel: () => {
      cancelled = true;
      withdraw();
    },
  };
}

// fetchWithTimeout reports an unreachable server as a plain Error; a refusal always comes from providerError.
function retriable(e: unknown): never {
  throw e instanceof ServerRefusal ? e : new ConnectionLost(e instanceof Error ? e.message : String(e));
}

/** The server relays the name the new device gave, so it can't be trusted to be one. */
export const shownDeviceName = (name: string | null): string =>
  (name ?? "").replace(/[^\p{L}\p{N} ._'()-]/gu, "").trim().slice(0, 32);

const approvalsUrl = async (id = "") => `${await requireServerUrl()}/v1/auth/approvals${id}`;

/** On a signed-in device: the request waiting for this account, if any. */
export async function pendingApproval(): Promise<ApprovalRequest | null> {
  const res = await fetchAuth(await approvalsUrl());
  if (!res.ok) throw await providerError(res);
  return res.json();
}

async function reply(id: string, body: object): Promise<void> {
  const res = await fetchAuthJson(await approvalsUrl(`/${id}`), { method: "POST", body: JSON.stringify(body) });
  if (!res.ok) throw await providerError(res);
}

export const refuseApproval = (id: string) => reply(id, { action: "refuse" });

const answeredAt: number[] = [];

/** One answer per click: each gives a server in the middle one more guess at the digits. */
function spendAnswer(): void {
  const recent = answeredAt.filter((at) => at > Date.now() - HOUR_MS);
  if (recent.length >= MAX_ANSWERS_PER_HOUR) throw new Error(i18n.t("common.error.tooManyAttempts"));
  answeredAt.splice(0, answeredAt.length, ...recent, Date.now());
}

export interface AnsweredApproval {
  /** What the other device revealed, once it did; keeps its own commitment, never a later copy. */
  numbers: (opened: ApprovalRequest) => Promise<Numbers | null>;
  approve: (opened: ApprovalRequest, password: string) => Promise<void>;
}

export async function answerApproval(request: ApprovalRequest, accountId: string): Promise<AnsweredApproval> {
  const { id, commitment } = request;
  if (!commitment) throw new Error(i18n.t("common.error.approvalExpired"));
  spendAnswer();
  const share = await newShare(accountId);
  await reply(id, { action: "answer", answer: share.message });
  const exchangeOf = (opened: ApprovalRequest): Exchange | null =>
    opened.id === id && opened.opening
      ? { accountId, requestId: id, commitment, answer: share.message, opening: opened.opening }
      : null;
  return {
    numbers: async (opened) => {
      const exchange = exchangeOf(opened);
      return exchange && numbersFor(exchange);
    },
    approve: async (opened, password) => {
      const exchange = exchangeOf(opened);
      if (!exchange) throw new Error(i18n.t("common.error.approvalExpired"));
      const sealed = await invoke<string>("device_approval_seal", { exchange, private: share.private, secret: password });
      await reply(id, { action: "approve", sealed });
    },
  };
}
