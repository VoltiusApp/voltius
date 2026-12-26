// Chromium/WebView2 on Windows can't render country flag emoji natively
// (regional indicator pairs show as letter codes, e.g. "DE" for 🇩🇪).
// `country-flag-emoji-polyfill` (wired up in app/main.tsx) registers a
// "Twemoji Country Flags" @font-face scoped to just those codepoints via
// unicode-range, but only browsers/fonts that actually need it will use it.
const FLAG_EMOJI_FAMILY = '"Twemoji Country Flags"';

const QUOTED = String.raw`"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'`;
/** A comma inside quotes belongs to the name, but the apostrophe in `Bob's Mono` opens no quotes. */
const LIST_ENTRY = new RegExp(String.raw`\s*(?:(?:${QUOTED})\s*(?=,|$)|(?:\\.|[^,])+)`, "g");
const IDENTIFIER = String.raw`(?:--|-?[a-z_\x80-\uffff])[\w\x80-\uffff-]*`;
/** CSS-wide keywords are never a font name unless quoted. The gaps list CSS's own whitespace: `\s`
 *  also matches U+00A0, a letter to CSS and to IDENTIFIER, and backtracking would double with each one. */
const VALID_NAME = new RegExp(
  `^(?:${QUOTED}|(?!(?:inherit|initial|unset|revert|revert-layer|default)$)${IDENTIFIER}(?:[ \\t\\r\\n\\f]+${IDENTIFIER})*)$`,
  "i",
);

export const stripQuotes = (name: string): string => name.replace(/^['"]|['"]$/g, "");

/** CSS escapes keep their meaning inside quotes; only a stray quote or a final backslash is escaped. */
export const quoteFamily = (name: string): string =>
  `'${name.replace(/(\\.)|[\\']/g, (char, escape?: string) => escape ?? `\\${char}`)}'`;

/** One name that isn't valid CSS, such as an unquoted `3270 Nerd Font`, voids the whole list,
 *  and a canvas then draws in 10px sans-serif. Quoted, it names the font the user meant.
 *  Imported and plugin themes may lack the field. */
function validFamilies(fontFamily: string | undefined): string[] {
  return (fontFamily?.match(LIST_ENTRY) ?? [])
    .map((entry) => entry.trim())
    .filter((name) => name !== "")
    .map((name) => (VALID_NAME.test(name) ? name : quoteFamily(stripQuotes(name).replace(/\s+/g, " "))));
}

export function withFlagEmojiFallback(fontFamily: string | undefined): string {
  const entries = validFamilies(fontFamily);
  return [FLAG_EMOJI_FAMILY, ...(entries.length > 0 ? entries : ["system-ui"])].join(", ");
}

// https://drafts.csswg.org/css-fonts/#generic-family-value
const GENERIC_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "math",
  "emoji",
  "fangsong",
]);

/** The bundled Nerd Fonts icon face. Declared in `globals.css`, where a
 *  `unicode-range` confines it to the codepoints Nerd Fonts maps glyphs onto —
 *  the BMP and supplementary Private Use Areas, plus the handful of symbol
 *  characters (power glyphs, the IEC power trigram, heart, zap, brackets) every
 *  patched font ships outside the PUA proper. Keep the two in sync (#235). */
const NERD_FONT_SYMBOLS_FAMILY = '"Nerd Font Symbols"';

/** A quoted entry is a family *name*, never the generic keyword of the same
 *  spelling, so `'monospace'` deliberately does not match. */
function genericFamilyIndex(entries: string[]): number {
  return entries.findIndex((entry) =>
    GENERIC_FAMILIES.has(entry.toLowerCase()),
  );
}

/** xterm sizes the cell from the stack's first loaded face, and WebKit ignores `unicode-range`
 *  there, so the glyph-only fallback faces must come after the always-resolving generic. */
export function terminalFontStack(fontFamily: string | undefined): string {
  const entries = validFamilies(fontFamily);
  let genericIndex = genericFamilyIndex(entries);
  if (genericIndex === -1) {
    entries.push("monospace");
    genericIndex = entries.length - 1;
  }
  entries.splice(genericIndex + 1, 0, NERD_FONT_SYMBOLS_FAMILY, FLAG_EMOJI_FAMILY);
  return entries.join(", ");
}
