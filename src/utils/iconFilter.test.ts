import { connectionIconKey, filterIconOptions } from "./iconOptions.ts";

// Repo convention: no node:test/node:assert imports (untyped under the build tsc) — a local
// assert helper + bare-block assertions, run via `node --experimental-strip-types --test`.
import { test } from "vitest";

test("iconFilter", async () => {
function assert(cond: boolean, msg: string): void {
  if (!cond) { console.error(`FAIL ${msg}`); throw new Error(msg); }
}

assert(filterIconOptions("").length > 5, "empty query returns all options");
assert(filterIconOptions("UBUN").some((o) => o.id === "ubuntu"), "matches by label case-insensitively");
assert(filterIconOptions("postgresql").some((o) => o.id === "postgresql"), "matches by id");
assert(filterIconOptions("Monitoring").every((o) => o.group === "Monitoring") && filterIconOptions("Monitoring").length > 0, "matches by group name");
assert(filterIconOptions("zzzznotadistro").length === 0, "no match returns empty");
assert(filterIconOptions("   ").length === filterIconOptions("").length, "whitespace-only behaves like empty");
assert(filterIconOptions("vnc").length === 0, "host-type icons stay out of the picker");
assert(filterIconOptions("rdp").length === 0, "the RDP host-type icon stays out of the picker");
assert(connectionIconKey({ connection_type: "vnc" }) === "vnc", "VNC hosts fall back to the host-type icon");
assert(connectionIconKey({ connection_type: "rdp" }) === "rdp", "RDP hosts fall back to the host-type icon");
assert(connectionIconKey({ connection_type: "vnc", icon: "debian" }) === "debian", "a picked icon wins over the host-type icon");
assert(connectionIconKey({ connection_type: "database", database: { engine: "postgres" } }) === "postgresql", "database hosts fall back to the engine logo");
});
