// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { DbRestorePreview } from "@/services/database";
import { restoreBlocker, restoreOptions, restoreWarnings } from "./restoreModel";

const preview: DbRestorePreview = {
  statements: 2, first: ["SELECT 1;", "SELECT 2;"], managesTransactions: null, usesDatabase: null, drops: 0,
  dumpEngine: null, dumpDatabase: null, encoding: "UTF-8", size: 20,
};

describe("restore model", () => {
  it("runs a script that manages its own transactions outside one", () => {
    expect(restoreOptions({ transaction: true, stopOnError: true, preview })).toEqual({ transaction: true, stopOnError: true });
    expect(restoreOptions({ transaction: true, stopOnError: false, preview: { ...preview, managesTransactions: 4 } }))
      .toEqual({ transaction: false, stopOnError: false });
  });

  it("names the first reason Run is greyed out", () => {
    const ready = { readOnly: false, connected: true, noDatabase: false, busy: false, inspecting: false, file: true, statements: 2 };
    expect(restoreBlocker(ready)).toBeNull();
    expect(restoreBlocker({ ...ready, readOnly: true, file: false })).toBe("database.restore.blocked.readOnly");
    expect(restoreBlocker({ ...ready, file: false })).toBe("database.restore.blocked.noFile");
    expect(restoreBlocker({ ...ready, statements: 0 })).toBe("database.restore.blocked.empty");
    expect(restoreBlocker({ ...ready, noDatabase: true, file: false })).toBe("database.restore.blocked.noDatabase");
  });

  it("warns when the dump came from another engine or database, or switches database itself", () => {
    expect(restoreWarnings(preview, "postgres", "crm", "crm")).toEqual([]);
    expect(restoreWarnings({ ...preview, dumpEngine: "postgres", dumpDatabase: "crm" }, "postgres", "crm", "crm")).toEqual([]);
    const elsewhere = { ...preview, dumpEngine: "mysql" as const, dumpDatabase: "shop", usesDatabase: 3 };
    expect(restoreWarnings(elsewhere, "postgres", "crm", "crm")).toEqual([
      { key: "database.restore.otherEngine", values: { engine: "MySQL", target: "PostgreSQL" } },
      { key: "database.restore.otherDatabase", values: { database: "shop", target: "crm" } },
      { key: "database.restore.usesDatabase", values: { n: "3" } },
    ]);
    expect(restoreWarnings({ ...preview, dumpDatabase: "shop" }, "sqlite", null, "app.db")).toEqual([]);
    expect(restoreWarnings(null, "postgres", "crm", "crm")).toEqual([]);
  });
});
