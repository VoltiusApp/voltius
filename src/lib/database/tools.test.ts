// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { DB_TOOLS, designUnavailable, serverWide, toolChoices, toolUnavailable, type DbToolContext } from "./tools";

const ctx = { engine: "postgres" as const, readOnly: false, connected: true, mobile: false };

describe("toolUnavailable", () => {
  it("names why a writing tool can't run, or null when it can", () => {
    expect(toolUnavailable("import", { ...ctx, readOnly: true })).toBe("database.tools.reason.readOnly");
    expect(toolUnavailable("import", { ...ctx, connected: false })).toBe("database.tools.reason.disconnected");
    expect(toolUnavailable("import", ctx)).toBeNull();
  });

  it("refuses an engine the tool doesn't list", () => {
    const tool = DB_TOOLS.import;
    const engines = tool.engines;
    tool.engines = ["postgres"];
    try {
      expect(toolUnavailable("import", { ...ctx, engine: "sqlite" })).toBe("database.tools.reason.engine");
      expect(toolUnavailable("import", ctx)).toBeNull();
    } finally {
      tool.engines = engines;
    }
  });
});

describe("er-diagram", () => {
  it("is unavailable on mobile and listed for a table", () => {
    expect(toolUnavailable("er-diagram", { ...ctx, mobile: true })).toBe("database.tools.reason.desktopOnly");
    expect(toolUnavailable("er-diagram", ctx)).toBeNull();
    expect(toolChoices(i18n.t, ctx, () => {}, "table").map((c) => c.key)).toContain("er-diagram");
  });

  it("sits apart from the tools that produce something, behind a divider", () => {
    for (const target of [undefined, "table", "database"] as const) {
      const choices = toolChoices(i18n.t, ctx, () => {}, target);
      expect(choices.filter((c) => c.divider).map((c) => c.key)).toEqual(["er-diagram"]);
    }
  });
});

describe("new-table", () => {
  it("is desktop only, writes, offered on database and schema", () => {
    expect(DB_TOOLS["new-table"]).toMatchObject({ writes: true, desktopOnly: true, targets: ["database", "schema"], engines: "all" });
    expect(toolUnavailable("new-table", ctx)).toBeNull();
    const desktopOnly = (kind: "new-table" | "er-diagram") => toolUnavailable(kind, { ...ctx, mobile: true, readOnly: true });
    expect(desktopOnly("new-table")).toBe("database.tools.reason.desktopOnly");
    expect(desktopOnly("new-table")).toBe(desktopOnly("er-diagram"));
    expect(toolUnavailable("new-table", { ...ctx, readOnly: true, connected: false })).toBe("database.design.reason.readOnly");
    expect(toolUnavailable("new-table", { ...ctx, connected: false })).toBe("database.design.reason.disconnected");
    expect(toolChoices(i18n.t, ctx, () => {}, "schema")[0]).toMatchObject({ key: "new-table", label: "New table…", icon: "lucide:table-properties" });
  });
});

describe("designUnavailable", () => {
  it("names the first reason in order: mobile, read-only, disconnected, a view, an open transaction", () => {
    const all = { ...ctx, mobile: true, readOnly: true, connected: false, view: true, transaction: true };
    expect(designUnavailable(all)).toBe("database.design.reason.mobile");
    expect(designUnavailable({ ...all, mobile: false })).toBe("database.design.reason.readOnly");
    expect(designUnavailable({ ...all, mobile: false, readOnly: false })).toBe("database.design.reason.disconnected");
    expect(designUnavailable({ ...all, mobile: false, readOnly: false, connected: true })).toBe("database.design.reason.view");
    expect(designUnavailable({ ...ctx, view: false, transaction: true })).toBe("database.design.reason.transaction");
    expect(designUnavailable({ ...ctx, view: false, transaction: false })).toBeNull();
  });
});

describe("toolChoices", () => {
  it("lists every tool, greyed out with the reason it can't run", () => {
    const open = vi.fn();
    const choices = toolChoices(i18n.t, { ...ctx, readOnly: true }, open);
    expect(choices).toHaveLength(Object.keys(DB_TOOLS).length);
    expect(choices[0]).toMatchObject({
      key: "import",
      label: "Import CSV…",
      icon: "lucide:file-up",
      disabledReason: i18n.t("database.tools.reason.readOnly"),
    });
    choices[0].run();
    expect(open).toHaveBeenCalledWith("import");
  });

  it("leaves an available tool enabled", () => {
    expect(toolChoices(i18n.t, ctx, () => {})[0].disabledReason).toBeUndefined();
  });

  it("lists every tool in the Tools menu, table tools in a table's menu and database tools in a database's", () => {
    const keys = (target?: "table" | "schema" | "database") => toolChoices(i18n.t, ctx, () => {}, target).map((c) => c.key);
    expect(keys()).toEqual(["import", "dump", "restore", "schema-diff", "data-diff", "copy-table", "new-table", "users", "er-diagram", "monitor"]);
    expect(keys("table")).toEqual(["import", "dump", "data-diff", "copy-table", "er-diagram"]);
    expect(keys("schema")).toEqual(["new-table"]);
    expect(keys("database")).toEqual(["dump", "restore", "schema-diff", "data-diff", "new-table", "users", "er-diagram"]);
  });

  it("keeps the dump and the comparisons on a read-only host and greys the restore and New table out", () => {
    const choices = toolChoices(i18n.t, { ...ctx, readOnly: true }, () => {}, "database");
    expect(choices.map((c) => [c.key, c.disabledReason])).toEqual([
      ["dump", undefined],
      ["restore", i18n.t("database.tools.reason.readOnly")],
      ["schema-diff", undefined],
      ["data-diff", undefined],
      ["new-table", i18n.t("database.design.reason.readOnly")],
      ["users", undefined],
      ["er-diagram", undefined],
    ]);
  });

  it("keeps Copy table on a read-only host's table menu: it only reads this host, and the target is checked when it runs", () => {
    const choices = toolChoices(i18n.t, { ...ctx, readOnly: true }, () => {}, "table");
    expect(choices.find((c) => c.key === "copy-table")).toMatchObject({ label: "Copy table…", icon: "lucide:copy", disabledReason: undefined });
  });

  it("offers the server monitor in the Tools menu only, on a read-only host too, and greys it out on SQLite", () => {
    const monitor = (c: DbToolContext) => toolChoices(i18n.t, c, () => {}).find((choice) => choice.key === "monitor");
    expect(monitor({ ...ctx, readOnly: true })).toMatchObject({ label: "Server monitor…", icon: "lucide:activity", disabledReason: undefined });
    for (const engine of ["mysql", "mariadb", "mssql"] as const) expect(monitor({ ...ctx, engine })?.disabledReason).toBeUndefined();
    expect(monitor({ ...ctx, engine: "sqlite" })?.disabledReason).toBe(i18n.t("database.tools.reason.engine"));
    expect(toolUnavailable("monitor", { ...ctx, engine: "sqlite" })).toBe("database.tools.reason.engine");
    for (const target of ["table", "schema", "database"] as const) {
      expect(toolChoices(i18n.t, ctx, () => {}, target).some((choice) => choice.key === "monitor")).toBe(false);
    }
  });

  it("offers users and privileges in a database's menu and the Tools menu, on a read-only host too, and greys it out on SQLite", () => {
    const users = (c: DbToolContext, target?: "database") => toolChoices(i18n.t, c, () => {}, target).find((choice) => choice.key === "users");
    expect(users({ ...ctx, readOnly: true })).toMatchObject({ label: "Users and privileges…", icon: "lucide:users", disabledReason: undefined });
    expect(users({ ...ctx, readOnly: true }, "database")?.disabledReason).toBeUndefined();
    for (const engine of ["mysql", "mariadb", "mssql"] as const) expect(users({ ...ctx, engine })?.disabledReason).toBeUndefined();
    expect(users({ ...ctx, engine: "sqlite" })?.disabledReason).toBe(i18n.t("database.tools.reason.engine"));
    expect(toolUnavailable("users", { ...ctx, engine: "sqlite" })).toBe("database.tools.reason.engine");
    expect(toolChoices(i18n.t, ctx, () => {}, "table").some((choice) => choice.key === "users")).toBe(false);
  });

  it("names the comparisons for the menus", () => {
    const labels = toolChoices(i18n.t, ctx, () => {}, "database").map((c) => c.label);
    expect(labels.slice(2, 4)).toEqual(["Compare structure…", "Compare data…"]);
  });
});

describe("serverWide", () => {
  it("holds for a tool with no table or database target", () => {
    expect(serverWide("monitor")).toBe(true);
    expect(serverWide("dump")).toBe(false);
    expect(serverWide("users")).toBe(false);
  });
});
