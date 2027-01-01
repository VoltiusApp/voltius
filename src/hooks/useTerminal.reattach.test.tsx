import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import {
  DISCONNECT_MODE_RESET, EXIT_ALTERNATE_SCREEN, FOCUS_AND_PASTE_RESET, TMUX_DISCONNECT_MODE_RESET, useTerminal, writeToSession,
} from "@/hooks/useTerminal";
import { onSshMuxMode, sshSendInput, type MuxModeEvent } from "@/services/ssh";
import { localReady, localSendInput, onLocalClosed, onLocalOutput } from "@/services/local";
import { useSessionStore } from "@/stores/sessionStore";
import { FakeTerminal } from "@/hooks/__fixtures__/fakeXterm";

vi.mock("@xterm/xterm", async () => ({ Terminal: (await import("@/hooks/__fixtures__/fakeXterm")).FakeTerminal }));
vi.mock("@xterm/addon-fit", async () => ({ FitAddon: (await import("@/hooks/__fixtures__/fakeXterm")).FakeFitAddon }));
vi.mock("@xterm/addon-webgl", async () => ({ WebglAddon: (await import("@/hooks/__fixtures__/fakeXterm")).FakeWebglAddon }));
vi.mock("@xterm/addon-search", async () => ({ SearchAddon: (await import("@/hooks/__fixtures__/fakeXterm")).FakeSearchAddon }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@/services/ssh", () => ({
  sshSendInput: vi.fn(), sshResize: vi.fn(),
  onSshOutput: vi.fn(async () => () => {}), onSshClosed: vi.fn(async () => () => {}), onSshCwd: vi.fn(async () => () => {}),
  onSshMuxMode: vi.fn(async () => () => {}), sshSetTerminalColors: vi.fn(async () => {}), sshSetOutputPaused: vi.fn(async () => {}),
}));
vi.mock("@/services/local", () => ({
  localSendInput: vi.fn(), localResize: vi.fn(), localReady: vi.fn(async () => {}),
  onLocalOutput: vi.fn(async () => () => {}), onLocalClosed: vi.fn(async () => () => {}),
  onLocalStartupSkipped: vi.fn(async () => () => {}),
}));
vi.mock("@/services/serial", () => ({
  serialWrite: vi.fn(), onSerialOutput: vi.fn(async () => () => {}), onSerialClosed: vi.fn(async () => () => {}),
}));
vi.mock("@/components/terminal/terminalClipboard", () => ({
  attachTerminalClipboard: () => ({ dispose() {} }),
}));

const releaseQueries = vi.hoisted(() => vi.fn());
vi.mock("@/components/terminal/terminalQueries", () => ({ suppressTerminalQueries: () => ({ dispose: releaseQueries }) }));
vi.mock("@/services/tmuxOnConnect", () => ({ isPlainSsh: () => false, tmuxOnConnect: vi.fn() }));

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

function Harness({ sessionId, sessionType = "local", inputGate }: { sessionId: string; sessionType?: "local" | "ssh" | "serial"; inputGate?: { current: () => boolean } }) {
  const { attach } = useTerminal({ sessionId, sessionType, inputGate });
  return <div data-testid="host" ref={attach} />;
}

describe("useTerminal re-attach on session change", () => {
  it("swaps the terminal element when the same mount switches sessions", () => {
    const { container, rerender } = render(<Harness sessionId="session-a" />);
    const host = container.querySelector("[data-testid=host]")!;
    const firstTerm = host.firstElementChild;
    expect(firstTerm).toBeTruthy();

    rerender(<Harness sessionId="session-b" />);

    const secondTerm = host.firstElementChild;
    expect(host.childElementCount).toBe(1);
    expect(secondTerm).not.toBe(firstTerm);
  });
});

describe("local startup gate", () => {
  it("acks readiness only once both output listeners are registered", async () => {
    vi.mocked(localReady).mockClear();
    let releaseOutput: (fn: () => void) => void;
    vi.mocked(onLocalOutput).mockReturnValueOnce(new Promise((r) => { releaseOutput = r; }));
    vi.mocked(onLocalClosed).mockResolvedValueOnce(() => {});

    render(<Harness sessionId="gated-session" />);
    await Promise.resolve();
    expect(localReady).not.toHaveBeenCalled();

    releaseOutput!(() => {});
    await vi.waitFor(() => expect(localReady).toHaveBeenCalledWith("gated-session"));
  });
});

describe("a shell that asks the terminal before it shows anything", () => {
  const onData = vi.spyOn(FakeTerminal.prototype, "onData");
  const mount = (sessionId: string, sessionType: "local" | "ssh", inputGate?: { current: () => boolean }) => {
    onData.mockClear();
    vi.mocked(localSendInput).mockClear();
    vi.mocked(sshSendInput).mockClear();
    render(<Harness sessionId={sessionId} sessionType={sessionType} inputGate={inputGate} />);
    return (onData.mock.calls as unknown as [(data: string) => void][])[0][0];
  };

  it("gets its answers while the tab is still connecting, but no typed input", async () => {
    const send = mount("asking-session", "local");
    send("a");
    send("\x1b[1;1R");
    send("\x1b[?1;2c");
    await vi.waitFor(() => expect(localSendInput).toHaveBeenCalledTimes(2));
    expect(vi.mocked(localSendInput).mock.calls.map(([, data]) => new TextDecoder().decode(data))).toEqual(["\x1b[1;1R", "\x1b[?1;2c"]);
  });

  it("gets its answers while a guest has control", async () => {
    mount("asking-shared-session", "local", { current: () => false })("\x1b[1;1R");
    await vi.waitFor(() => expect(localSendInput).toHaveBeenCalledTimes(1));
  });

  it("is not answered over SSH while the tab is connecting", async () => {
    mount("asking-ssh-session", "ssh")("\x1b[1;1R");
    await new Promise((done) => setTimeout(done));
    expect(sshSendInput).not.toHaveBeenCalled();
  });
});

describe("writeToSession", () => {
  it("sends the input and returns the viewport to the live prompt", async () => {
    const scroll = vi.spyOn(FakeTerminal.prototype, "scrollToBottom");
    render(<Harness sessionId="write-session" />);
    useSessionStore.setState({ sessions: [{ id: "write-session", connectionId: "local", connectionName: "w", status: "connected", type: "local" }] });
    scroll.mockClear();

    writeToSession("write-session", "\r");

    expect(scroll).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(localSendInput).toHaveBeenCalledWith("write-session", expect.anything()));
  });

  it("leaves the viewport alone when the input is dropped", () => {
    const scroll = vi.spyOn(FakeTerminal.prototype, "scrollToBottom");
    render(<Harness sessionId="offline-session" />);
    scroll.mockClear();

    writeToSession("offline-session", "\r");

    expect(scroll).not.toHaveBeenCalled();
  });

  const typeConnected = (sessionId: string) => {
    render(<Harness sessionId={sessionId} />);
    useSessionStore.setState({ sessions: [{ id: sessionId, connectionId: "local", connectionName: "w", status: "connected", type: "local" }] });
    writeToSession(sessionId, "\r");
  };

  it("keeps the viewport while terminal text is selected", () => {
    const scroll = vi.spyOn(FakeTerminal.prototype, "scrollToBottom");
    const selected = vi.spyOn(FakeTerminal.prototype, "hasSelection").mockReturnValue(true);
    typeConnected("xterm-selection-session");
    expect(scroll).not.toHaveBeenCalled();
    selected.mockRestore();
    scroll.mockRestore();
  });

  it("keeps the viewport while a native text selection is open", () => {
    const scroll = vi.spyOn(FakeTerminal.prototype, "scrollToBottom");
    const text = document.body.appendChild(document.createElement("p"));
    text.textContent = "selected output";
    document.getSelection()!.selectAllChildren(text);
    typeConnected("native-selection-session");
    expect(scroll).not.toHaveBeenCalled();
    document.getSelection()!.removeAllRanges();
    text.remove();
    scroll.mockRestore();
  });
});

describe("terminal mode reset on disconnect/reconnect", () => {
  const setStatus = (id: string, status: "connecting" | "connected" | "disconnected") => {
    useSessionStore.setState({
      sessions: [{ id, connectionId: "host-1", connectionName: "h", status, type: "ssh" }],
    });
  };

  const mountConnected = (id: string) => {
    const write = vi.spyOn(FakeTerminal.prototype, "write");
    render(<Harness sessionId={id} sessionType="ssh" />);
    setStatus(id, "connected");
    write.mockClear();
    return write;
  };

  it("resets transient TUI modes when leaving connected, but not on reconnect completion", () => {
    const write = mountConnected("reconnect-mouse");
    try {
      setStatus("reconnect-mouse", "connecting");
      expect(write).toHaveBeenCalledTimes(1);
      expect(write).toHaveBeenCalledWith(DISCONNECT_MODE_RESET);

      write.mockClear();
      // Completing reconnect must not reset again and clobber tmux/screen re-enabled modes.
      setStatus("reconnect-mouse", "connected");
      expect(write).not.toHaveBeenCalled();

      // Staying connected across unrelated store updates leaves active TUI mouse modes intact.
      useSessionStore.setState((s) => ({
        sessions: [...s.sessions, { id: "other-session", connectionId: "host-2", connectionName: "o", status: "connecting", type: "ssh" }],
      }));
      expect(write).not.toHaveBeenCalled();
    } finally {
      write.mockRestore();
    }
  });

  it("resets transient TUI modes once when a connected session drops to disconnected", () => {
    const write = mountConnected("drop-mouse");
    try {
      setStatus("drop-mouse", "disconnected");
      expect(write).toHaveBeenCalledTimes(1);
      expect(write).toHaveBeenCalledWith(DISCONNECT_MODE_RESET);

      write.mockClear();
      setStatus("drop-mouse", "connecting");
      expect(write).not.toHaveBeenCalled();
    } finally {
      write.mockRestore();
    }
  });

  it("keeps focus and paste modes for tmux control mode, and clears them if tmux is gone afterwards", () => {
    let muxMode!: (mode: MuxModeEvent) => void;
    vi.mocked(onSshMuxMode).mockImplementationOnce(async (_id, callback) => {
      muxMode = callback;
      return () => {};
    });
    const write = mountConnected("tmux-drop");
    try {
      muxMode({ control: true, tmux: "3.5a", fallback: null });
      setStatus("tmux-drop", "connecting");
      expect(write.mock.calls).toEqual([[TMUX_DISCONNECT_MODE_RESET]]);
      expect(TMUX_DISCONNECT_MODE_RESET).not.toMatch(/\?(1004|2004)/);

      write.mockClear();
      releaseQueries.mockClear();
      setStatus("tmux-drop", "connected");
      muxMode({ control: false, tmux: "", fallback: "none" });
      expect(write.mock.calls).toEqual([[FOCUS_AND_PASTE_RESET]]);
      expect(releaseQueries).toHaveBeenCalledTimes(1);
    } finally {
      write.mockRestore();
    }
  });

  it("also exits the alternate screen when a full-screen TUI disconnects", () => {
    const write = mountConnected("alt-screen-drop");
    const term = FakeTerminal.instances[FakeTerminal.instances.length - 1];
    term.buffer.active.type = "alternate";
    try {
      setStatus("alt-screen-drop", "connecting");
      expect(write).toHaveBeenCalledTimes(1);
      expect(write).toHaveBeenCalledWith(EXIT_ALTERNATE_SCREEN + DISCONNECT_MODE_RESET);
    } finally {
      write.mockRestore();
    }
  });
});
