// Editable state of the connection form and its conversion to a saved profile.
// Pure; the form components and actions build on it.
import type { Profile } from "@/lib/database/client";
import type { ParsedConnection } from "@/lib/database/connectionUrl";
import type { PasswordChange, SavedConnection } from "@/lib/database/profiles";
import type { DatabaseEngine, TlsMode } from "@/lib/database/types";
import { DEFAULT_PORTS, isCssHex } from "../engines";
import { EMPTY_META, hasClientKey, metaOf, type DetailsWithMeta, type LibraryMeta } from "../meta";

/** How a new connection starts: blank, focused on URL import, or picking a .pgpass file. */
export type NewConnectionStart = "url" | "pgpass";

export interface FormDraft {
  scope: string;
  name: string;
  profile: Profile;
  /** Saved SSH host id ("" = direct). */
  route: string;
  /** Keychain identity id ("" = database password). */
  identity: string;
  password: string;
  /** Save the password in the vault. */
  remember: boolean;
  /** SQLite: choose another file on save. */
  pickFile: boolean;
  clientKey: PasswordChange;
  meta: LibraryMeta;
}

export const MAX_CONNECT_TIMEOUT = 120;
export const MAX_TAGS = 32;
export const MAX_TAG_LENGTH = 64;
export const MAX_INIT_SQL = 16 * 1024;

export function emptyDraft(scope: string, engine: DatabaseEngine = "postgresql"): FormDraft {
  return {
    scope,
    name: "",
    profile: { engine, host: "", port: DEFAULT_PORTS[engine], database: "", user: "" },
    route: "",
    identity: "",
    password: "",
    remember: false,
    pickFile: false,
    clientKey: { mode: "forget" },
    meta: { ...EMPTY_META, readOnly: engine === "sqlite" },
  };
}

export function draftFromRow(row: SavedConnection): FormDraft {
  return {
    scope: row.scope,
    name: row.name,
    profile: { ...row.profile, tlsMode: tlsModeOfProfile(row.profile) },
    route: row.sshHost,
    identity: row.identityId ?? "",
    password: "",
    remember: row.hasPassword,
    pickFile: false,
    clientKey: { mode: hasClientKey(row) ? "keep" : "forget" },
    meta: metaOf(row),
  };
}

/** A new profile prefilled from `row`; secrets are never copied. */
export function duplicateDraft(row: SavedConnection, name: string): FormDraft {
  return { ...draftFromRow(row), name, remember: false, clientKey: { mode: "forget" } };
}

export function tlsModeOfProfile(profile: Profile): TlsMode {
  return profile.tlsMode ?? (profile.disableTls ? "disable" : "verify-full");
}

/** Switches the engine, keeping a custom port and dropping credentials SQLite cannot use. */
export function withEngine(draft: FormDraft, engine: DatabaseEngine, isNew: boolean): FormDraft {
  const previousDefault = DEFAULT_PORTS[draft.profile.engine];
  const port = !draft.profile.port || draft.profile.port === previousDefault ? DEFAULT_PORTS[engine] : draft.profile.port;
  const sqlite = engine === "sqlite";
  return {
    ...draft,
    profile: { ...draft.profile, engine, port: sqlite ? 0 : port },
    ...(sqlite ? { identity: "", password: "", remember: false, route: "", clientKey: { mode: "forget" as const } } : {}),
    meta: isNew ? { ...draft.meta, readOnly: sqlite } : draft.meta,
  };
}

const text = (value: string | undefined | null) => (value ?? "").trim();

/**
 * The profile as it is saved and sent: only `Profile` fields (the backend rejects
 * unknown ones), trimmed, without options the engine cannot use.
 */
export function cleanProfile(profile: Profile): Profile {
  const engine = profile.engine;
  if (engine === "sqlite") return { engine, host: "", port: 0, database: "", user: "" };
  const tlsMode = tlsModeOfProfile(profile);
  const tls = tlsMode !== "disable";
  const optional: Partial<Profile> = {
    caPem: profile.caPem || undefined,
    tlsServerName: text(profile.tlsServerName) || undefined,
    connectTimeout: profile.connectTimeout || undefined,
    applicationName: text(profile.applicationName) || undefined,
    initSql: text(profile.initSql) ? profile.initSql : undefined,
    defaultSchema: engine === "postgresql" && text(profile.defaultSchema) ? text(profile.defaultSchema) : undefined,
    clientCertPem: engine !== "sqlserver" && profile.clientCertPem ? profile.clientCertPem : undefined,
  };
  const defined = Object.fromEntries(Object.entries(optional).filter(([, v]) => v !== undefined));
  return {
    engine,
    host: text(profile.host),
    port: profile.port,
    database: text(profile.database),
    user: text(profile.user),
    tlsMode,
    disableTls: !tls,
    ...defined,
  };
}

/** Order-independent comparison that treats null, "" and false like absent. */
function canonical(value: object): string {
  const entries = Object.entries(value)
    .filter(([, v]) => v !== null && v !== undefined && v !== "" && v !== false)
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(entries);
}

export function sameProfile(a: Profile, b: Profile): boolean {
  return canonical(cleanProfile(a)) === canonical(cleanProfile(b));
}

/** The fields the backend compares before it reuses a saved password or client key. */
function endpointKey(profile: Profile): string {
  const p = cleanProfile(profile);
  return JSON.stringify([p.engine, p.host, p.user, p.caPem ?? "", p.tlsServerName ?? "", tlsModeOfProfile(p), p.port, p.database]);
}

/** The server endpoint or route changed, so the backend wants saved secrets entered again. */
export function targetChanged(draft: FormDraft, editing: SavedConnection | null): boolean {
  if (!editing) return true;
  return draft.route !== editing.sshHost || endpointKey(draft.profile) !== endpointKey(editing.profile);
}

function sameMeta(a: LibraryMeta, b: LibraryMeta) {
  return canonical({ ...a, tags: a.tags.join("\n") }) === canonical({ ...b, tags: b.tags.join("\n") });
}

export function isDirty(draft: FormDraft, editing: SavedConnection): boolean {
  return (
    draft.name.trim() !== editing.name ||
    draft.route !== editing.sshHost ||
    !sameProfile(draft.profile, editing.profile) ||
    draft.identity !== (editing.identityId ?? "") ||
    draft.remember !== editing.hasPassword ||
    (draft.remember && !!draft.password) ||
    draft.pickFile ||
    !sameMeta(draft.meta, metaOf(editing)) ||
    draft.clientKey.mode !== (hasClientKey(editing) ? "keep" : "forget")
  );
}

/** Connecting stores the profile first when it changed or, for a new one, when it was named or a password should be kept. */
export function savesOnConnect(draft: FormDraft, editing: SavedConnection | null): boolean {
  return editing ? isDirty(draft, editing) : !!draft.name.trim() || draft.remember;
}

export function defaultName(draft: FormDraft): string {
  const p = draft.profile;
  if (p.engine === "sqlite") return "SQLite";
  return [text(p.database), text(p.host)].filter(Boolean).join(" @ ") || p.engine;
}

export function detailsOf(draft: FormDraft, editing: SavedConnection | null): DetailsWithMeta {
  const sqlite = draft.profile.engine === "sqlite";
  return {
    id: editing?.id ?? "",
    revision: editing?.revision ?? 0,
    name: draft.name.trim() || defaultName(draft),
    profile: cleanProfile(draft.profile),
    sshHost: sqlite ? "" : draft.route,
    identityId: sqlite ? null : draft.identity || null,
    sqliteFile: editing?.sqliteFile ?? null,
    meta: {
      ...draft.meta,
      folder: draft.meta.folder.trim(),
      color: isCssHex(draft.meta.color) ? draft.meta.color : "",
    },
  };
}

export function passwordChangeOf(draft: FormDraft): PasswordChange {
  if (draft.profile.engine === "sqlite" || draft.identity || !draft.remember) return { mode: "forget" };
  return draft.password ? { mode: "set", value: draft.password } : { mode: "keep" };
}

export function clientKeyChangeOf(draft: FormDraft): PasswordChange {
  const engine = draft.profile.engine;
  if (engine === "sqlite" || engine === "sqlserver" || !draft.profile.clientCertPem) return { mode: "forget" };
  return draft.clientKey;
}

/** The PEM key entered for this connection only, if any. */
export function enteredClientKey(draft: FormDraft): string | undefined {
  const change = clientKeyChangeOf(draft);
  return change.mode === "set" ? change.value : undefined;
}

/** i18n key (under database.connections.validation) of the first problem, or null. */
export function saveProblem(draft: FormDraft, editing: SavedConnection | null): string | null {
  const p = draft.profile;
  if (p.engine !== "sqlite") {
    if (!text(p.host)) return "host";
    if (!Number.isInteger(p.port) || p.port < 1 || p.port > 65535) return "port";
    if (!text(p.database)) return "database";
    if (!text(p.user)) return "user";
    if (p.connectTimeout !== undefined && (p.connectTimeout < 1 || p.connectTimeout > MAX_CONNECT_TIMEOUT))
      return "timeout";
    if ((p.initSql ?? "").length > MAX_INIT_SQL) return "initSql";
    if (p.clientCertPem && p.engine !== "sqlserver" && draft.clientKey.mode === "forget") return "clientKey";
    if (p.clientCertPem && draft.clientKey.mode === "keep" && targetChanged(draft, editing)) return "clientKeyAgain";
    if (draft.remember && !draft.identity && !draft.password) {
      if (!editing?.hasPassword) return "passwordToSave";
      if (targetChanged(draft, editing)) return "passwordAgain";
    }
  }
  if (draft.meta.color && !isCssHex(draft.meta.color)) return "color";
  if (draft.meta.tags.length > MAX_TAGS) return "tags";
  return null;
}

/** Fills the server fields from a parsed URL or .pgpass entry. */
export function applyParsed(draft: FormDraft, parsed: ParsedConnection): FormDraft {
  const wildcard = (value: string) => (value === "*" ? "" : value);
  const profile: Profile = {
    ...draft.profile,
    engine: parsed.engine,
    host: wildcard(parsed.host),
    port: parsed.port || DEFAULT_PORTS[parsed.engine],
    database: wildcard(parsed.database),
    user: wildcard(parsed.user),
    ...(parsed.tlsMode ? { tlsMode: parsed.tlsMode, disableTls: parsed.tlsMode === "disable" } : {}),
    ...(parsed.applicationName ? { applicationName: parsed.applicationName } : {}),
    ...(parsed.connectTimeout ? { connectTimeout: parsed.connectTimeout } : {}),
  };
  const readOnly = draft.profile.engine === "sqlite" ? false : draft.meta.readOnly;
  const next = { ...draft, profile, meta: { ...draft.meta, readOnly } };
  return parsed.password !== undefined ? { ...next, identity: "", password: parsed.password } : next;
}
