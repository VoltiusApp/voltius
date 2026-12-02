// Pure helpers for the users & privileges tool.
import type { GrantInfo, PrincipalChange, PrincipalInfo } from "@/lib/database/types";
import { matchesFilter, type SortValue } from "../tableSort";

/** Shown instead of the real password in SQL previews. */
export const MASKED_PASSWORD = "********";

/** The same change with any password replaced, for previews and logs. */
export function maskChange(change: PrincipalChange): PrincipalChange {
  if (change.kind === "password") return { ...change, password: MASKED_PASSWORD };
  if (change.kind === "create" && change.password) return { ...change, password: MASKED_PASSWORD };
  return change;
}

const NAME = /^[^\0\s'"`;\\][^\0'"`;\\]{0,127}$/;

/** Null when acceptable; otherwise an i18n key below database.tools.users. */
export function nameProblem(name: string, existing: readonly PrincipalInfo[]): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "nameRequired";
  if (!NAME.test(trimmed) || trimmed !== name) return "nameInvalid";
  if (existing.some((p) => p.name.toLowerCase() === trimmed.toLowerCase())) return "nameTaken";
  return null;
}

export function passwordProblem(password: string, repeat: string, required: boolean): string | null {
  if (!password) return required ? "passwordRequired" : null;
  if (password.includes("\0")) return "passwordInvalid";
  if (password !== repeat) return "passwordMismatch";
  return null;
}

export function filterPrincipals(principals: readonly PrincipalInfo[], filter: string): PrincipalInfo[] {
  return principals.filter((p) => matchesFilter([p.name, p.kind, ...p.memberOf], filter));
}

/** Principals the selected one could become a member of (no self, no existing membership). */
export function roleCandidates(principals: readonly PrincipalInfo[], current: PrincipalInfo): PrincipalInfo[] {
  return principals.filter(
    (p) => p.name !== current.name && !current.memberOf.includes(p.name) && p.kind !== "login",
  );
}

export function grantSortValue(grant: GrantInfo, key: string): SortValue {
  switch (key) {
    case "privilege":
      return grant.privilege;
    case "object":
      return grant.objectName || null;
    case "grantable":
      return grant.grantable ? 1 : 0;
    default:
      return null;
  }
}

/** Splits "schema.table" (as reported by listGrants) back into parts. */
export function splitObjectName(objectName: string): { schema: string; name: string } | null {
  if (!objectName) return null;
  const dot = objectName.indexOf(".");
  if (dot <= 0) return { schema: "", name: objectName };
  return { schema: objectName.slice(0, dot), name: objectName.slice(dot + 1) };
}

/**
 * Revoke change for one listed grant, or null when the grant cannot be
 * expressed as a PrincipalChange (server-level, DENY entries, routines).
 * Schema-wide grants are listed as "schema.*", which principalStatements
 * understands as is.
 */
export function revokeFor(grant: GrantInfo): PrincipalChange | null {
  if (grant.objectName === "SERVER" || grant.privilege.startsWith("DENY ") || grant.objectName.includes("("))
    return null;
  return {
    kind: "revoke",
    name: grant.principal,
    privileges: [grant.privilege],
    object: splitObjectName(grant.objectName),
  };
}
