import i18n from "@/i18n";
import { appToast } from "@/services/appToast";
import { toEnrollmentOutcome, type EnrollmentOutcome } from "@/services/enrollment/enrollmentPublic";
import { getServerUrl } from "@/services/authTokens";
import { expectedCompanyEntry, forgetCompanyEntry } from "@/services/companyEntry";
import { assertNotPreviewing } from "@/services/previewGuard";
import { refuseIfPlanRequired } from "@/services/planRequired";
import { askForTicket, providerError, ServerRefusal } from "@/services/providerSignIn";
import { requireServerUrl } from "@/services/teamObjects";
import { serverFetch, type Team } from "@/services/teamService";
import { sameServer } from "@/utils/serverInstance";

export interface CompanyDomain {
  domain: string;
  record_name: string;
  record_value: string;
  verified_at: string | null;
  /** Since when a verified domain's record can't be found any more. */
  missing_since: string | null;
}

export interface CompanySettings {
  auto_join: boolean;
  required: boolean;
  max_age_days: number;
}

export interface CompanySetup {
  redirect_url: string;
  provider: (CompanySettings & { issuer: string; client_id: string; name: string }) | null;
  domains: CompanyDomain[];
  members: number;
  not_signed_in: number;
}

export interface CompanyProviderForm {
  issuer: string;
  client_id: string;
  /** Left out to keep the stored one. */
  client_secret?: string;
  name: string;
}

async function call<T>(teamId: string, path: string, method: string, body?: unknown): Promise<T> {
  const res = await serverFetch(`/v1/teams/${teamId}/sso${path}`, { method, ...(body !== undefined && { body: JSON.stringify(body) }) });
  refuseIfPlanRequired(res);
  if (!res.ok) throw await providerError(res);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

function change<T = void>(teamId: string, path: string, method: string, body?: unknown): Promise<T> {
  assertNotPreviewing();
  return call<T>(teamId, path, method, body);
}

const domainPath = (domain: string) => `/domains/${encodeURIComponent(domain)}`;

export const companySignInApi = {
  get: (teamId: string) => call<CompanySetup>(teamId, "", "GET"),
  set: (teamId: string, form: CompanyProviderForm) => change(teamId, "", "PUT", form),
  change: (teamId: string, settings: Partial<CompanySettings>) => change(teamId, "", "PATCH", settings),
  remove: (teamId: string) => change(teamId, "", "DELETE"),
  addDomain: (teamId: string, domain: string) => change<CompanyDomain>(teamId, "/domains", "POST", { domain }),
  checkDomain: (teamId: string, domain: string) => change<CompanyDomain>(teamId, `${domainPath(domain)}/check`, "POST"),
  removeDomain: (teamId: string, domain: string) => change(teamId, domainPath(domain), "DELETE"),
};

async function enterTeam(teamId: string, ticket?: string): Promise<EnrollmentOutcome | null> {
  const { getMyX25519Keypair } = await import("@/services/multiplayerService");
  const { publicKey } = await getMyX25519Keypair();
  return toEnrollmentOutcome(await call(teamId, "/enter", "POST", { ticket, public_key: publicKey }));
}

/** Opens a team's vaults again once its company has signed this member in. */
export async function reopenWithCompany(team: Pick<Team, "id" | "company_sign_in">): Promise<void> {
  const company = team.company_sign_in;
  if (!company) return;
  await enterTeam(team.id, await askForTicket(await requireServerUrl(), { id: company.provider, name: company.name }));
  const [{ useTeamStore }, { fetchTeamData }] = await Promise.all([import("@/stores/teamStore"), import("@/services/teamVaultSync")]);
  await useTeamStore.getState().loadTeams();
  await fetchTeamData(team.id);
}

const PASSES_WITH_TIME = 429;

let entering: Promise<void> | null = null;

/** Joins the team of the company that signed this account in, before its teams are listed. */
export function enterExpectedCompany(): Promise<void> {
  entering ??= joinExpectedCompany().finally(() => { entering = null; });
  return entering;
}

async function joinExpectedCompany(): Promise<void> {
  const entry = expectedCompanyEntry();
  if (!entry) return;
  const { getCurrentUserEmail } = await import("@/services/account");
  const [email, serverUrl] = await Promise.all([getCurrentUserEmail(), getServerUrl()]);
  if (email?.toLowerCase() !== entry.email.toLowerCase() || !sameServer(serverUrl, entry.serverUrl)) return;
  try {
    const outcome = await enterTeam(entry.teamId);
    if (outcome?.status === "admitted") appToast("success", i18n.t("layout.provider.companyJoined", { company: entry.name }));
    if (outcome?.status === "pending") appToast("info", i18n.t("layout.provider.companyPending", { company: entry.name }));
  } catch (e) {
    const planEnded = (e as { status?: number }).status === 402;
    if (!planEnded && (!(e instanceof ServerRefusal) || e.status === PASSES_WITH_TIME)) return;
    appToast("warning", (e as Error).message);
  }
  forgetCompanyEntry();
}
