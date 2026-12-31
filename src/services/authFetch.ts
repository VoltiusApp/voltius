import i18n from "@/i18n";
import { appFetch } from "@/services/http";
import { getJwt, getServerUrl, isJwtExpiredOrExpiring, tryRefreshJwt } from "@/services/authTokens";
import { clientHeaders } from "@/services/clientHeaders";
import { assertNotAborted } from "@/utils/abort";

interface AuthFetchOptions {
  json?: boolean;
  /** Turn a 429 into a translated "retry in N" error. */
  rateLimit?: boolean;
  /** Carries the request and any token refresh it needs. */
  fetchImpl?: typeof appFetch;
}

/** The native request cannot be cancelled mid-flight; an abort only stops the next step from starting. */
export async function fetchAuth(
  url: string,
  init: RequestInit = {},
  opts: AuthFetchOptions = {},
): Promise<Response> {
  const send = opts.fetchImpl ?? appFetch;
  // Not currentJwt(): dozens of tests mock authTokens wholesale and drive this path through getJwt.
  let jwt = await getJwt();
  if (!jwt || isJwtExpiredOrExpiring(jwt)) {
    assertNotAborted(init.signal);
    jwt = await tryRefreshJwt(opts.fetchImpl);
    if (!jwt) throw new Error(i18n.t("common.error.sessionExpired"));
  }
  const capability = await clientHeaders();
  const makeHeaders = (token: string) => ({
    ...capability,
    ...(init.headers as Record<string, string>),
    ...(opts.json ? { "Content-Type": "application/json" } : {}),
    Authorization: `Bearer ${token}`,
  });
  const request = (token: string) => {
    assertNotAborted(init.signal);
    return send(url, { ...init, headers: makeHeaders(token) });
  };
  let res = await request(jwt);
  if (res.status === 401) {
    assertNotAborted(init.signal);
    const newJwt = await tryRefreshJwt(opts.fetchImpl);
    if (!newJwt) throw new Error(i18n.t("common.error.sessionExpired"));
    res = await request(newJwt);
  }
  if (opts.rateLimit && res.status === 429) {
    const retryAfter = parseInt(res.headers.get("Retry-After") ?? "60", 10);
    throw new Error(i18n.t("common.error.rateLimited", { seconds: retryAfter }));
  }
  return res;
}

/** Posts to an account route once: there a 401 is a wrong password or code, which a retry would count twice. */
export async function authRequestOnce(path: string, body?: unknown): Promise<Response> {
  const serverUrl = await getServerUrl();
  let jwt = await getJwt();
  if (jwt && isJwtExpiredOrExpiring(jwt)) jwt = await tryRefreshJwt();
  if (!serverUrl || !jwt) throw new Error(i18n.t("common.error.notConnectedToServer"));

  return appFetch(`${serverUrl}/v1/auth/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

export const fetchAuthJson = (url: string, init: RequestInit = {}): Promise<Response> =>
  fetchAuth(url, init, { json: true });

// Not folded into fetchAuthJson: the sync and vault-key routes set their own
// content types, and they are the ones the server rate-limits.
export const fetchAuthRateLimited = (url: string, init: RequestInit = {}, fetchImpl?: typeof appFetch): Promise<Response> =>
  fetchAuth(url, init, { rateLimit: true, fetchImpl });
