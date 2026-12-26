import { beforeEach, describe, expect, test, vi } from "vitest";
import shellFixture from "../../src-tauri/src/policy/fixtures/shell.json?raw";

const invoke = vi.fn();
vi.mock("@/lib/invoke", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

let local: typeof import("./local");

const bash = { name: "bash", path: "/bin/bash" };
const zsh = { name: "zsh", path: "/bin/zsh" };
const KEY = "appSettings.terminal.preferredShell";

const setPolicy = async (value: unknown) =>
  (await import("@/stores/policyStore")).usePolicyStore.setState({ machine: { policy: value === undefined ? {} : { [KEY]: value }, defaults: {} } });

beforeEach(async () => {
  vi.resetModules();
  local = await import("./local");
  await setPolicy(undefined);
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string) => (cmd === "local_list_shells" ? [bash, zsh] : undefined));
});

describe("shell policy", () => {
  test("pickShell matches the shared fixture", () => {
    const rows: { name: string; shells: [string, string][]; allowed: string[]; requested: string | null; expect: string | null }[] = JSON.parse(shellFixture);
    for (const r of rows) {
      const shells = r.shells.map(([name, path]) => ({ name, path }));
      expect(local.pickShell(shells, r.requested, r.allowed)?.path ?? null, r.name).toBe(r.expect);
    }
  });

  test("locked shell not installed falls back to system default", async () => {
    invoke.mockImplementation(async () => [bash]);
    await setPolicy("/usr/bin/fish");
    expect(await local.policyShell("/bin/bash")).toBeUndefined();
  });

  test("allowed matches by name", async () => {
    await setPolicy({ $range: { allowed: ["ZSH"] } });
    expect(local.allowedShells([bash, zsh])).toEqual([zsh]);
  });

  test("requested shell outside allowed is replaced", async () => {
    await setPolicy({ $range: { allowed: ["zsh"] } });
    expect(await local.policyShell("/bin/bash")).toBe("/bin/zsh");
  });

  test("requested shell inside allowed is unchanged", async () => {
    await setPolicy({ $range: { allowed: ["zsh", "bash"] } });
    expect(await local.policyShell("/bin/bash")).toBe("/bin/bash");
  });

  test("lock replaces any request", async () => {
    await setPolicy("/bin/zsh");
    expect(await local.policyShell(undefined)).toBe("/bin/zsh");
    expect(await local.policyShell("/bin/zsh")).toBe("/bin/zsh");
  });

  test("a name entry resolves to the detected path", async () => {
    await setPolicy("ZSH");
    expect(await local.policyShell(undefined)).toBe("/bin/zsh");
    expect(await local.policyShell("zsh")).toBe("/bin/zsh");
  });

  test("effectiveShell reports the shell that opens once detection is done", async () => {
    await setPolicy({ $range: { allowed: ["zsh"] } });
    expect(local.effectiveShell("/bin/bash")).toBe("/bin/bash");
    await local.listLocalShells();
    expect(local.effectiveShell("/bin/bash")).toBe("/bin/zsh");
    await setPolicy(undefined);
    expect(local.effectiveShell("/bin/bash")).toBe("/bin/bash");
  });

  test("no policy leaves the request alone", async () => {
    expect(await local.policyShell("/opt/x")).toBe("/opt/x");
    expect(await local.policyShell(undefined)).toBeUndefined();
  });

  test("localConnect spawns the policy shell", async () => {
    await setPolicy("zsh");
    await local.localConnect("s", { shell: "/bin/bash" });
    expect(invoke).toHaveBeenCalledWith("local_connect", expect.objectContaining({ shell: "/bin/zsh" }));
  });

  test("localConnect rejects a command program that is a shell the policy forbids", async () => {
    await setPolicy({ $range: { allowed: ["zsh"] } });
    await expect(local.localConnect("s", { shell: "/bin/bash", shellIntegration: false, args: ["-c", "id"] }))
      .rejects.toThrow(/not allowed by the shell policy/);
    await expect(local.localConnect("s", { shell: "/bin/sh", shellIntegration: false, args: ["-c", "id"] }))
      .rejects.toThrow(/not allowed by the shell policy/);
    await expect(local.localConnect("s", { shell: "powershell.exe", shellIntegration: false, args: ["-c", "id"] }))
      .rejects.toThrow(/not allowed by the shell policy/);
    expect(invoke).not.toHaveBeenCalledWith("local_connect", expect.anything());
  });

  test("localConnect allows a shell whose detected entry the policy allows, via its bare cmd.exe name", async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === "local_list_shells"
      ? [{ name: "Command Prompt", path: "C:\\Windows\\System32\\cmd.exe" }] : undefined));
    await setPolicy({ $range: { allowed: ["Command Prompt"] } });
    await local.localConnect("s", { shell: "cmd.exe", shellIntegration: false, args: ["/c", "echo hi"] });
    expect(invoke).toHaveBeenCalledWith("local_connect", expect.objectContaining({
      shell: "cmd.exe", args: ["/c", "echo hi"],
    }));
  });

  test("localConnect rejects a detected login shell whose name is not a built-in shell name", async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === "local_list_shells"
      ? [{ name: "Yash", path: "/usr/bin/yash" }, { name: "zsh", path: "/bin/zsh" }] : undefined));
    await setPolicy({ $range: { allowed: ["zsh"] } });
    await expect(local.localConnect("s", { shell: "/usr/bin/yash", shellIntegration: false, args: ["-c", "id"] }))
      .rejects.toThrow(/not allowed by the shell policy/);
  });

  test("localConnect rejects a detected WSL and distinguishes Git Bash from another bash", async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === "local_list_shells" ? [
      { name: "PowerShell 7+", path: "C:\\Program Files\\PowerShell\\7\\pwsh.exe" },
      { name: "Git Bash", path: "C:\\Program Files\\Git\\bin\\bash.exe" },
      { name: "Cygwin", path: "C:\\cygwin64\\bin\\bash.exe" },
      { name: "WSL", path: "C:\\Windows\\System32\\wsl.exe" },
    ] : undefined));
    await setPolicy({ $range: { allowed: ["PowerShell 7+", "Git Bash"] } });
    await expect(local.localConnect("s", { shell: "C:\\Windows\\System32\\wsl.exe", shellIntegration: false, args: ["-c", "id"] }))
      .rejects.toThrow(/not allowed by the shell policy/);
    await expect(local.localConnect("s", { shell: "C:\\cygwin64\\bin\\bash.exe", shellIntegration: false, args: ["-c", "id"] }))
      .rejects.toThrow(/not allowed by the shell policy/);
    await local.localConnect("s", { shell: "C:\\Program Files\\Git\\bin\\bash.exe", shellIntegration: false, args: ["-c", "id"] });
    expect(invoke).toHaveBeenCalledWith("local_connect", expect.objectContaining({
      shell: "C:\\Program Files\\Git\\bin\\bash.exe",
    }));
  });

  test("localConnect rejects a bare wsl program under a restrictive policy", async () => {
    await setPolicy({ $range: { allowed: ["zsh"] } });
    await expect(local.localConnect("s", { shell: "wsl.exe", shellIntegration: false, args: ["-d", "Ubuntu"] }))
      .rejects.toThrow(/not allowed by the shell policy/);
  });

  test("localConnect allows a non-shell command program under the shell policy", async () => {
    await setPolicy({ $range: { allowed: ["zsh"] } });
    await local.localConnect("s", { shell: "/usr/bin/sftp", shellIntegration: false, args: ["host"] });
    expect(invoke).toHaveBeenCalledWith("local_connect", expect.objectContaining({
      shell: "/usr/bin/sftp", args: ["host"],
    }));
  });

  test("detection is memoized", async () => {
    await local.listLocalShells();
    await local.listLocalShells();
    expect(invoke.mock.calls.filter(([c]) => c === "local_list_shells").length).toBe(1);
  });

  test("a rejected detection is not memoized", async () => {
    invoke.mockImplementationOnce(async () => {
      throw new Error("boom");
    });
    await expect(local.listLocalShells()).rejects.toThrow("boom");
    expect(await local.listLocalShells()).toEqual([bash, zsh]);
  });

  test("refresh refetches, concurrent calls share one fetch", async () => {
    await local.listLocalShells();
    const [a, b] = [local.listLocalShells(true), local.listLocalShells(true)];
    await Promise.all([a, b]);
    expect(invoke.mock.calls.filter(([c]) => c === "local_list_shells").length).toBe(2);
  });
});
