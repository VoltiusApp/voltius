import type { TFunction } from "i18next";
import type { VaultVersion } from "@/services/vaultHistory/api";
import type { VaultChange, VaultObjectType } from "@/services/vaultHistory/diff";
import { PORT_FORWARDING_ICON } from "@/lib/conceptIcons";
import { appLocale, formatDate, formatTime, HOUR_MINUTE, MONTH_DAY } from "@/utils/localeFormat";

export const TYPE_ICON: Record<VaultObjectType, string> = {
  connection: "lucide:server",
  identity: "lucide:id-card",
  key: "lucide:key-round",
  folder: "lucide:folder",
  snippet: "lucide:square-code",
  snippetFolder: "lucide:folder-code",
  portForward: PORT_FORWARDING_ICON,
  favoriteCommand: "lucide:star",
  plugin: "lucide:puzzle",
};

export const KIND_STYLE: Record<VaultChange["kind"], { color: string; icon: string }> = {
  removed: { color: "var(--t-status-error)", icon: "lucide:minus" },
  modified: { color: "var(--t-status-warning)", icon: "lucide:pencil" },
  added: { color: "var(--t-status-connected)", icon: "lucide:plus" },
};

const PM_FIELDS = "settings.integrations.passwordManagers.changes.fields";
const FIELD_LABEL_KEYS: Record<string, string> = {
  name: "folders.editPanel.nameLabel",
  label: "keychain.common.label",
  host: `${PM_FIELDS}.host`,
  port: `${PM_FIELDS}.port`,
  username: "shared.vaultHistory.fieldUser",
  tags: "common.entity.tags",
  folder_id: "common.entity.folder",
  key_id: "common.entity.key",
  identity_id: "connections.identitySelector.title",
  notes: "connections.form.sectionNotes",
  description: "portForwarding.ruleForm.description",
  content: "mobile.snippetEdit.contentLabel",
  steps: "shared.vaultHistory.fieldCommand",
};
const SECRET_LABEL_KEYS: Record<string, string> = {
  password: `${PM_FIELDS}.password`,
  passphrase: "connections.form.passphrase",
  private: `${PM_FIELDS}.privateKey`,
  public: `${PM_FIELDS}.publicKey`,
  totp: `${PM_FIELDS}.totp`,
  key: `${PM_FIELDS}.privateKey`,
};

const humanize = (raw: string) => {
  const s = raw.replace(/_id$/, "").replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
};

export function fieldLabel(t: TFunction, field: string): string {
  const key = FIELD_LABEL_KEYS[field];
  return key ? t(key) : humanize(field);
}

/** Secret keys are `<type>:<id>` or `<type>:<id>:<field>`. */
export function secretLabel(t: TFunction, secretKey: string): string {
  const [type, , field] = secretKey.split(":");
  const name = field ?? type;
  const key = SECRET_LABEL_KEYS[name];
  return key ? t(key) : humanize(name);
}

const FIELD_ORDER = ["host", "port", "username"];

function orderFields(fields: string[]): string[] {
  const rank = (f: string) => {
    const i = FIELD_ORDER.indexOf(f);
    return i < 0 ? FIELD_ORDER.length : i;
  };
  return fields.map((f, i) => ({ f, i })).sort((a, b) => rank(a.f) - rank(b.f) || a.i - b.i).map((x) => x.f);
}

/** Secrets first, then fields in a stable order. */
function changedLabels(t: TFunction, c: VaultChange): string[] {
  return [...new Set([...c.changedSecrets.map((k) => secretLabel(t, k)), ...orderFields(c.changedFields).map((f) => fieldLabel(t, f))])];
}

/** "Mot de passe, port": first label as written, the rest lowercased (not in German, where nouns stay capitalised). */
export function joinLabels(labels: string[]): string {
  const lower = !appLocale().startsWith("de");
  return labels
    .map((l, i) => (i === 0 || !lower || /^\p{Lu}{2}/u.test(l) ? l : l.charAt(0).toLocaleLowerCase(appLocale()) + l.slice(1)))
    .join(", ");
}

function address(e: Record<string, unknown> | undefined): string | null {
  const host = e?.host;
  if (typeof host !== "string" || !host) return null;
  return typeof e?.username === "string" && e.username ? `${e.username}@${host}` : host;
}

function objectSummary(t: TFunction, c: VaultChange): string {
  const e = c.before ?? c.now;
  const keyType = c.type === "key" && typeof e?.key_type === "string" ? e.key_type : "";
  if (keyType) return t("shared.vaultHistory.keyWithType", { type: keyType });
  return address(e) ?? t(`shared.vaultHistory.types.${c.type}`);
}

/** The row's second line: what changed, or what the object is; then its vault when there are several. */
export function changeDetail(t: TFunction, c: VaultChange, vaultName?: string | null): string {
  const what = c.kind === "modified" ? joinLabels(changedLabels(t, c)) : objectSummary(t, c);
  return vaultName ? `${what} · ${vaultName}` : what;
}

export interface CompareRow {
  key: string;
  label: string;
  then: string;
  now: string;
  secret: boolean;
  differs: boolean;
}

const EMPTY = "—";

const SUMMARY_MAX = 80;

const clip = (s: string) => (s.length > SUMMARY_MAX ? `${s.slice(0, SUMMARY_MAX - 1)}…` : s);

function stepText(step: unknown): string {
  if (typeof step !== "object" || step === null) return String(step);
  const s = step as Record<string, unknown>;
  if (typeof s.content === "string") return s.content;
  if (s.kind === "transfer") return `${s.from_path ?? ""} → ${s.to_path ?? ""}`;
  if (typeof s.snippet_id === "string") return `↳ ${s.snippet_id}`;
  return summarize(s);
}

function summarize(o: Record<string, unknown>): string {
  const parts = Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== null && v !== "" && typeof v !== "object")
    .map(([k, v]) => `${humanize(k).toLowerCase()}: ${String(v)}`);
  return clip(parts.join(", ")) || EMPTY;
}

export function show(field: string, v: unknown): string {
  if (v === undefined || v === null || v === "") return EMPTY;
  if (Array.isArray(v)) {
    if (!v.length) return EMPTY;
    return field === "steps" ? v.map(stepText).join("\n") : v.map((x) => (typeof x === "object" && x !== null ? summarize(x as Record<string, unknown>) : String(x))).join(", ");
  }
  return typeof v === "object" ? summarize(v as Record<string, unknown>) : String(v);
}

/** Field-by-field view of a modified item: a few identifying fields for context, then what changed. */
export function compareRows(
  t: TFunction,
  c: VaultChange,
  thenSecrets: Record<string, string>,
  nowSecrets: Record<string, string>,
): CompareRow[] {
  const changed = new Set(c.changedFields);
  const context = FIELD_ORDER.filter((f) => changed.has(f) || c.before?.[f] !== undefined || c.now?.[f] !== undefined);
  const fields = [...context, ...c.changedFields.filter((f) => !FIELD_ORDER.includes(f))];
  return [
    ...fields.map((f) => ({
      key: f, label: fieldLabel(t, f), then: show(f, c.before?.[f]), now: show(f, c.now?.[f]), secret: false, differs: changed.has(f),
    })),
    ...c.changedSecrets.map((k) => ({
      key: k, label: secretLabel(t, k), then: show(k, thenSecrets[k]), now: show(k, nowSecrets[k]), secret: true, differs: true,
    })),
  ];
}

export const versionDay = (capturedAt: string | Date) => formatDate(capturedAt, MONTH_DAY);
export const versionTime = (capturedAt: string | Date) => formatTime(capturedAt, HOUR_MINUTE);
export const versionWhen = (capturedAt: string) => ({ day: versionDay(capturedAt), time: versionTime(capturedAt) });

export type VersionGroup = "today" | "yesterday" | "older";

export function versionGroup(capturedAt: string, now = new Date()): VersionGroup {
  const key = localDayKey(new Date(capturedAt));
  if (key === localDayKey(now)) return "today";
  return key === localDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)) ? "yesterday" : "older";
}

const WEEKDAY_DAY: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" };

/** "Today" / "Yesterday" / "Thu, Dec 11". */
export function versionDayLabel(t: TFunction, capturedAt: string): string {
  const group = versionGroup(capturedAt);
  return group === "older" ? formatDate(capturedAt, WEEKDAY_DAY) : t(`shared.vaultHistory.${group}`);
}

export interface TimelineDay {
  key: string;
  date: Date;
  /** Oldest first. */
  versions: VaultVersion[];
}

export const localDayKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function timelineDays(versions: VaultVersion[], now = new Date(), count = 30): TimelineDay[] {
  const days = Array.from({ length: count }, (_, i) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (count - 1 - i));
    return { key: localDayKey(date), date, versions: [] as VaultVersion[] };
  });
  const byKey = new Map(days.map((d) => [d.key, d]));
  for (const v of versions) byKey.get(localDayKey(new Date(v.capturedAt)))?.versions.push(v);
  for (const d of days) d.versions.sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt));
  return days;
}

export interface ChangeCounts {
  removed: number;
  modified: number;
  added: number;
}

export function countChanges(changes: VaultChange[]): ChangeCounts {
  const counts = { removed: 0, modified: 0, added: 0 };
  for (const c of changes) counts[c.kind]++;
  return counts;
}
