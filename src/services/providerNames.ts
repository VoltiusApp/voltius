/** The sign-in of one team's own company. */
export type CompanyProvider = `team:${string}`;

const PROVIDER_NAMES = { oidc: "SSO", google: "Google", github: "GitHub" } as const;
const MAX_NAME_LENGTH = 40;
type KnownProvider = keyof typeof PROVIDER_NAMES;
export type Provider = KnownProvider | CompanyProvider;
export interface OfferedProvider {
  id: Provider;
  name: string;
}

export const isCompanyProvider = (id: string): id is CompanyProvider => id.startsWith("team:");

/** The providers in a server's `/v1/meta` that this app has a button for, in the order it shows them. */
export function offeredProviders({ external_sign_in: advertised, oidc_name }: { external_sign_in?: unknown; oidc_name?: unknown }): OfferedProvider[] {
  if (!Array.isArray(advertised)) return [];
  return (Object.keys(PROVIDER_NAMES) as KnownProvider[]).filter((id) => advertised.includes(id)).map((id) => ({
    id,
    name: (id === "oidc" && typeof oidc_name === "string" && [...oidc_name.trim()].slice(0, MAX_NAME_LENGTH).join("")) || PROVIDER_NAMES[id],
  }));
}
