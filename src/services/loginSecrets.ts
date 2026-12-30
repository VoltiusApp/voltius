import type { LoginScript } from "@/types";

/** The secrets of a host's automatic answers, by the id of the answer that sends them. */
export type LoginSecrets = ReadonlyMap<string, string>;

export function decodeLoginSecrets(stored: string | null | undefined): LoginSecrets {
  const out = new Map<string, string>();
  if (!stored) return out;
  let raw: unknown;
  try {
    raw = JSON.parse(stored);
  } catch {
    return out;
  }
  const { v, values } = (raw ?? {}) as { v?: unknown; values?: unknown };
  if (v !== 1 || !values || typeof values !== "object") return out;
  for (const [id, value] of Object.entries(values)) {
    if (typeof value === "string" && value) out.set(id, value);
  }
  return out;
}

/** What to store for these answers; "" when none of them has a secret. Secrets of removed answers are left out. */
export function encodeLoginSecrets(scripts: readonly LoginScript[], secrets: LoginSecrets): string {
  const values = scripts
    .filter((s) => s.source === "secret" && secrets.get(s.id))
    .map((s) => [s.id, secrets.get(s.id)] as const);
  return values.length > 0 ? JSON.stringify({ v: 1, values: Object.fromEntries(values) }) : "";
}
