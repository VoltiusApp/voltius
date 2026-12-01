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

const h = vi.hoisted(() => ({
  get: vi.fn(),
  save: vi.fn(),
  open: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@/services/vault", () => ({
  getLocalSecret: h.get,
  storeLocalSecret: h.save,
}));
vi.mock("@/stores/sessionStore", () => ({
  useSessionStore: (sel: (s: { sessions: unknown[] }) => unknown) =>
    sel({ sessions: [] }),
}));
const draw = () =>
  render(
    <ConnectionForm
      vault="personal"
      busy={false}
      onOpen={h.open}
      onError={h.error}
    />,
  );
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
beforeEach(() => {
  vi.clearAllMocks();
  h.get.mockResolvedValue(null);
  h.save.mockResolvedValue(undefined);
  h.open.mockResolvedValue(undefined);
});
afterEach(cleanup);

test("SQLite requires explicitly enabling file changes", async () => {
  draw();
  change("Database system", "sqlite");
  const picker = screen.getByRole("button", { name: /Choose SQLite file/ });
  fireEvent.click(picker);
  expect(h.open).toHaveBeenLastCalledWith(
    expect.objectContaining({ engine: "sqlite" }),
    "",
    "",
    false,
  );
  fireEvent.click(screen.getByLabelText("Allow changes to the selected file"));
  fireEvent.click(picker);
  expect(h.open).toHaveBeenLastCalledWith(
    expect.objectContaining({ engine: "sqlite" }),
    "",
    "",
    true,
  );
});
test("profile persistence excludes passwords and connect clears the password field", async () => {
  draw();
  change("Server", "db.example.test");
  change("Database", "orders");
  change("User", "reader");
  change("Password", "test-secret");
  change("Profile name", "reporting");
  fireEvent.click(
    screen.getByRole("button", { name: "Save profile without password" }),
  );
  await waitFor(() => expect(h.save).toHaveBeenCalledOnce());
  const [key, payload] = h.save.mock.calls[0];
  expect(key).toBe("database-profiles:personal");
  expect(payload).not.toContain("test-secret");
  expect(JSON.parse(payload)[0].profile).not.toHaveProperty("password");
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  expect(h.open).toHaveBeenCalledWith(
    expect.objectContaining({ engine: "sqlserver", port: 1433 }),
    "test-secret",
    "",
    false,
  );
  expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe(
    "",
  );
});
test("restoring a disconnected SSH profile prevents a direct connection", async () => {
  h.get.mockResolvedValue(
    JSON.stringify([
      {
        name: "private",
        sshHost: "bastion",
        profile: {
          engine: "postgresql",
          host: "db",
          port: 5432,
          database: "orders",
          user: "reader",
        },
      },
    ]),
  );
  draw();
  await screen.findByText("private");
  change("Saved connection", "private");
  expect(
    (screen.getByRole("button", { name: "Connect" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(h.open).not.toHaveBeenCalled();
});
