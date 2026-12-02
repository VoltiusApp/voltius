#!/usr/bin/env node
// Fails when clippy reports anything in the database code, tests included.
//
//   cargo clippy --workspace --all-targets --message-format=json | node scripts/check-database-clippy.mjs
//
// ci.yml runs clippy with `-D warnings` on Linux. The database workflow runs on
// Windows, where code for other platforms is dead and warns, so `-D warnings`
// would fail there for reasons unrelated to the database. This keeps the same
// strictness for src-tauri/src/database only.

import { createInterface } from "node:readline";

const DATABASE_CODE = "src-tauri/src/database/";

const findings = new Set();
let finished = false;

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.startsWith("{")) continue;
  const entry = JSON.parse(line);
  if (entry.reason === "build-finished") finished = entry.success;
  if (entry.reason !== "compiler-message") continue;
  const inDatabase = entry.message.spans.some((span) =>
    span.file_name.replaceAll("\\", "/").startsWith(DATABASE_CODE),
  );
  // --all-targets checks shared code once per target; the set drops the repeats.
  if (inDatabase) findings.add(entry.message.rendered);
}

for (const finding of findings) console.error(finding);
// Without this, a clippy run that never started would look like a clean one.
if (!finished) console.error("clippy did not finish; its result cannot be trusted.");
if (findings.size) console.error(`${findings.size} clippy finding(s) in ${DATABASE_CODE}`);
if (!finished || findings.size) process.exit(1);
console.log(`No clippy findings in ${DATABASE_CODE}`);
