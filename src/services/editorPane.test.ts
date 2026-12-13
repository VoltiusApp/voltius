// @vitest-environment jsdom
import { beforeEach, expect, test } from "vitest";
import { getPaneSessionIds, useLayoutStore } from "@/stores/layoutStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useEditorStore } from "@/stores/editorStore";
import type { TerminalSession } from "@/types";
import { openInEditorPane } from "./editorPane";

const terminal: TerminalSession = { id: "term", connectionId: "web1", connectionName: "web1", status: "connected", type: "ssh" };
const file = (path: string) => ({ sftpId: "s1", path, hostLabel: "web1" });
const editors = () => useSessionStore.getState().sessions.filter((s) => s.type === "editor");

beforeEach(() => {
  useLayoutStore.setState({ splitTabs: [], titlebarOrder: [], pinnedKeys: [], root: null, activeSplitTabId: null, splitTabActive: false });
  useEditorStore.setState({ tabs: [], activeTabId: null, paneActive: {} });
  useSessionStore.setState({ sessions: [terminal], activeSessionId: "term" });
});

test("the first file splits an editor pane off to the right of its terminal and focuses it", () => {
  openInEditorPane("term", file("/etc/hosts"));
  const [editor] = editors();
  expect(editor).toMatchObject({ editorFor: "term", connectionId: "web1" });
  const { splitTabs, splitTabActive } = useLayoutStore.getState();
  expect(splitTabs).toHaveLength(1);
  expect(getPaneSessionIds(splitTabs[0].root)).toEqual(["term", editor.id]);
  expect(splitTabActive).toBe(true);
  expect(useSessionStore.getState().activeSessionId).toBe(editor.id);
  expect(useEditorStore.getState().tabs).toMatchObject([{ path: "/etc/hosts", pane: editor.id }]);
  expect(useEditorStore.getState().activeTabId).toBeNull();
});

test("later files open as tabs in the same pane", () => {
  openInEditorPane("term", file("/etc/hosts"));
  openInEditorPane("term", file("/etc/fstab"));
  expect(editors()).toHaveLength(1);
  expect(useLayoutStore.getState().splitTabs).toHaveLength(1);
  const pane = editors()[0].id;
  expect(useEditorStore.getState().tabs.map((t) => [t.kind === "file" && t.path, t.pane])).toEqual([["/etc/hosts", pane], ["/etc/fstab", pane]]);
  expect(useEditorStore.getState().paneActive[pane]).toBe(useEditorStore.getState().tabs[1].id);
});

test("does nothing for a terminal that is gone", () => {
  openInEditorPane("gone", file("/etc/hosts"));
  expect(editors()).toEqual([]);
  expect(useEditorStore.getState().tabs).toEqual([]);
});
