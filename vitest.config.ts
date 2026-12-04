import { defineConfig } from "vitest/config";
import path from "path";
import svgr from "vite-plugin-svgr";
import { iconSubsets } from "./vite-plugin-icon-subsets.ts";

export default defineConfig({
  // Resolve the virtual icon subsets imported by ui.ts transitively via src/utils/icons.ts
  plugins: [svgr(), iconSubsets()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
      // First-party plugin source imports this as a bare specifier (resolved to a
      // host module at runtime via hostModules.ts); map it to the real module here
      // so first-party plugin unit tests can import it directly, same shared React.
      "@voltius/ui": path.resolve(import.meta.dirname, "./src/plugins/ui.ts"),
      "@voltius/tools": path.resolve(import.meta.dirname, "./src/plugins/toolSurface/index.ts"),
    },
  },
  test: {
    // Per-file isolation (vitest default `isolate: true`) is load-bearing: several team
    // tests mock module singletons (teamVaultSync `_teamKeyCache`, zustand stores/persist,
    // `navigator.onLine`) and rely on a fresh module registry + globals per file. Do not
    // disable isolation without giving those tests explicit cross-file resets.
    // Node 25+'s own `localStorage` global shadows jsdom's and is unusable without --localstorage-file.
    execArgv: ["--no-experimental-webstorage"],
    setupFiles: ["./vitest.setup.ts"],
    // jsdom setup dominates suite time; a .ts test that needs a DOM opts in with `// @vitest-environment jsdom`.
    projects: [
      {
        extends: true,
        test: { name: "dom", environment: "jsdom", include: ["src/**/*.{test,spec}.tsx"] },
      },
      {
        extends: true,
        test: { name: "node", environment: "node", include: ["src/**/*.{test,spec}.ts", "tests/**/*.{test,spec}.ts"] },
      },
    ],
  },
});
