import type { CompanyProvider } from "@/services/providerNames";

/** How this member stands with the company sign-in of a team. */
export interface CompanyStanding {
  provider: CompanyProvider;
  name: string;
  required: boolean;
  max_age_days: number;
  signed_in_at: string | null;
  /** False while the team's vaults wait for this member's company sign-in. */
  open: boolean;
}

export const waitsForCompany = (team: { company_sign_in?: CompanyStanding | null } | undefined): boolean =>
  team?.company_sign_in?.open === false;
