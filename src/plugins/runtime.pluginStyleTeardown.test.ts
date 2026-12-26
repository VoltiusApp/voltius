// @vitest-environment jsdom
import { describe, test, expect, afterEach } from "vitest";
import { loadPlugin, unloadPlugin, setPluginActive } from "./runtime";
import type { PluginManifest, PluginRegisterFn } from "./api";

function manifest(id: string): PluginManifest {
  return { id, name: id, version: "1", permissions: [] };
}

function styleTextFor(id: string): string | null {
  return document.getElementById(`voltius-plugin-style-${id}`)?.textContent ?? null;
}

afterEach(() => {
  for (const id of ["throwing", "toggled", "gone", "fresh", "off"]) {
    try {
      unloadPlugin(id);
    } catch {
      /* noop */
    }
  }
});

describe("plugin stylesheet teardown", () => {
  test("loadPlugin injects the stylesheet itself, before register() runs, while the plugin is active", () => {
    let seenByRegister: string | null = null;
    loadPlugin(manifest("fresh"), () => { seenByRegister = styleTextFor("fresh"); return undefined; }, true, false, ".t{color:red}");
    expect(seenByRegister).toBe(".t{color:red}");
    expect(styleTextFor("fresh")).toBe(".t{color:red}");
  });

  test("a disabled plugin never gets its stylesheet, but it is injected when the plugin is switched on", () => {
    let seenByRegister: string | null = "unset";
    loadPlugin(manifest("off"), () => { seenByRegister = styleTextFor("off"); return undefined; }, false, false, ".t{color:red}");
    expect(seenByRegister).toBeNull();
    expect(styleTextFor("off")).toBeNull();
    setPluginActive("off", true);
    expect(styleTextFor("off")).toBe(".t{color:red}");
  });

  test("a stylesheet injected before register() throws is removed by the rollback", () => {
    const register: PluginRegisterFn = () => {
      throw new Error("boom");
    };
    expect(() => loadPlugin(manifest("throwing"), register, true, false, ".t{color:red}")).toThrow(
      /boom/,
    );
    expect(styleTextFor("throwing")).toBeNull();
  });

  test("setPluginActive(false) removes the stylesheet and (true) re-injects it", () => {
    loadPlugin(manifest("toggled"), () => undefined, true, false, ".t{color:red}");
    expect(styleTextFor("toggled")).toBe(".t{color:red}");

    setPluginActive("toggled", false);
    expect(styleTextFor("toggled")).toBeNull();

    setPluginActive("toggled", true);
    expect(styleTextFor("toggled")).toBe(".t{color:red}");
  });

  test("unloadPlugin removes the stylesheet", () => {
    loadPlugin(manifest("gone"), () => undefined, true, false, ".t{color:red}");
    expect(styleTextFor("gone")).toBe(".t{color:red}");

    unloadPlugin("gone");
    expect(styleTextFor("gone")).toBeNull();
  });
});
