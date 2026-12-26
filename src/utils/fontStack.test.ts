import { describe, expect, it } from "vitest";
import { terminalFontStack, withFlagEmojiFallback } from "./fontStack";

describe("withFlagEmojiFallback", () => {
  it("prepends the polyfill family without adding a generic", () => {
    expect(withFlagEmojiFallback("Inter Variable, system-ui")).toBe(
      '"Twemoji Country Flags", Inter Variable, system-ui',
    );
  });

  it("quotes a name that isn't valid CSS, which would void the whole list", () => {
    expect(withFlagEmojiFallback("0xProto, system-ui")).toBe(
      `"Twemoji Country Flags", '0xProto', system-ui`,
    );
  });

  it("uses the system font for an empty field", () => {
    expect(withFlagEmojiFallback(" ")).toBe('"Twemoji Country Flags", system-ui');
  });
});

describe("terminalFontStack", () => {
  it("puts the glyph fallbacks after the generic so they never size the cell (#235, #266)", () => {
    expect(terminalFontStack("'JetBrains Mono', monospace")).toBe(
      '\'JetBrains Mono\', monospace, "Nerd Font Symbols", "Twemoji Country Flags"',
    );
  });

  it("appends monospace and the glyph fallbacks to a family with no generic (#196, #266)", () => {
    expect(terminalFontStack("MesloLGS Nerd Font Mono")).toBe(
      'MesloLGS Nerd Font Mono, monospace, "Nerd Font Symbols", "Twemoji Country Flags"',
    );
  });

  it("does not treat a quoted family named like a generic as one", () => {
    expect(terminalFontStack("'monospace'")).toBe(
      '\'monospace\', monospace, "Nerd Font Symbols", "Twemoji Country Flags"',
    );
  });

  it("inserts right after a generic that is not last", () => {
    expect(terminalFontStack("Fira Code, monospace, Menlo")).toBe(
      'Fira Code, monospace, "Nerd Font Symbols", "Twemoji Country Flags", Menlo',
    );
  });

  it("recognises the ui-monospace generic", () => {
    expect(terminalFontStack("SF Mono, ui-monospace")).toBe(
      'SF Mono, ui-monospace, "Nerd Font Symbols", "Twemoji Country Flags"',
    );
  });

  it("ignores surrounding whitespace and case when locating the generic", () => {
    expect(terminalFontStack("Fira Code ,  MONOSPACE ")).toBe(
      'Fira Code, MONOSPACE, "Nerd Font Symbols", "Twemoji Country Flags"',
    );
  });

  const family = (value: string) =>
    terminalFontStack(value).replace(', "Nerd Font Symbols", "Twemoji Country Flags"', "");

  it.each([
    ["3270 Nerd Font, monospace", "'3270 Nerd Font', monospace"],
    ["0xProto", "'0xProto', monospace"],
    ["-3px", "'-3px', monospace"],
    ["Cascadia Code (PL)", "'Cascadia Code (PL)', monospace"],
    ["inherit", "'inherit', monospace"],
    ["Bob's Mono", "'Bob\\'s Mono', monospace"],
    ["3270\\", "'3270\\\\', monospace"],
    ["'Fira Code", "'Fira Code', monospace"],
    ["Bob's Mono, 'Fira Code'", "'Bob\\'s Mono', 'Fira Code', monospace"],
    ["3270   Nerd", "'3270 Nerd', monospace"],
    ["\\33 270 Nerd", "'\\33 270 Nerd', monospace"],
    ["Foo\\, Bar", "'Foo\\, Bar', monospace"],
  ])("quotes %s, which isn't valid CSS as it is", (value, expected) => {
    expect(family(value)).toBe(expected);
  });

  it.each([
    "-apple-system, monospace",
    "_Mono, monospace",
    "Größe Mono, monospace",
    "源ノ角ゴシック Code, monospace",
    "'My  Mono', monospace",
    `"3270, Nerd Font", monospace`,
    "'Bob\\'s Mono', monospace",
  ])("leaves %s as it is", (value) => {
    expect(family(value)).toBe(value);
  });

  it("survives a theme that lacks the field", () => {
    expect(terminalFontStack(undefined)).toMatch(/^monospace, /);
    expect(withFlagEmojiFallback(undefined)).toBe('"Twemoji Country Flags", system-ui');
  });

  it.each(["\\aaaaaa", "\\a ", "a ", "a-", "\"a", "'\\", "a\u00a0", "a\u3000"])("is quick on many repeats of %j", (part) => {
    const start = performance.now();
    family(`${part.repeat(5000)}!`);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("drops empty entries", () => {
    expect(family("")).toBe("monospace");
    expect(family("Fira Code,, monospace,")).toBe("Fira Code, monospace");
  });
});
