// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { ConnectionForm } from "./ConnectionForm";
import type { SavedConnection } from "@/lib/database/profiles";
const h = vi.hoisted(() => ({
  list: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  open: vi.fn(),
  error: vi.fn(),
  identity: vi.fn(),
}));
vi.mock("@/stores/uiStore", () => ({
  useUIStore: (select: (s: unknown) => unknown) => select({ uiScale: 1 }),
}));
vi.mock("@/lib/database/profiles", () => ({
  listConnections: h.list,
  saveConnection: h.save,
  removeConnection: h.remove,
}));
vi.mock("@/lib/database/identities", () => ({
  useDatabaseIdentities: () => [
    { id: "id1", name: "Reporting", username: "service" },
  ],
  identityPassword: h.identity,
}));
vi.mock("@/stores/vaultStore", () => ({
  useVaultStore: (select: (s: unknown) => unknown) =>
    select({ vaults: [{ id: "personal", name: "Personal" }] }),
}));
vi.mock("@/stores/sessionStore", () => ({
  useSessionStore: (select: (s: unknown) => unknown) =>
    select({ sessions: [] }),
}));
const scope = '["personal"]';
const address = {
  engine: "sqlserver",
  host: "db.example.test",
  port: 1433,
  database: "sales",
  user: "reader",
} as const;
const row: SavedConnection = {
  scope,
  id: "uuid",
  revision: 1,
  name: "Sales",
  profile: address,
  sshHost: "",
  identityId: null,
  sqliteFile: null,
  hasPassword: false,
};
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (s: string) =>
  fireEvent.click(screen.getByRole("button", { name: s }));
function draw() {
  return render(
    <ConnectionForm
      vault={scope}
      busy={false}
      onOpen={h.open}
      onError={h.error}
    />,
  );
}
async function newDatabase() {
  await screen.findByText("No saved databases");
  click("New Database");
}
beforeEach(() => {
  vi.resetAllMocks();
  h.list.mockResolvedValue([]);
  h.identity.mockResolvedValue("rotated");
  h.open.mockResolvedValue(undefined);
  h.save.mockImplementation(async (scope, d, c) => ({
    ...d,
    scope,
    id: "uuid",
    revision: 1,
    hasPassword: c.mode !== "forget",
  }));
});
afterEach(cleanup);
test("SQLite prompts for a file and starts read-only", async () => {
  draw();
  await newDatabase();
  change("Database system", "sqlite");
  fireEvent.click(screen.getByRole("button", { name: /Choose SQLite file/ }));
  await waitFor(() =>
    expect(h.open).toHaveBeenCalledWith(
      expect.objectContaining({ engine: "sqlite" }),
      "",
      "",
      false,
    ),
  );
});
test("save and connect persists an opted-in password separately from form metadata", async () => {
  draw();
  await newDatabase();
  change("Server", address.host);
  change("Database", "sales");
  change("User", "reader");
  change("Password", "fixture-password");
  change("Profile name", "Sales");
  fireEvent.click(screen.getByLabelText("Save password in vault"));
  click("Save and connect");
  await waitFor(() => expect(h.open).toHaveBeenCalledOnce());
  const [savedScope, details, secret] = h.save.mock.calls[0];
  expect(savedScope).toBe(scope);
  expect(JSON.stringify(details)).not.toContain("fixture-password");
  expect(secret).toEqual({ mode: "set", value: "fixture-password" });
  expect(h.open).toHaveBeenCalledWith(
    address,
    "",
    "",
    false,
    expect.objectContaining({ hasPassword: true, id: "uuid" }),
  );
  expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe(
    "",
  );
});
test("saving without opting in keeps a typed password out of persistent storage", async () => {
  draw();
  await newDatabase();
  change("Server", address.host);
  change("Database", "sales");
  change("User", "reader");
  change("Password", "temporary-password");
  change("Profile name", "Sales");
  click("Save connection");
  await screen.findByText("Connection saved.");
  expect(
    screen.queryByRole("form", { name: "Database connection" }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "Open Sales" })).toBeDefined();
  expect(JSON.stringify(h.save.mock.calls)).not.toContain("temporary-password");
  expect(h.save.mock.calls[0][2]).toEqual({ mode: "forget" });
});
test("open a saved connection without fetching its stored password into the form", async () => {
  h.list.mockResolvedValue([{ ...row, hasPassword: true }]);
  draw();
  fireEvent.click(await screen.findByRole("button", { name: "Open Sales" }));
  await waitFor(() =>
    expect(h.open).toHaveBeenCalledWith(
      address,
      "",
      "",
      false,
      expect.objectContaining({ id: "uuid", hasPassword: true }),
    ),
  );
  expect(h.identity).not.toHaveBeenCalled();
  expect(h.save).not.toHaveBeenCalled();
});
test("opening a passwordless saved profile prompts and retains its saved target", async () => {
  h.list.mockResolvedValue([row]);
  draw();
  fireEvent.click(await screen.findByRole("button", { name: "Open Sales" }));
  await screen.findByText("Enter the database password to connect.");
  expect(h.open).not.toHaveBeenCalled();
  change("Password", "session-only");
  click("Connect");
  await waitFor(() =>
    expect(h.open).toHaveBeenCalledWith(
      address,
      "session-only",
      "",
      false,
      row,
    ),
  );
  expect(h.save).not.toHaveBeenCalled();
});
test("a keychain identity is resolved on open and only its reference is stored", async () => {
  h.list.mockResolvedValue([{ ...row, identityId: "id1" }]);
  draw();
  fireEvent.click(await screen.findByRole("button", { name: "Open Sales" }));
  await waitFor(() => expect(h.identity).toHaveBeenCalledWith(scope, "id1"));
  expect(h.open).toHaveBeenCalledWith(
    address,
    "rotated",
    "",
    false,
    expect.objectContaining({ identityId: "id1" }),
  );
  expect(h.save).not.toHaveBeenCalled();
});
test("a disconnected saved SSH route cannot fall back to a direct connection", async () => {
  h.list.mockResolvedValue([{ ...row, sshHost: "bastion", hasPassword: true }]);
  draw();
  fireEvent.click(await screen.findByRole("button", { name: "Open Sales" }));
  await waitFor(() =>
    expect(h.error).toHaveBeenCalledWith(expect.stringContaining("SSH host")),
  );
  expect(h.open).not.toHaveBeenCalled();
});
test("forgetting a saved password or deleting the profile is explicit", async () => {
  h.list.mockResolvedValue([{ ...row, hasPassword: true }]);
  draw();
  fireEvent.click(await screen.findByRole("button", { name: "Edit Sales" }));
  fireEvent.click(screen.getByLabelText("Save password in vault"));
  click("Save connection");
  await screen.findByText("Connection saved.");
  expect(h.save.mock.calls[0][2]).toEqual({ mode: "forget" });
  click("Edit Sales");
  click("Remove connection");
  expect(h.remove).not.toHaveBeenCalled();
  click("Confirm removal");
  await waitFor(() => expect(h.remove).toHaveBeenCalledOnce());
  expect(screen.queryByRole("button", { name: "Open Sales" })).toBeNull();
});

test("Databases opens on the complete list, filters either layout and opens a row by double-click", async () => {
  h.list.mockResolvedValue([
    { ...row, hasPassword: true },
    {
      ...row,
      id: "db2",
      name: "Archive",
      profile: { ...address, engine: "postgresql" },
    },
  ]);
  draw();
  await screen.findByRole("button", { name: "Open Sales" });
  expect(screen.getByRole("button", { name: "Open Archive" })).toBeDefined();
  expect(screen.queryByRole("form")).toBeNull();
  expect(
    screen
      .getByRole("button", { name: "List view" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  click("Grid view");
  change("Filter databases", "postgres");
  expect(screen.queryByRole("button", { name: "Open Sales" })).toBeNull();
  expect(screen.getByRole("button", { name: "Open Archive" })).toBeDefined();
  change("Filter databases", "");
  fireEvent.doubleClick(screen.getByText("Sales"));
  await waitFor(() => expect(h.open).toHaveBeenCalledOnce());
});
test("closing the new database panel discards the draft and returns focus", async () => {
  draw();
  await newDatabase();
  change("Password", "draft");
  fireEvent.keyDown(screen.getByLabelText("Password"), { key: "Escape" });
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "New Database" }),
    ),
  );
  expect(screen.queryByLabelText("Password")).toBeNull();
  click("New Database");
  expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe(
    "",
  );
  expect(h.save).not.toHaveBeenCalled();
});

test("old profiles verify TLS by default and an explicit opt-out survives saving and reopening", async () => {
  h.list.mockResolvedValue([row]);
  draw();
  fireEvent.click(await screen.findByRole("button", { name: "Edit Sales" }));
  expect((screen.getByLabelText("TLS mode") as HTMLSelectElement).value).toBe(
    "verify-full",
  );
  change("TLS mode", "disable");
  expect(screen.queryByLabelText(/Trusted CA/)).toBeNull();
  click("Save connection");
  await screen.findByText("Connection saved.");
  expect(h.save.mock.calls[0][1].profile.disableTls).toBe(true);
  click("Open Sales");
  expect((screen.getByLabelText("TLS mode") as HTMLSelectElement).value).toBe(
    "disable",
  );
  change("Password", "session-only");
  click("Connect");
  await waitFor(() =>
    expect(h.open).toHaveBeenCalledWith(
      { ...address, disableTls: true },
      "session-only",
      "",
      false,
      expect.objectContaining({ id: "uuid" }),
    ),
  );
});
