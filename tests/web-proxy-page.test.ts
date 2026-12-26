// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

const script = readFileSync(path.resolve(import.meta.dirname, "../src-tauri/src/web_proxy_page.js"), "utf8").trimEnd();

function proxiedPage(): JSDOM {
  const page = new JSDOM("", { url: "http://127.0.0.1:4000/", runScripts: "outside-only" });
  page.window.document.cookie = "vtother_session=secret";
  page.window.eval("window.cookieStore = { getAll: function () {} }");
  page.window.eval(`${script}("vtmine_");`);
  return page;
}

describe("web proxy page script", () => {
  it("shows and writes only this host's cookies", () => {
    const { window } = proxiedPage();
    window.document.cookie = "a=1; Secure; SameSite=None";
    expect(window.document.cookie).toBe("a=1");
  });

  it("leaves no way back to the shared jar on the page's own objects", () => {
    const { window } = proxiedPage();
    const native = "Object.getOwnPropertyDescriptor(Document.prototype, 'cookie').get.call(document)";
    expect(window.eval(native)).toBe("");
    expect(window.eval("delete document.cookie; document.cookie")).toBe("");
    expect(window.eval("delete Document.prototype.cookie; document.cookie")).toBe("");
    expect(window.eval("window.cookieStore")).toBeUndefined();
  });

  it("keeps filtering when the page replaces the built-ins it relies on", () => {
    const { window } = proxiedPage();
    const swapped = "Array.prototype.filter = function () { return this; }; String.prototype.indexOf = function () { return 0; };"
      + "Function.prototype.call = function () { return 'x'; }; document.cookie";
    expect(window.eval(swapped)).not.toContain("secret");
  });
});
