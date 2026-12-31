import type { RuleLayers } from "@/services/permissionPreview";
import { ALL_PERMISSION_BITS, appliesViaRole, basePermissions, foldRuleLayers, PERM_BITS, withDependencies, type RuleEntry, type RuleLayerDef } from "@/services/permissions";
import type { TeamRole } from "@/services/teamService";

export type StepKind =
  | "roles" | "teamAllow" | "teamDeny" | "administrator"
  | RuleLayerDef["kind"]
  | "noView" | "needsConnect" | "needsViewSecrets" | "ruleNotShown";

export interface ExplainStep { kind: StepKind; effect: "grant" | "remove"; roleIds?: string[] }
export interface Explanation { allowed: boolean; steps: ExplainStep[]; decidedBy: ExplainStep | null }

export interface ExplainInput {
  roles: TeamRole[];
  member: { role_ids: string[]; permission_allow?: number; permission_deny?: number };
  layers: RuleLayers | null | "notShown";
  locked: boolean;
  entries?: RuleEntry[];
}

const SECRET_BITS = PERM_BITS.VIEW_SECRETS | PERM_BITS.COPY_SECRETS;

export function explainBit(bit: number, input: ExplainInput): Explanation {
  const { roles, member, layers, locked, entries } = input;
  const steps: ExplainStep[] = [];
  let on = false;
  const set = (kind: StepKind, next: boolean, roleIds?: string[]) => {
    steps.push({ kind, effect: next ? "grant" : "remove", ...(roleIds && { roleIds }) });
    on = next;
  };
  const dropUnmet = (mask: number) => {
    if (on && !(withDependencies(mask) & bit)) set(bit & SECRET_BITS ? "needsConnect" : "needsViewSecrets", false);
  };
  const done = (): Explanation => ({ allowed: on, steps, decidedBy: steps[steps.length - 1] ?? null });

  const teamDeny = member.permission_deny ?? 0;
  const holders = roles.filter((r) => member.role_ids.includes(r.id) && (!locked || r.is_builtin) && (r.permissions & bit));
  if (holders.length) set("roles", true, holders.map((r) => r.id));
  if (!locked && !on && ((member.permission_allow ?? 0) & bit)) set("teamAllow", true);
  if (on && (teamDeny & bit)) set("teamDeny", false);

  const base = basePermissions(member, roles, locked);
  if (base & PERM_BITS.ADMINISTRATOR) {
    if (!on && !(teamDeny & bit)) set("administrator", true);
    dropUnmet(ALL_PERMISSION_BITS & ~teamDeny);
    return done();
  }

  if (layers === "notShown") {
    if (on) steps.push({ kind: "ruleNotShown", effect: "remove" });
    return done();
  }

  const roleIdsCarryingBit = (kind: StepKind) => {
    if (!entries || (kind !== "rolesDeny" && kind !== "rolesAllow")) return undefined;
    const ids = entries
      .filter((e) => appliesViaRole(member, e) && ((kind === "rolesDeny" ? e.deny : e.allow) & bit))
      .map((e) => e.subject_id!);
    return [...new Set(ids)];
  };
  const probe = bit | PERM_BITS.VIEW | PERM_BITS.CONNECT | PERM_BITS.VIEW_SECRETS;
  const p = layers
    ? foldRuleLayers(base & probe, layers, teamDeny, locked, (layer, before, after) => {
      if ((before ^ after) & bit) set(layer.kind, (after & bit) !== 0, roleIdsCarryingBit(layer.kind));
    })
    : base & probe;

  if (layers && !(p & PERM_BITS.VIEW)) {
    if (on) set("noView", false);
  } else {
    dropUnmet(p);
  }
  return done();
}
