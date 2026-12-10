import { describe, it, expect } from "vitest";
import { acceptsTerminalInput, isRunnableSession, isTerminalSession } from "./sessionType";

describe("acceptsTerminalInput", () => {
  it("is true for terminals and false for multiplayer views, web pages, databases and remote desktops", () => {
    expect(acceptsTerminalInput({ type: "ssh" })).toBe(true);
    expect(acceptsTerminalInput({ type: "local" })).toBe(true);
    expect(acceptsTerminalInput({ type: "serial" })).toBe(true);
    expect(acceptsTerminalInput({ type: "multiplayer" })).toBe(false);
    expect(acceptsTerminalInput({ type: "web" })).toBe(false);
    expect(acceptsTerminalInput({ type: "database" })).toBe(false);
    expect(acceptsTerminalInput({ type: "desktop" })).toBe(false);
  });
});

describe("isTerminalSession", () => {
  it("is false only for tabs that show their own pane", () => {
    for (const type of ["ssh", "local", "serial", "multiplayer"] as const) expect(isTerminalSession({ type })).toBe(true);
    for (const type of ["web", "database", "desktop"] as const) expect(isTerminalSession({ type })).toBe(false);
  });
});

describe("isRunnableSession", () => {
  it("needs a connected session that takes terminal input", () => {
    expect(isRunnableSession({ type: "ssh", status: "connected" })).toBe(true);
    expect(isRunnableSession({ type: "ssh", status: "connecting" })).toBe(false);
    expect(isRunnableSession({ type: "web", status: "connected" })).toBe(false);
    expect(isRunnableSession({ type: "desktop", status: "connected" })).toBe(false);
  });
});
