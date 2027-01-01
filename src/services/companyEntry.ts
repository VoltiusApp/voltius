import type { OfferedProvider } from "@/services/providerNames";

const KEY = "voltius.company-entry";
// The server lets someone join on a company sign-in for this long.
const VALID_MS = 60 * 60_000;

export interface CompanyEntry {
  teamId: string;
  name: string;
  /** The account it was made for, which opens later than the company's page closes. */
  serverUrl: string;
  email: string;
  at: number;
}

/** Kept across the reload that opens the account: the team is joined from inside it. */
export const expectCompanyEntry = ({ id, name }: OfferedProvider, account: Pick<CompanyEntry, "serverUrl" | "email">): void =>
  localStorage.setItem(KEY, JSON.stringify({ teamId: id.slice("team:".length), name, ...account, at: Date.now() } satisfies CompanyEntry));

export const forgetCompanyEntry = (): void => localStorage.removeItem(KEY);

export function expectedCompanyEntry(): CompanyEntry | null {
  const raw = localStorage.getItem(KEY);
  if (!raw) return null;
  const entry = JSON.parse(raw) as CompanyEntry;
  if (Date.now() - entry.at < VALID_MS) return entry;
  forgetCompanyEntry();
  return null;
}
