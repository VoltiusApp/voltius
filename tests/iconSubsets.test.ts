import { describe, expect, it } from "vitest";
import { subset } from "../vite-plugin-icon-subsets";

const SET = {
  prefix: "lucide",
  icons: { "circle-alert-new": { body: "<a/>" }, mail: { body: "<m/>" } },
  aliases: { "circle-alert": { parent: "circle-alert-new" }, "alert-circle": { parent: "circle-alert" } },
};

describe("icon subsets", () => {
  it("keeps a renamed icon reachable under its old name", () => {
    const warnings: string[] = [];
    const out = subset(SET, ["circle-alert", "mail"], (m) => warnings.push(m));
    expect(out.icons).toEqual({ "circle-alert-new": { body: "<a/>" }, mail: { body: "<m/>" } });
    expect(out.aliases).toEqual({ "circle-alert": { parent: "circle-alert-new" } });
    expect(warnings).toEqual([]);
  });

  it("follows an alias of an alias down to the icon", () => {
    const out = subset(SET, ["alert-circle"], () => {});
    expect(out.icons).toEqual({ "circle-alert-new": { body: "<a/>" } });
    expect(out.aliases).toEqual({
      "alert-circle": { parent: "circle-alert" },
      "circle-alert": { parent: "circle-alert-new" },
    });
  });

  it("warns about a name that is neither an icon nor an alias", () => {
    const warnings: string[] = [];
    const out = subset(SET, ["no-such-icon"], (m) => warnings.push(m));
    expect(out.icons).toEqual({});
    expect(warnings).toEqual(['[icon-subsets] icon not found in @iconify-json/lucide: "no-such-icon"']);
  });
});
