import type { PluginManifest, PluginRegisterFn } from "@/plugins/api";
import manifestJson from "./manifest.json";
import "./voltius.css";

export const manifest = manifestJson as PluginManifest;

// A stylesheet-only plugin: everything it does is in voltius.css, which the app injects while the
// plugin is enabled and removes when it is turned off.
export const register: PluginRegisterFn = () => {};
