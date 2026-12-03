// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AuthPromptEvent } from "@/services/authPrompt";
import type { Connection } from "@/types";

const listeners = new Map<string, (e: { payload: unknown }) => void>();

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, cb: (e: { payload: unknown }) => void) => {
    listeners.set(name, cb);
    return Promise.resolve(() => listeners.delete(name));
  }),
}));
vi.mock("@/lib/invoke", () => ({
  invoke: vi.fn((cmd: string) => (cmd === "docker_discover_databases" ? new Promise(() => {}) : Promise.resolve(null))),
}));
vi.mock("@/services/sftpTarget", () => ({
  prepareSshDial: vi.fn(async () => [{ username: "root" }, [], {}]),
}));
vi.mock("@/services/vault", () => ({ getSecret: vi.fn(async () => null) }));

import { invoke } from "@/lib/invoke";
import { useConnectionStore } from "@/stores/connectionStore";
import { closeDatabaseDiscovery, openDatabaseDiscovery } from "@/stores/databaseDiscoveryStore";
import { DatabaseDiscoveryDialog } from "./DatabaseDiscoveryDialog";

const source = { id: "c1", name: "box", host: "box.example", port: 22, username: "root", vault_id: "personal" } as Connection;

const question = (): AuthPromptEvent => ({
  session_id: "",
  hop: { host: "box.example", port: 22, jump_index: null },
  name: "",
  instruction: "",
  prompts: [{ text: "Verification code:", echo: false, kind: "code" }],
});

async function asked(): Promise<string> {
  render(<DatabaseDiscoveryDialog />);
  const prefix = "ssh-auth-prompt-";
  await waitFor(() => expect([...listeners.keys()].some((k) => k.startsWith(prefix))).toBe(true));
  const [name, fire] = [...listeners].find(([k]) => k.startsWith(prefix))!;
  await act(async () => fire({ payload: question() }));
  await screen.findByLabelText("Verification code:");
  return name.slice(prefix.length);
}

beforeEach(() => {
  listeners.clear();
  vi.mocked(invoke).mockClear();
  useConnectionStore.setState({ connections: [source] });
  openDatabaseDiscovery(source.id);
});

afterEach(() => {
  cleanup();
  closeDatabaseDiscovery();
});

describe("discovery sign-in questions", () => {
  test("the host's question shows in the dialog and its cancel refuses it", async () => {
    const id = await asked();

    expect(screen.getByText("terminal.overlay.authQuestion.title")).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith("docker_discover_databases", expect.objectContaining({ discoveryId: id }));
    const cancels = screen.getAllByRole("button", { name: "common.action.cancel" });
    fireEvent.click(cancels[0]);

    expect(invoke).toHaveBeenCalledWith("auth_prompt_answer", { sessionId: id, answers: null });
    await waitFor(() => expect(screen.queryByLabelText("Verification code:")).toBeNull());
  });

  test("closing the dialog cancels the discovery and refuses its question", async () => {
    const id = await asked();

    act(() => closeDatabaseDiscovery());

    expect(invoke).toHaveBeenCalledWith("docker_discover_cancel", { discoveryId: id });
    expect(invoke).toHaveBeenCalledWith("auth_prompt_cancel", { sessionId: id });
  });
});

describe("installed databases", () => {
  test("a native row shows where it is installed and no rootless hint", async () => {
    const row = {
      id: "native:mariadb:127.0.0.1:3306:app", kind: "native", container: null, image: null, runtime: null, rootless: false,
      process: "mariadbd", engine: "mariadb", tlsMode: "disable", label: null,
      target: { host: "127.0.0.1", port: 3306, via: "native", network: null },
      database: "app", username: null, password: null, passwordFile: null,
    };
    vi.mocked(invoke).mockImplementation(async (cmd: string) => (cmd === "docker_discover_databases" ? { found: [row], containerError: null } : null) as never);
    render(<DatabaseDiscoveryDialog />);
    await screen.findByText("database.discover.native");
    expect(screen.queryByText("database.discover.rootless")).toBeNull();
    expect(screen.queryByText("database.discover.containersSkipped")).toBeNull();
    expect(document.querySelector('[data-discovery-row="native:mariadb:127.0.0.1:3306:app"]')).not.toBeNull();
  });

  test("a container error next to installed rows is shown, not dropped", async () => {
    const row = {
      id: "native:mariadb:127.0.0.1:3306:app", kind: "native", container: null, image: null, runtime: null, rootless: false,
      process: "mariadbd", engine: "mariadb", tlsMode: "disable", label: null,
      target: { host: "127.0.0.1", port: 3306, via: "native", network: null },
      database: "app", username: null, password: null, passwordFile: null,
    };
    vi.mocked(invoke).mockImplementation(async (cmd: string) =>
      (cmd === "docker_discover_databases" ? { found: [row], containerError: "docker_permission_denied" } : null) as never);
    render(<DatabaseDiscoveryDialog />);
    await screen.findByText("database.discover.containersSkipped");
    expect(document.querySelector('[data-discovery-row="native:mariadb:127.0.0.1:3306:app"]')).not.toBeNull();
  });
});

