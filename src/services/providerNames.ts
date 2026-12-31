export const PROVIDERS = ["google", "github"] as const;
export type Provider = (typeof PROVIDERS)[number];
export const PROVIDER_NAMES: Record<Provider, string> = { google: "Google", github: "GitHub" };

/** The providers in a server's `external_sign_in` that this app has a button for. */
export const offeredProviders = (advertised: unknown): Provider[] =>
  Array.isArray(advertised) ? PROVIDERS.filter((p) => advertised.includes(p)) : [];
