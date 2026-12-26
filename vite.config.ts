import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import svgr from "vite-plugin-svgr";
import path from "path";
import { iconSubsets } from "./vite-plugin-icon-subsets.ts";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig(async () => ({
  plugins: [react(), svgr(), iconSubsets()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
      // Not part of the host's production import graph (plugin bundles resolve this
      // specifier at runtime via hostModules.ts, and vite.plugins.config.ts's
      // `external` keeps it out of built bundles) — but the dev server transforms any
      // file under root on direct request, independent of the module graph, and a
      // first-party plugin's TS source (e.g. src/plugins/gist-sync/SettingsPage.tsx)
      // is reachable that way. Without this, such a request 500s with an unresolved
      // "@voltius/ui" specifier and the client shows a full-screen error overlay.
      // Same target as tsconfig.json's `paths` and vitest.config.ts's alias.
      "@voltius/ui": path.resolve(import.meta.dirname, "./src/plugins/ui.ts"),
      "@voltius/tools": path.resolve(import.meta.dirname, "./src/plugins/toolSurface/index.ts"),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: (id) => {
          if (["@xterm/xterm", "@xterm/addon-fit", "@xterm/addon-webgl", "@xterm/addon-search"].some((pkg) => id.includes(`/node_modules/${pkg}/`))) return "xterm";
          if (["react", "react-dom"].some((pkg) => id.includes(`/node_modules/${pkg}/`))) return "react";
          const locale = /\/src\/i18n\/locales\/([a-zA-Z-]+)\//.exec(id)?.[1];
          if (locale && locale !== "en") return `locale-${locale}`;
        },
      },
    },
  },
  clearScreen: false,
  server: {
    port: parseInt(process.env.VITE_PORT ?? "1420"),
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // `target/` is the cargo build dir; watching it exhausts the inotify budget
      // (ENOSPC) and kills the dev server outright.
      ignored: ["**/src-tauri/**", "**/target/**", "**/.cargo-home/**", "**/.claude/**"],
    },
  },
}));
