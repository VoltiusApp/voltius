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
  dialAsLastHop: vi.fn(async () => ({ jumpHosts: [], proxy: null, knock: null, legacyAlgorithms: false })),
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

    expect(invoke).toHaveBeenCalledWith("connect_cancel", { id });
    expect(invoke).toHaveBeenCalledWith("auth_prompt_cancel", { sessionId: id });
  });
});

describe("installed databases", () => {
  const nativeRow = (over: Record<string, unknown> = {}) => ({
    id: "native:mariadb:127.0.0.1:3306", kind: "native", container: null, image: null, runtime: null, rootless: false,
    process: "mariadbd", engine: "mariadb", tlsMode: "disable", label: null,
    target: { host: "127.0.0.1", port: 3306, via: "native", network: null },
    database: null, username: null, password: null, passwordFile: null, uncertain: false,
    ...over,
  });
  const discovered = (found: unknown[], containerError: string | null = null) =>
    vi.mocked(invoke).mockImplementation(async (cmd: string) => (cmd === "docker_discover_databases" ? { found, containerError } : null) as never);

  test("a native row shows where it is installed and no rootless hint", async () => {
    discovered([nativeRow()]);
    render(<DatabaseDiscoveryDialog />);
    await screen.findByText("database.discover.native");
    expect(screen.queryByText("database.discover.rootless")).toBeNull();
    expect(screen.queryByText("database.discover.containersSkipped")).toBeNull();
    expect(document.querySelector('[data-discovery-row="native:mariadb:127.0.0.1:3306"]')).not.toBeNull();
  });

  test("the engine is named once: a row called after its engine shows no engine badge", async () => {
    discovered([nativeRow(), nativeRow({ id: "c1", kind: "container", container: "shop-db", image: "mariadb:11", runtime: "docker", process: null })]);
    render(<DatabaseDiscoveryDialog />);
    await screen.findByText("shop-db");
    const badge = (id: string) => document.querySelector(`[data-discovery-row="${id}"] [data-discovery-engine]`)?.textContent ?? null;
    expect(badge("native:mariadb:127.0.0.1:3306")).toBeNull();
    expect(badge("c1")).toBe("MariaDB");
  });

  test("a container error next to installed rows is shown, not dropped", async () => {
    discovered([nativeRow()], "docker_permission_denied");
    render(<DatabaseDiscoveryDialog />);
    await screen.findByText("database.discover.containersSkipped");
    expect(document.querySelector('[data-discovery-row="native:mariadb:127.0.0.1:3306"]')).not.toBeNull();
  });

  test("a port that may be a container's says so and starts unchosen", async () => {
    const id = "native:postgres:127.0.0.1:5432";
    discovered([nativeRow({ id, process: null, engine: "postgres", target: { host: "127.0.0.1", port: 5432, via: "native", network: null }, uncertain: true })], "docker_permission_denied");
    render(<DatabaseDiscoveryDialog />);
    await screen.findByText("database.discover.nativeUncertain");
    expect(screen.queryByText("database.discover.native")).toBeNull();
    const row = document.querySelector(`[data-discovery-row="${id}"]`)!;
    expect(row.querySelector('[role="checkbox"]')!.getAttribute("aria-checked")).toBe("false");
  });
});
