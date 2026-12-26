// @vitest-environment jsdom
import { afterEach, describe, expect, test } from "vitest";
import { loadPlugin, unloadPlugin } from "./runtime";
import type { PluginManifest } from "./api";
import { createWindowScope, disposeWindowScope, interactionWindow } from "@/stores/workspaceWindowScope";

const manifest: PluginManifest = { id: "keys", name: "keys", version: "1", permissions: ["omni-commands"] };
const ran: (string | undefined)[] = [];
const frames: HTMLIFrameElement[] = [];

function openWindow(id: string) {
  const frame = document.body.appendChild(document.createElement("iframe"));
  frames.push(frame);
  return createWindowScope(id, frame.contentDocument!);
}

function load() {
  loadPlugin(manifest, (api) => {
    api.omni.register({ id: "cmd", label: "Cmd", icon: "x", keybinding: "ctrl+k", execute: () => { ran.push(interactionWindow()?.id); } });
  }, true, false);
}

function pressCtrlK(doc: Document) {
  doc.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
}

afterEach(() => {
  unloadPlugin("keys");
  for (const id of ["before", "after"]) disposeWindowScope(id);
  for (const frame of frames.splice(0)) frame.remove();
  ran.length = 0;
});

describe("plugin keybindings in workspace windows", () => {
  test("a window open before the first binding hears it and runs the command there", () => {
    const scope = openWindow("before");
    load();
    pressCtrlK(scope.document);
    pressCtrlK(document);
    expect(ran).toEqual(["before", undefined]);
  });

  test("a window opened later hears it, and stops once it closes", () => {
    load();
    const scope = openWindow("after");
    pressCtrlK(scope.document);
    expect(ran).toEqual(["after"]);
    disposeWindowScope("after");
    pressCtrlK(scope.document);
    expect(ran).toEqual(["after"]);
  });
});
