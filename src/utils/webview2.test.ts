// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { blockBrowserKeys } from "./webview2";

let seen = 0;
let off = () => {};
const target = document.body.appendChild(document.createElement("textarea"));
target.addEventListener("keydown", (e) => { seen++; e.stopPropagation(); });

beforeEach(() => {
  seen = 0;
  off = blockBrowserKeys(document);
});
afterEach(() => off());

const press = (init: KeyboardEventInit) => {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event.defaultPrevented;
};

test.each([
  ["Ctrl+R", { key: "r", keyCode: 82, ctrlKey: true }],
  ["Ctrl+Shift+R", { key: "R", keyCode: 82, ctrlKey: true, shiftKey: true }],
  ["Ctrl+R on a Cyrillic layout", { key: "к", keyCode: 82, ctrlKey: true }],
  ["F5", { key: "F5", keyCode: 116 }],
  ["Ctrl+F5", { key: "F5", keyCode: 116, ctrlKey: true }],
  ["the keyboard's refresh key", { key: "BrowserRefresh", keyCode: 168 }],
  ["Ctrl+P", { key: "p", keyCode: 80, ctrlKey: true }],
])("%s does nothing in the webview and still reaches the focused view", (_, init) => {
  expect(press(init)).toBe(true);
  expect(seen).toBe(1);
});

test.each([
  ["typing r", { key: "r", keyCode: 82 }],
  ["AltGr+R", { key: "®", keyCode: 82, ctrlKey: true, altKey: true }],
  ["Ctrl+C", { key: "c", keyCode: 67, ctrlKey: true }],
])("%s is left alone", (_, init) => {
  expect(press(init)).toBe(false);
});
