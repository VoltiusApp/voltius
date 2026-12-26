// @vitest-environment jsdom
import { describe, expect, test } from "vitest";
import { useTerminalWindows, type TerminalWindow } from "./terminalWindowStore";

describe("rekeySession", () => {
  test("moves a session id in each window and its active session", () => {
    useTerminalWindows.setState({
      windows: [
        { id: "w1", sessionIds: ["s1", "s2"], activeSessionId: "s1" } as unknown as TerminalWindow,
        { id: "w2", sessionIds: ["s3"], activeSessionId: "s3" } as unknown as TerminalWindow,
      ],
    });
    useTerminalWindows.getState().rekeySession("s1", "fresh");
    const [w1, w2] = useTerminalWindows.getState().windows;
    expect(w1.sessionIds).toEqual(["fresh", "s2"]);
    expect(w1.activeSessionId).toBe("fresh");
    expect(w2.sessionIds).toEqual(["s3"]);
    expect(w2.activeSessionId).toBe("s3");
  });
});
