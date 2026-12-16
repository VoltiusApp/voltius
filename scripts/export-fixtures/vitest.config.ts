import { defineConfig } from "vitest/config";
import path from "path";
import svgr from "vite-plugin-svgr";
import { iconSubsets } from "../../vite-plugin-icon-subsets.ts";

// Points `@` at a released build's extracted `src/` (see generate.mjs), so the
// spec below runs that release's exporter with today's tooling. The rest mirrors
// the root vitest.config.ts, in case a release's exporter pulls in UI modules.
const releaseSrc = process.env.EXPORT_FIXTURE_SRC;
if (!releaseSrc) throw new Error("EXPORT_FIXTURE_SRC is not set; run scripts/export-fixtures/generate.mjs");
const src = path.resolve(releaseSrc);

export default defineConfig({
  plugins: [svgr(), iconSubsets()],
  resolve: {
    alias: {
      "@": src,
      "@voltius/ui": path.join(src, "plugins/ui.ts"),
      "@voltius/tools": path.join(src, "plugins/toolSurface/index.ts"),
    },
  },
  test: {
    execArgv: ["--no-experimental-webstorage"],
    setupFiles: [path.resolve(import.meta.dirname, "../../vitest.setup.ts")],
    dir: import.meta.dirname,
    include: ["generate.spec.ts"],
  },
});
