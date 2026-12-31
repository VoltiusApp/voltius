import i18n from "@/i18n";
import { authRequestOnce } from "@/services/authFetch";
import { BrowserDeniedError, providerRoundTrip } from "@/services/browserRoundTrip";
import { fetchWithTimeout } from "@/services/fetchWithTimeout";
import { offeredProviders, PROVIDER_NAMES, type Provider } from "@/services/providerNames";
import { proofBody, twoFactorCodeError, type TwoFactorProof } from "@/services/twoFactorProof";
import { bytesToHex, bytesToBase64Url } from "@/utils/base64";

/** What the server found for the provider account. The ticket is spent by registering, linking or asking a device. */
export type ProviderResult =
  | { outcome: "known"; email: string; account_id: string; ticket: string }
  | { outcome: "new"; email: string; ticket: string }
  | { outcome: "email_taken"; email: string; account_id: string; can_release: boolean; ticket: string }
  | { outcome: "recently_deleted" };

export interface LinkedProvider {
  provider: Provider;
  email: string;
}

const CODE_KEYS: Record<string, string> = {
  EXTERNAL_SIGN_IN_EXPIRED: "common.error.providerExpired",
  EXTERNAL_ACCOUNT_IN_USE: "common.error.providerInUse",
  EXTERNAL_PROVIDER_ALREADY_LINKED: "common.error.providerAlreadyLinked",
  EXTERNAL_PROVIDER_UNAVAILABLE: "common.error.providerUnavailable",
  DEVICE_APPROVAL_EXPIRED: "common.error.approvalExpired",
};
const DENIED_KEYS: Record<string, string> = {
  cancelled: "common.error.providerCancelled",
  email_unverified: "common.error.providerEmailUnverified",
};

/** The server answered and said no, as opposed to not being reachable. */
export class ServerRefusal extends Error {}

export async function providerError(res: Response): Promise<Error> {
  const text = await refusalText(res);
  return res.status >= 500 ? new Error(text) : new ServerRefusal(text);
}

export const providerRefusal = (code: unknown): string | null =>
  typeof code === "string" && code in CODE_KEYS ? i18n.t(CODE_KEYS[code]) : null;

async function refusalText(res: Response): Promise<string> {
  const body: unknown = await res.json().catch(() => null);
  const code = (body as { error?: unknown } | null)?.error;
  const known = providerRefusal(code);
  if (known) return known;
  const refusal = twoFactorCodeError(code);
  if (refusal) return refusal.message;
  if (res.status === 429) return i18n.t("common.error.tooManyAttempts");
  if (res.status === 401) return i18n.t("common.error.incorrectPassword");
  return i18n.t("common.error.serverError", { status: res.status });
}

/** For the calls made before there is a session. */
export async function postPublic<T>(serverUrl: string, path: string, body: unknown, timeoutMs?: number): Promise<T> {
  const res = await fetchWithTimeout(`${serverUrl}/v1/auth/external/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }, timeoutMs);
  if (!res.ok) throw await providerError(res);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/** Which providers a server offers before anyone is signed in; none when it can't say. */
export async function providersOf(serverUrl: string): Promise<Provider[]> {
  try {
    const res = await fetchWithTimeout(`${serverUrl}/v1/meta`);
    return res.ok ? offeredProviders((await res.json()).external_sign_in) : [];
  } catch {
    return [];
  }
}

async function sha256Hex(text: string): Promise<string> {
  return bytesToHex(Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))));
}

/** Sends the user to the provider in the system browser and returns what the server found. */
export async function askProvider(serverUrl: string, provider: Provider): Promise<ProviderResult> {
  // Never leaves the app until the end, so whoever else catches the browser's return can't use its code.
  const appSecret = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const app_secret_hash = await sha256Hex(appSecret);
  try {
    const code = await providerRoundTrip((return_to) =>
      postPublic<{ url: string }>(serverUrl, "start", { provider, app_secret_hash, return_to }));
    return await postPublic<ProviderResult>(serverUrl, "finish", { code, app_secret: appSecret });
  } catch (e) {
    if (!(e instanceof BrowserDeniedError)) throw e;
    throw new Error(i18n.t(DENIED_KEYS[e.reason] ?? "common.error.providerFailed", { provider: PROVIDER_NAMES[provider] }));
  }
}

/** Connects the provider account to a session that has just been opened and is not this app's own yet. */
export async function linkWithSession(serverUrl: string, jwt: string, ticket: string, authKey: string): Promise<void> {
  const res = await fetchWithTimeout(`${serverUrl}/v1/auth/external/link`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` },
    body: JSON.stringify({ ticket, auth_key: authKey }),
  });
  if (!res.ok) throw await providerError(res);
}

async function changeLink(path: string, body: Record<string, unknown>, proof?: TwoFactorProof | null): Promise<void> {
  const res = await authRequestOnce(`external/${path}`, { ...body, ...proofBody(proof) });
  if (!res.ok) throw await providerError(res);
}

export const linkProvider = (ticket: string, authKey: string, proof?: TwoFactorProof | null) =>
  changeLink("link", { ticket, auth_key: authKey }, proof);

export const unlinkProvider = (provider: Provider, authKey: string, proof?: TwoFactorProof | null) =>
  changeLink(`${provider}/unlink`, { auth_key: authKey }, proof);

export async function linkedProviders(): Promise<LinkedProvider[]> {
  const res = await authRequestOnce("external");
  if (!res.ok) throw await providerError(res);
  return res.json();
}
