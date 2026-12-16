#!/usr/bin/env node
// Writes src/services/import-export/fixtures/<tag>*.json for each release tag given,
// using that release's own exporter. See docs/import-export-compatibility.md.
//
//   pnpm gen:export-fixtures v0.43.0 v0.95.0
//   pnpm gen:export-fixtures --drop-unchanged $(git tag --list 'v*' --sort=v:refname)
//
// --drop-unchanged deletes a tag's files again when its plain exports are identical
// to the previous tag's, so only releases that changed the format keep a fixture.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const work = path.join(root, ".export-fixtures");
const out = path.join(root, "src/services/import-export/fixtures");
const args = process.argv.slice(2);
const dropUnchanged = args.includes("--drop-unchanged");
const tags = args.filter((arg) => arg !== "--drop-unchanged");
// The encrypted file differs on every run (random salt and nonce), so it doesn't count.
const PLAIN = ["", "-hosts"];
const fixture = (tag, suffix) => path.join(out, `${tag}${suffix}.json`);
const plainOf = (tag) => PLAIN.map((suffix) => (existsSync(fixture(tag, suffix)) ? readFileSync(fixture(tag, suffix), "utf8") : "")).join("\0");
if (tags.length === 0) {
  console.error("usage: pnpm gen:export-fixtures <tag> [<tag> ...]");
  process.exit(1);
}
const missing = tags.filter((tag) => spawnSync("git", ["rev-parse", "--verify", "--quiet", `${tag}^{commit}`], { cwd: root }).status !== 0);
if (missing.length > 0) {
  console.error(`not a tag or commit: ${missing.join(", ")}`);
  process.exit(1);
}

let previous = null;
try {
  for (const tag of tags) {
    const dir = path.join(work, tag);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    // Piped and extracted in place: no archive path for tar to misread (Git Bash's tar takes "C:" for a host).
    const archive = execFileSync("git", ["archive", "--format=tar", tag, "src"], { cwd: root, maxBuffer: 1 << 30 });
    execFileSync("tar", ["-xf", "-"], { cwd: dir, input: archive });

    // Keep the encrypted file when the export itself didn't change: it gets a new salt
    // and nonce on every run, which would rewrite it for nothing.
    const before = plainOf(tag);
    const encrypted = fixture(tag, "-encrypted");
    const keptEncrypted = existsSync(encrypted) ? readFileSync(encrypted) : null;
    execFileSync(process.execPath, [path.join(root, "node_modules/vitest/vitest.mjs"), "run", "--config", "scripts/export-fixtures/vitest.config.ts"], {
      cwd: root,
      stdio: "inherit",
      env: { ...process.env, EXPORT_FIXTURE_TAG: tag, EXPORT_FIXTURE_SRC: path.join(dir, "src"), EXPORT_FIXTURE_OUT: out },
    });
    const plain = plainOf(tag);
    if (keptEncrypted && plain === before) writeFileSync(encrypted, keptEncrypted);
    if (dropUnchanged && plain === previous) {
      for (const suffix of [...PLAIN, "-encrypted"]) rmSync(fixture(tag, suffix), { force: true });
      console.log(`${tag}: same export as the release before, no fixture`);
    } else {
      console.log(`wrote fixtures/${tag}*.json`);
    }
    previous = plain;
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
