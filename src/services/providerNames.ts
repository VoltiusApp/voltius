const PROVIDER_NAMES = { oidc: "SSO", google: "Google", github: "GitHub" } as const;
export type Provider = keyof typeof PROVIDER_NAMES;
export interface OfferedProvider {
  id: Provider;
  name: string;
}

/** The providers in a server's `/v1/meta` that this app has a button for, in the order it shows them. */
export function offeredProviders({ external_sign_in: advertised, oidc_name }: { external_sign_in?: unknown; oidc_name?: unknown }): OfferedProvider[] {
  if (!Array.isArray(advertised)) return [];
  return (Object.keys(PROVIDER_NAMES) as Provider[]).filter((id) => advertised.includes(id)).map((id) => ({
    id,
    name: (id === "oidc" && typeof oidc_name === "string" && oidc_name.trim()) || PROVIDER_NAMES[id],
  }));
}
