// Vitest strips CSS imports (even ?raw) and the project has no Node types: read the file via a loose import.
const { readFileSync } = (await import(/* @vite-ignore */ "node:" + "fs")) as {
  readFileSync: (file: URL, encoding: "utf8") => string;
};

/** Reads a repository file by its root-relative path, e.g. `/src/styles/globals.css`. */
export const readSource = (path: string) => readFileSync(new URL(`../..${path}`, import.meta.url), "utf8");
