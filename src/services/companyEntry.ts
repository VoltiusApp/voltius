import type { OfferedProvider } from "@/services/providerNames";

const KEY = "voltius.company-entry";
// The server lets someone join on a company sign-in for this long.
const VALID_MS = 60 * 60_000;

export interface CompanyEntry {
  teamId: string;
  name: string;
  at: number;
}

export const keepCompanyEntry = (entry: CompanyEntry): void => localStorage.setItem(KEY, JSON.stringify(entry));

/** Kept across the reload that opens the account: the team is joined from inside it. */
export const expectCompanyEntry = ({ id, name }: OfferedProvider): void =>
  keepCompanyEntry({ teamId: id.slice("team:".length), name, at: Date.now() });

export function takeCompanyEntry(): CompanyEntry | null {
  const raw = localStorage.getItem(KEY);
  if (!raw) return null;
  localStorage.removeItem(KEY);
  const entry = JSON.parse(raw) as CompanyEntry;
  return Date.now() - entry.at < VALID_MS ? entry : null;
}
