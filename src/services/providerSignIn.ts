import i18n from "@/i18n";
import { authRequestOnce } from "@/services/authFetch";
import { BrowserDeniedError, providerRoundTrip } from "@/services/browserRoundTrip";
import { fetchWithTimeout } from "@/services/fetchWithTimeout";
import { offeredProviders, type OfferedProvider, type Provider } from "@/services/providerNames";
import { proofBody, twoFactorCodeError, type TwoFactorProof } from "@/services/twoFactorProof";
import { bytesToHex, bytesToBase64Url } from "@/utils/base64";

/** What the server found for the provider account. The ticket is spent by registering, linking or asking a device. */
export type ProviderResult =
  /** Older servers leave out `uses_recovery_key`. */
  | { outcome: "known"; email: string; account_id: string; ticket: string; uses_recovery_key?: boolean }
  | { outcome: "new"; email: string; ticket: string }
  | { outcome: "email_taken"; email: string; account_id: string; can_release: boolean; ticket: string }
  | { outcome: "recently_deleted" };

export interface LinkedProvider {
  provider: Provider;
  /** What a company calls its own provider. */
  name?: string | null;
  email: string;
}

/** How a server lets people in before anyone is signed in. */
export interface SignInOffer {
  providers: OfferedProvider[];
  /** People can sign in with the provider of their own company. */
  company: boolean;
}

const CODE_KEYS: Record<string, string> = {
  EXTERNAL_SIGN_IN_EXPIRED: "common.error.providerExpired",
  EXTERNAL_ACCOUNT_IN_USE: "common.error.providerInUse",
  EXTERNAL_PROVIDER_ALREADY_LINKED: "common.error.providerAlreadyLinked",
  EXTERNAL_PROVIDER_UNAVAILABLE: "common.error.providerUnavailable",
  EXTERNAL_PROVIDER_UNREACHABLE: "common.error.providerUnreachable",
  DEVICE_APPROVAL_EXPIRED: "common.error.approvalExpired",
  COMPANY_SIGN_IN_UNAVAILABLE: "common.error.providerUnavailable",
  COMPANY_NOT_FOUND: "common.error.companyNotFound",
  COMPANY_JOIN_OFF: "common.error.companyJoinOff",
  COMPANY_ISSUER_INVALID: "common.error.companyIssuerInvalid",
  COMPANY_SECRET_NEEDED: "common.error.companySecretNeeded",
  COMPANY_DOMAIN_INVALID: "common.error.companyDomainInvalid",
  COMPANY_DOMAIN_IN_USE: "common.error.companyDomainInUse",
  COMPANY_DOMAIN_NEEDED: "common.error.companyDomainNeeded",
  COMPANY_TOO_MANY_DOMAINS: "common.error.companyTooManyDomains",
  DNS_UNAVAILABLE: "common.error.companyDnsUnavailable",
};
const DENIED_KEYS: Record<string, string> = {
  cancelled: "common.error.providerCancelled",
  email_unverified: "common.error.providerEmailUnverified",
  email_missing: "common.error.providerEmailMissing",
  email_domain: "common.error.providerEmailDomain",
};

/** The server answered and said no, as opposed to not being reachable. */
export class ServerRefusal extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

export async function providerError(res: Response): Promise<Error> {
  const body: unknown = await res.json().catch(() => null);
  const code = (body as { error?: unknown } | null)?.error;
  const text = refusalText(res.status, code);
  return res.status >= 500 ? new Error(text) : new ServerRefusal(text, res.status, typeof code === "string" ? code : undefined);
}

export const providerRefusal = (code: unknown): string | null =>
  typeof code === "string" && code in CODE_KEYS ? i18n.t(CODE_KEYS[code]) : null;

function refusalText(status: number, code: unknown): string {
  const known = providerRefusal(code);
  if (known) return known;
  const refusal = twoFactorCodeError(code);
  if (refusal) return refusal.message;
  if (status === 429) return i18n.t("common.error.tooManyAttempts");
  if (status === 401) return i18n.t("common.error.incorrectPassword");
  return i18n.t("common.error.serverError", { status });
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

/** What a server offers; nothing when it can't say. */
export async function signInOffer(serverUrl: string): Promise<SignInOffer> {
  try {
    const res = await fetchWithTimeout(`${serverUrl}/v1/meta`);
    if (res.ok) {
      const meta = await res.json();
      return { providers: offeredProviders(meta), company: meta.company_sign_in === true };
    }
  } catch {
    // Unreachable: the form below still works once it answers.
  }
  return { providers: [], company: false };
}

async function sha256Hex(text: string): Promise<string> {
  return bytesToHex(Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))));
}

/** Sends the user to the provider in the system browser and returns what the server found. */
export async function askProvider(serverUrl: string, provider: OfferedProvider): Promise<ProviderResult> {
  // Never leaves the app until the end, so whoever else catches the browser's return can't use its code.
  const appSecret = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const app_secret_hash = await sha256Hex(appSecret);
  try {
    const code = await providerRoundTrip((return_to) =>
      postPublic<{ url: string }>(serverUrl, "start", { provider: provider.id, app_secret_hash, return_to }));
    return await postPublic<ProviderResult>(serverUrl, "finish", { code, app_secret: appSecret });
  } catch (e) {
    if (!(e instanceof BrowserDeniedError)) throw e;
    throw new Error(i18n.t(DENIED_KEYS[e.reason] ?? "common.error.providerFailed", { provider: provider.name }));
  }
}

/** The provider of the company this work address belongs to. */
export async function findCompany(serverUrl: string, email: string): Promise<OfferedProvider> {
  const { provider, name } = await postPublic<{ provider: Provider; name: string }>(serverUrl, "company", { email });
  return { id: provider, name };
}

/** A provider sign-in for an account that is already open; whose it is, the server checks when the ticket is spent. */
export async function askForTicket(serverUrl: string, provider: OfferedProvider): Promise<string> {
  const found = await askProvider(serverUrl, provider);
  if (found.outcome === "recently_deleted") throw new Error(i18n.t("layout.provider.recentlyDeleted"));
  return found.ticket;
}

async function changeLink(path: string, body: Record<string, unknown>, proof?: TwoFactorProof | null): Promise<void> {
  const res = await authRequestOnce(`external/${path}`, { ...body, ...proofBody(proof) });
  if (!res.ok) throw await providerError(res);
}

export const linkProvider = (ticket: string, authKey: string, proof?: TwoFactorProof | null) =>
  changeLink("link", { ticket, auth_key: authKey }, proof);

export const unlinkProvider = (provider: Provider, authKey: string, proof?: TwoFactorProof | null) =>
  changeLink(`${encodeURIComponent(provider)}/unlink`, { auth_key: authKey }, proof);

export async function linkedProviders(): Promise<LinkedProvider[]> {
  const res = await authRequestOnce("external");
  if (!res.ok) throw await providerError(res);
  return res.json();
}
