import { defineConfig } from "vitest/config";
import path from "path";
import svgr from "vite-plugin-svgr";
import { iconSubsets } from "../../vite-plugin-icon-subsets.ts";

// `@` is a release's extracted `src/`; the rest mirrors the root config in case its exporter pulls in UI modules.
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
