import { expect, test } from "vitest";
import { buildSnapshot, isSnapshotable } from "./workspaceSnapshotCore.ts";

test("a local command tab (local sftp) is never restored as a plain shell", () => {
  const session = {
    id: "sftp1", type: "local", connectionId: "local", connectionName: "sftp_prod",
    localShell: "/usr/bin/sftp", localCommand: "/usr/bin/sftp", localArgs: ["prod"],
  };
  expect(isSnapshotable(session)).toBe(false);
  const snap = buildSnapshot({
    sessions: [
      session,
      { id: "s1", type: "local", connectionId: "local", connectionName: "zsh", localShell: "/bin/zsh" },
    ],
    cwds: {},
    layout: { splitTabs: [], activeSplitTabId: null, splitTabActive: false, titlebarOrder: ["session:sftp1", "session:s1"] },
    activeSessionId: "sftp1",
  });
  expect(snap.sessions.map((s) => s.id)).toEqual(["s1"]);
  expect(snap.activeSessionId).toBeNull();
});
