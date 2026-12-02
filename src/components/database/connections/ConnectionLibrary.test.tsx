import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import i18n from "@/i18n";
import type { SavedConnection } from "@/lib/database/profiles";
import { useConnectionStore } from "@/stores/connectionStore";
import { useNotificationStore } from "@/stores/notificationStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useVaultStore } from "@/stores/vaultStore";
import type { Connection, TerminalSession } from "@/types";

const h = vi.hoisted(() => ({
  list: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  connect: vi.fn(),
  test: vi.fn(),
  identity: vi.fn(),
  parseUrl: vi.fn(),
  parsePgpass: vi.fn(),
  buildUrl: vi.fn(),
  clip: vi.fn(),
  opened: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({}) }));
vi.mock("@/lib/database/profiles", () => ({
  listConnections: h.list,
  saveConnection: h.save,
  removeConnection: h.remove,
}));
vi.mock("@/lib/database/identities", () => ({
  useDatabaseIdentities: () => [{ id: "id1", name: "Reporting", username: "service" }],
  identityPassword: h.identity,
}));
vi.mock("@/lib/database/client", () => ({
  connect: h.connect,
  testConnection: h.test,
  tlsModeOf: (p: { tlsMode?: string; disableTls?: boolean }) => p.tlsMode ?? (p.disableTls ? "disable" : "verify-full"),
}));
vi.mock("@/lib/database/connectionUrl", () => ({
  parseConnectionUrl: h.parseUrl,
  parsePgpass: h.parsePgpass,
  buildConnectionUrl: h.buildUrl,
}));
vi.mock("@/utils/clipboard", () => ({ writeClipboard: h.clip }));
vi.mock("@/components/shared/CodeField", () => ({ CodeField: () => null }));

import { ConnectionLibrary } from "./ConnectionLibrary";
import { resetRecentCache } from "./recent";

const scope = '["personal"]';
const address = { engine: "postgresql", host: "db.example.test", port: 5432, database: "sales", user: "reader" } as const;
const sales = {
  scope,
  id: "uuid",
  revision: 1,
  name: "Sales",
  profile: address,
  sshHost: "",
  identityId: null,
  sqliteFile: null,
  hasPassword: true,
  meta: { environment: "production", color: "", readOnly: false, folder: "ACME", tags: ["eu"], },
} as SavedConnection;
const archive = {
  ...sales,
  id: "db2",
  name: "Archive",
  profile: { ...address, engine: "mysql", port: 3306 },
  meta: { environment: "", color: "", readOnly: false, folder: "", tags: [] },
} as SavedConnection;
const session = { id: "s1", name: "Sales", engine: "postgresql", writable: true, database: "sales", serverVersion: "PostgreSQL 16" };
const bastion = { id: "bastion", name: "Bastion", host: "b.example", port: 22, username: "ops", tags: [] } as unknown as Connection;

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const change = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });

function draw(rows: SavedConnection[]) {
  h.list.mockResolvedValue(rows);
  return render(<ConnectionLibrary vault={scope} onOpened={h.opened} openProfileIds={[]} />);
}

async function openMenu(name: string) {
  const item = await screen.findByRole("listitem", { name });
  fireEvent.contextMenu(item.firstElementChild!);
}

beforeAll(async () => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  await i18n.changeLanguage("en");
});

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  resetRecentCache();
  h.connect.mockResolvedValue(session);
  h.save.mockImplementation(async (savedScope: string, details: SavedConnection, change: { mode: string }) => ({
    ...details,
    scope: savedScope,
    id: details.id || "new-id",
    revision: details.revision + 1,
    hasPassword: change.mode !== "forget",
  }));
  useVaultStore.setState({ vaults: [{ id: "personal", name: "Personal" }] } as never);
  useConnectionStore.setState({ connections: [bastion], teamConnections: {} });
  useSessionStore.setState({ sessions: [], activeSessionId: null });
  useNotificationStore.setState({ addToast: h.toast } as never);
});
afterEach(cleanup);

describe("connection library", () => {
  test("groups by folder, searches tags and connects with the vault password", async () => {
    draw([sales, archive]);
    await screen.findByRole("button", { name: "Connect to Sales" });
    expect(screen.getByRole("region", { name: "ACME" })).toBeDefined();
    expect(within(screen.getByRole("region", { name: "ACME" })).getByTitle("Production").textContent).toBe("Prod");
    fireEvent.change(screen.getByPlaceholderText("Filter connections…"), { target: { value: "eu" } });
    expect(screen.queryByRole("button", { name: "Connect to Archive" })).toBeNull();
    click("Connect to Sales");
    await waitFor(() => expect(h.opened).toHaveBeenCalledWith(session, { environment: "production", color: undefined }));
    expect(h.connect).toHaveBeenCalledWith(address, "", "", true, sales, { databaseOverride: undefined });
    fireEvent.change(screen.getByPlaceholderText("Filter connections…"), { target: { value: "" } });
    // Two connections fit on screen, so no recent section repeats them.
    await screen.findByRole("button", { name: "Connect to Archive" });
    expect(screen.queryByRole("region", { name: "Recent" })).toBeNull();
  });

  test("a profile without a stored password prompts, and read-only comes from the context menu", async () => {
    draw([{ ...sales, hasPassword: false }]);
    await openMenu("Sales");
    click(/Connect read-only/);
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Password"), { target: { value: "session-only" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(h.connect).toHaveBeenCalledOnce());
    const [, password, , writable] = h.connect.mock.calls[0];
    expect([password, writable]).toEqual(["session-only", false]);
    expect(h.save).not.toHaveBeenCalled();
  });

  test("deleting asks for confirmation first", async () => {
    h.remove.mockResolvedValue(undefined);
    draw([sales, archive]);
    await openMenu("Sales");
    click(/^Delete/);
    expect(h.remove).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(h.remove).toHaveBeenCalledWith(sales));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Connect to Sales" })).toBeNull());
  });

  test("copies the connection URL without a password", async () => {
    h.buildUrl.mockReturnValue("postgresql://reader@db.example.test:5432/sales");
    draw([sales]);
    await openMenu("Sales");
    click(/Copy connection URL/);
    await waitFor(() => expect(h.clip).toHaveBeenCalledWith("postgresql://reader@db.example.test:5432/sales"));
    expect(JSON.stringify(h.buildUrl.mock.calls)).not.toContain("password");
  });

  test("an SSH route connects in the background before the database", async () => {
    const connectSsh = vi.fn(async () => {
      const ssh: TerminalSession = { id: "ssh-1", connectionId: "bastion", connectionName: "Bastion", status: "connected", type: "ssh" };
      useSessionStore.setState({ sessions: [ssh] });
      return "ssh-1";
    });
    useSessionStore.setState({ connect: connectSsh });
    draw([{ ...sales, sshHost: "bastion" }]);
    fireEvent.click(await screen.findByRole("button", { name: "Connect to Sales" }));
    await waitFor(() => expect(h.connect).toHaveBeenCalledOnce());
    expect(connectSsh).toHaveBeenCalledWith("bastion", { background: true });
    expect(h.connect.mock.calls[0][2]).toBe("ssh-1");
  });
});

describe("connection form", () => {
  test("a pasted URL fills the form; save and connect stores the opted-in password separately", async () => {
    h.parseUrl.mockReturnValue({ engine: "postgresql", host: "db.example", port: 5433, database: "shop", user: "app", password: "pw-from-url" });
    draw([archive]);
    await screen.findByRole("button", { name: "Connect to Archive" });
    click("New connection");
    change("Connection URL", "postgres://app:pw-from-url@db.example:5433/shop");
    fireEvent.keyDown(field("Connection URL"), { key: "Enter" });
    expect(field("Host").value).toBe("db.example");
    expect(field("Port").value).toBe("5433");
    expect(field("Password").value).toBe("pw-from-url");
    change("Name", "Shop");
    fireEvent.click(screen.getByRole("switch", { name: "Save password in vault" }));
    click("Save and connect");
    await waitFor(() => expect(h.opened).toHaveBeenCalledOnce());
    const [savedScope, details, secret, pickFile, clientKey] = h.save.mock.calls[0];
    expect([savedScope, pickFile, clientKey]).toEqual([scope, false, { mode: "forget" }]);
    expect(secret).toEqual({ mode: "set", value: "pw-from-url" });
    expect(JSON.stringify(details)).not.toContain("pw-from-url");
    expect(details.meta).toEqual({ environment: "", color: "", readOnly: false, folder: "", tags: [] });
    expect(h.connect.mock.calls[0][4]).toMatchObject({ id: "new-id", hasPassword: true });
  });

  test("saving without opting in keeps a typed password out of storage", async () => {
    draw([archive]);
    await screen.findByRole("button", { name: "Connect to Archive" });
    click("New connection");
    change("Host", "db.example");
    change("Database", "sales");
    change("User", "reader");
    change("Password", "temporary-password");
    change("Name", "Sales");
    click("Save");
    await waitFor(() => expect(h.toast).toHaveBeenCalled());
    expect(h.save.mock.calls[0][2]).toEqual({ mode: "forget" });
    expect(JSON.stringify(h.save.mock.calls)).not.toContain("temporary-password");
    expect(screen.queryByRole("form")).toBeNull();
    expect(await screen.findByRole("button", { name: "Connect to Sales" })).toBeDefined();
  });

  test("test connection reports the server version and latency using the saved password", async () => {
    h.test.mockResolvedValue({ serverVersion: "PostgreSQL 16.4", elapsedMs: 42 });
    draw([sales]);
    fireEvent.click(await screen.findByRole("button", { name: "Edit Sales (E)" }));
    click("Test");
    expect(await screen.findByText("Connected · PostgreSQL 16.4 · 42 ms")).toBeDefined();
    expect(h.test).toHaveBeenCalledWith(
      { ...address, tlsMode: "verify-full", disableTls: false },
      "",
      "",
      sales,
      { clientKeyPem: undefined },
    );
  });

  test("the route field lists saved SSH hosts and a duplicate never copies secrets", async () => {
    draw([{ ...sales, sshHost: "bastion" }]);
    await openMenu("Sales");
    click(/Duplicate/);
    expect(field("Name").value).toBe("Sales (copy)");
    expect(screen.getByText("SSH · Bastion")).toBeDefined();
    expect((screen.getByRole("switch", { name: "Save password in vault" }) as HTMLButtonElement).getAttribute("aria-checked")).toBe("false");
    click("Save");
    await waitFor(() => expect(h.save).toHaveBeenCalledOnce());
    const [, details, secret] = h.save.mock.calls[0];
    expect(details).toMatchObject({ id: "", sshHost: "bastion", meta: { folder: "ACME", tags: ["eu"] } });
    expect(secret).toEqual({ mode: "forget" });
  });

  test("Escape closes the form and discards the draft", async () => {
    draw([archive]);
    await screen.findByRole("button", { name: "Connect to Archive" });
    click("New connection");
    change("Password", "draft");
    fireEvent.keyDown(field("Password"), { key: "Escape" });
    expect(screen.queryByLabelText("Password")).toBeNull();
    click("New connection");
    expect(field("Password").value).toBe("");
    expect(h.save).not.toHaveBeenCalled();
  });
});
