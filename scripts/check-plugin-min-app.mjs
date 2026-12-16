#!/usr/bin/env node
// A catalogue entry never installs on an app below its minAppVersion, so the release must not be older.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { FIRST_PARTY_PLUGIN_IDS, isCliEntryPoint, readAppVersion, readManifest } from "./build-plugins.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const parts = (v) => v.replace(/^v/i, "").split("-")[0].split(".").map((n) => Number(n) || 0);

export function isOlder(a, b) {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  }
  return false;
}

export function pluginsAheadOfApp(appVersion, manifests) {
  return manifests.filter((m) => m.minAppVersion && isOlder(appVersion, m.minAppVersion));
}

if (isCliEntryPoint(import.meta.filename, process.argv[1])) {
  const appVersion = readAppVersion();
  const manifests = FIRST_PARTY_PLUGIN_IDS.map((id) => readManifest(path.join(ROOT, "src/plugins", id)));
  const ahead = pluginsAheadOfApp(appVersion, manifests);
  if (ahead.length) {
    for (const m of ahead) console.error(`${m.id}: minAppVersion ${m.minAppVersion} is above the app version ${appVersion}`);
    process.exit(1);
  }
  console.log(`check-plugin-min-app: all ${manifests.length} plugins run on ${appVersion}.`);
}
