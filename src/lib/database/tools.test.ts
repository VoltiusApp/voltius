// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { DB_TOOLS, toolChoices, toolUnavailable } from "./tools";

const ctx = { engine: "postgres" as const, readOnly: false, connected: true };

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
});
