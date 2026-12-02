import { describe, expect, test } from "vitest";
import type { SavedConnection } from "@/lib/database/profiles";
import {
  applyParsed,
  cleanProfile,
  clientKeyChangeOf,
  detailsOf,
  draftFromRow,
  duplicateDraft,
  emptyDraft,
  isDirty,
  passwordChangeOf,
  saveProblem,
  savesOnConnect,
  targetChanged,
  withEngine,
} from "./draft";

const scope = '["personal"]';
const row: SavedConnection = {
  scope,
  id: "uuid",
  revision: 3,
  name: "Shop",
  profile: { engine: "postgresql", host: "db.internal", port: 5432, database: "shop", user: "app" },
  sshHost: "",
  identityId: null,
  sqliteFile: null,
  hasPassword: true,
  hasClientKey: false,
  meta: { environment: "", color: "", readOnly: false, folder: "", tags: [] },
};

describe("connection draft", () => {
  test("a new draft defaults to PostgreSQL, writable, without saving secrets", () => {
    const draft = emptyDraft(scope);
    expect(draft.profile).toMatchObject({ engine: "postgresql", port: 5432 });
    expect(draft.meta.readOnly).toBe(false);
    expect(passwordChangeOf(draft)).toEqual({ mode: "forget" });
  });

  test("switching to SQLite drops credentials and defaults new files to read-only", () => {
    const draft = { ...emptyDraft(scope), password: "x", remember: true, route: "bastion" };
    const sqlite = withEngine(draft, "sqlite", true);
    expect(sqlite).toMatchObject({ password: "", remember: false, route: "", meta: { readOnly: true } });
    const back = withEngine(sqlite, "mysql", true);
    expect(back.profile.port).toBe(3306);
    expect(back.meta.readOnly).toBe(false);
  });

  test("a custom port survives an engine switch", () => {
    const draft = { ...emptyDraft(scope), profile: { ...emptyDraft(scope).profile, port: 6432 } };
    expect(withEngine(draft, "mysql", true).profile.port).toBe(6432);
  });

  test("cleanProfile sends only Profile fields, trimmed, without options the engine cannot use", () => {
    const profile = cleanProfile(
      {
        engine: "sqlserver",
        host: " db ",
        port: 1433,
        database: " sales ",
        user: " sa ",
        tlsMode: "require",
        defaultSchema: "public",
        clientCertPem: "CERT",
        applicationName: "  ",
        tlsServerName: "db.example",
      },
    );
    expect(profile).toEqual({
      engine: "sqlserver",
      host: "db",
      port: 1433,
      database: "sales",
      user: "sa",
      tlsMode: "require",
      disableTls: false,
      tlsServerName: "db.example",
    });
    expect(cleanProfile({ ...row.profile, disableTls: true }).tlsMode).toBe("disable");
    expect(Object.keys(cleanProfile({ ...row.profile, applicationName: "x" })).sort()).toEqual(
      ["applicationName", "database", "disableTls", "engine", "host", "port", "tlsMode", "user"],
    );
  });

  test("editing metadata keeps the saved password; editing the target requires it again", () => {
    const draft = draftFromRow(row);
    expect(targetChanged(draft, row)).toBe(false);
    expect(isDirty(draft, row)).toBe(false);
    const renamed = { ...draft, meta: { ...draft.meta, environment: "production" as const } };
    expect(isDirty(renamed, row)).toBe(true);
    expect(saveProblem(renamed, row)).toBeNull();
    expect(passwordChangeOf(renamed)).toEqual({ mode: "keep" });
    const tuned = { ...draft, profile: { ...draft.profile, applicationName: "reports", initSql: "SET x = 1" } };
    expect(isDirty(tuned, row)).toBe(true);
    expect(targetChanged(tuned, row)).toBe(false);
    expect(saveProblem(tuned, row)).toBeNull();
    const moved = { ...draft, profile: { ...draft.profile, host: "db2.internal" } };
    expect(targetChanged(moved, row)).toBe(true);
    expect(saveProblem(moved, row)).toBe("passwordAgain");
    expect(saveProblem({ ...moved, password: "again" }, row)).toBeNull();
  });

  test("validation names the first missing field", () => {
    const draft = emptyDraft(scope);
    expect(saveProblem(draft, null)).toBe("host");
    const filled = { ...draft, profile: { ...draft.profile, host: "h", database: "d", user: "u" } };
    expect(saveProblem(filled, null)).toBeNull();
    expect(saveProblem({ ...filled, remember: true }, null)).toBe("passwordToSave");
    expect(saveProblem({ ...filled, profile: { ...filled.profile, connectTimeout: 500 } }, null)).toBe("timeout");
    expect(saveProblem({ ...filled, profile: { ...filled.profile, clientCertPem: "CERT" } }, null)).toBe("clientKey");
    expect(saveProblem({ ...filled, meta: { ...filled.meta, color: "red" } }, null)).toBe("color");
  });

  test("details carry metadata and default names", () => {
    const draft = {
      ...emptyDraft(scope),
      profile: { engine: "mysql" as const, host: "h", port: 3306, database: "app", user: "u" },
      meta: { environment: "staging" as const, color: "#123456", readOnly: true, folder: " ACME ", tags: ["eu"] },
    };
    const details = detailsOf(draft, null);
    expect(details).toMatchObject({ id: "", revision: 0, name: "app @ h", sshHost: "", identityId: null });
    expect(details.meta).toEqual({ environment: "staging", color: "#123456", readOnly: true, folder: "ACME", tags: ["eu"] });
    expect(savesOnConnect(draft, null)).toBe(false);
    expect(savesOnConnect({ ...draft, name: "App" }, null)).toBe(true);
  });

  test("client keys are only sent for engines that support them", () => {
    const draft = {
      ...draftFromRow(row),
      profile: { ...row.profile, clientCertPem: "CERT" },
      clientKey: { mode: "set" as const, value: "KEY" },
    };
    expect(clientKeyChangeOf(draft)).toEqual({ mode: "set", value: "KEY" });
    expect(clientKeyChangeOf({ ...draft, profile: { ...draft.profile, engine: "sqlserver" } })).toEqual({ mode: "forget" });
  });

  test("a duplicate copies settings but no secrets", () => {
    const copy = duplicateDraft({ ...row, sshHost: "bastion" }, "Shop (copy)");
    expect(copy).toMatchObject({ name: "Shop (copy)", remember: false, route: "bastion", clientKey: { mode: "forget" } });
  });

  test("URL import fills the server fields and a password from the URL", () => {
    const draft = applyParsed(withEngine(emptyDraft(scope), "sqlite", true), {
      engine: "mariadb",
      host: "maria.example",
      port: 3307,
      database: "wp",
      user: "wp",
      password: "from-url",
      tlsMode: "require",
      applicationName: "cli",
    });
    expect(draft.profile).toMatchObject({
      engine: "mariadb",
      host: "maria.example",
      port: 3307,
      database: "wp",
      user: "wp",
      tlsMode: "require",
      applicationName: "cli",
    });
    expect(draft.password).toBe("from-url");
    expect(draft.meta.readOnly).toBe(false);
  });

  test(".pgpass wildcards become empty fields", () => {
    const draft = applyParsed(emptyDraft(scope), { engine: "postgresql", host: "*", port: 0, database: "*", user: "me" });
    expect(draft.profile).toMatchObject({ host: "", port: 5432, database: "", user: "me" });
  });
});
