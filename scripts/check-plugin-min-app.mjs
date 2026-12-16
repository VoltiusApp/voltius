#!/usr/bin/env node
// Refuses a release whose bundled plugins ask for an app newer than the one being released.
//
// A catalogue entry only installs on apps at or above its `minAppVersion`. When a plugin raises it to "the
// release that ships X" and that release then comes out under a lower number, the entry waits for a version
// that does not exist. Run on the version being tagged, it fails before the tag exists.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FIRST_PARTY_PLUGIN_IDS, isCliEntryPoint } from "./build-plugins.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const parts = (v) => v.replace(/^v/i, "").split("-")[0].split(".").map((n) => Number(n) || 0);

export function isOlder(a, b) {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  }
  return false;
}

/** Plugins whose `minAppVersion` is above `appVersion`. */
export function pluginsAheadOfApp(appVersion, manifests) {
  return manifests.filter((m) => m.minAppVersion && isOlder(appVersion, m.minAppVersion));
}

if (isCliEntryPoint(import.meta.filename, process.argv[1])) {
  const appVersion = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
  const manifests = FIRST_PARTY_PLUGIN_IDS.map((id) =>
    JSON.parse(readFileSync(path.join(ROOT, "src/plugins", id, "manifest.json"), "utf8")),
  );
  const ahead = pluginsAheadOfApp(appVersion, manifests);
  if (ahead.length) {
    for (const m of ahead) console.error(`${m.id}: minAppVersion ${m.minAppVersion} is above the app version ${appVersion}`);
    process.exit(1);
  }
  console.log(`check-plugin-min-app: all ${manifests.length} plugins run on ${appVersion}.`);
}
