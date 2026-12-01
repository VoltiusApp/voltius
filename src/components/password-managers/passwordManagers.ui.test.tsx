// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  unlinkManager: vi.fn(),
  pmStatus: vi.fn(),
  pmList: vi.fn(),
  loadLinkDoc: vi.fn(),
  checkManager: vi.fn(),
  applyDecision: vi.fn(),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock("@/i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("@/services/passwordManagers/api", () => ({
  PM_MANAGERS: ["onepassword", "bitwarden"],
  pmStatus: h.pmStatus,
  pmList: h.pmList,
  pmRead: vi.fn(),
  pmUnlock: vi.fn(),
}));
vi.mock("@/services/passwordManagers/check", () => ({
  loadLinkDoc: h.loadLinkDoc,
  checkManager: h.checkManager,
  applyDecision: h.applyDecision,
  addLinks: vi.fn(),
  unlinkManager: h.unlinkManager,
}));
vi.mock("@/services/import-export/storeAccess", () => ({ importIntoVault: vi.fn() }));
vi.mock("@/services/secretRouting", () => ({ teamIdOfVault: () => null }));
vi.mock("@/stores/toggleSettingsStore", () => ({ useToggle: () => [true, vi.fn()] }));
vi.mock("@/components/settings/sections/shared", () => ({
  useRowManaged: () => ({ key: undefined, locked: false, teams: [], resettable: true }),
  RowControl: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/stores/connectionStore", () => ({ useConnectionStore: (sel: (s: unknown) => unknown) => sel({ connections: [{ id: "c1", name: "db01" }] }) }));
vi.mock("@/stores/identityStore", () => ({ useIdentityStore: (sel: (s: unknown) => unknown) => sel({ identities: [] }) }));
vi.mock("@/stores/keyStore", () => ({ useKeyStore: (sel: (s: unknown) => unknown) => sel({ keys: [] }) }));
vi.mock("./usePasswordManagerChecks", () => ({
  reportChanges: vi.fn(),
  usePmChangesStore: Object.assign(() => ({}), { getState: () => ({ show: vi.fn() }) }),
}));

import { PasswordManagerImport } from "./PasswordManagerImport";
import { PasswordManagerChanges } from "./PasswordManagerChanges";
import { PasswordManagerSettings } from "./PasswordManagerSettings";
import type { PendingChange } from "@/services/passwordManagers/check";

afterEach(() => {
  cleanup();
  Object.values(h).forEach((m) => m.mockReset());
});

const item = (id: string, kind: string, host: string | null = null) => ({ id, title: id, kind, vault: null, updated: null, host, port: null, username: null });

describe("PasswordManagerImport", () => {
  it("offers SSH entries by default, greys out what is already imported, and shows other logins on request", async () => {
    h.pmStatus.mockResolvedValue({ state: "unlocked" });
    h.pmList.mockResolvedValue([item("key", "sshKey"), item("db", "login", "db01"), item("shop", "login")]);
    h.loadLinkDoc.mockResolvedValue({ version: 1, links: [{ manager: "onepassword", itemId: "db", objects: [], fields: {}, declined: {} }] });
    render(<PasswordManagerImport vaultIds={["personal"]} />);
    expect(h.pmStatus).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("1Password"));
    await waitFor(() => expect(screen.getByLabelText("key")).toBeTruthy());
    expect(screen.queryByLabelText("shop")).toBeNull();
    expect((screen.getByLabelText("db") as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByText("importExport.passwordManagers.all"));
    expect(screen.getByLabelText("shop")).toBeTruthy();
  });
});

describe("PasswordManagerChanges", () => {
  const link = { manager: "bitwarden" as const, itemId: "l1", objects: [{ kind: "connection" as const, id: "c1" }], fields: {}, here: {}, declined: {} };
  const pending: PendingChange[] = [
    {
      link,
      secret: { username: "u", password: "new", privateKey: null, publicKey: null, totp: null, host: "db", port: null },
      changes: [
        { field: "password", there: "changed", hereChanged: false },
        { field: "username", there: "changed", hereChanged: true },
      ],
    },
  ];

  it("ticks plain changes, leaves conflicts unticked, and applies exactly what is ticked", async () => {
    const onDone = vi.fn();
    render(<PasswordManagerChanges pending={pending} onDone={onDone} onLater={() => {}} />);
    const password = screen.getByLabelText("settings.integrations.passwordManagers.changes.fields.password") as HTMLInputElement;
    const username = screen.getByLabelText("settings.integrations.passwordManagers.changes.fields.username") as HTMLInputElement;
    expect(password.checked).toBe(true);
    expect(username.checked).toBe(false);
    fireEvent.click(screen.getByText("settings.integrations.passwordManagers.changes.apply"));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(h.applyDecision).toHaveBeenCalledWith(pending[0], { password: true, username: false });
  });

  it("keeps going after a failed entry and keeps only that one listed", async () => {
    const other: PendingChange = { ...pending[0], link: { ...link, itemId: "l2", objects: [{ kind: "connection", id: "c2" }] } };
    h.applyDecision.mockRejectedValueOnce(new Error("denied")).mockResolvedValueOnce(undefined);
    const onDone = vi.fn();
    render(<PasswordManagerChanges pending={[pending[0], other]} onDone={onDone} onLater={() => {}} />);
    fireEvent.click(screen.getByText("settings.integrations.passwordManagers.changes.apply"));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(h.applyDecision).toHaveBeenCalledTimes(2);
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getAllByLabelText("settings.integrations.passwordManagers.changes.fields.password")).toHaveLength(1);
  });
});

describe("PasswordManagerSettings", () => {
  it("checks a manager on request, not quietly", async () => {
    h.loadLinkDoc.mockResolvedValue({ version: 1, links: [] });
    h.pmStatus.mockResolvedValue({ state: "locked" });
    h.checkManager.mockResolvedValue({ state: "unlocked", pending: [] });
    render(<PasswordManagerSettings />);
    const buttons = await screen.findAllByText("settings.integrations.passwordManagers.checkNow");
    fireEvent.click(buttons[1]);
    await waitFor(() => expect(h.checkManager).toHaveBeenCalledWith("bitwarden", false));
  });

  it("unlocks a locked Bitwarden right in its row", async () => {
    h.loadLinkDoc.mockResolvedValue({ version: 1, links: [] });
    h.pmStatus.mockImplementation(async (m: string) => ({ state: m === "bitwarden" ? "locked" : "unlocked" }));
    const { container } = render(<PasswordManagerSettings />);
    const row = await waitFor(() => {
      const r = container.querySelector('[data-pm-row="bitwarden"]');
      expect(r?.textContent).toContain("settings.integrations.passwordManagers.state.locked");
      return r as HTMLElement;
    });
    expect(container.querySelector('[data-pm-row="onepassword"] [data-pm-open]')).toBeNull();
    fireEvent.click(row.querySelector("[data-pm-open]") as HTMLElement);
    expect(container.querySelector('[data-pm-unlock="bitwarden"]')).toBeTruthy();
  });

  it("greys out Unlink without links and asks before unlinking", async () => {
    h.pmStatus.mockResolvedValue({ state: "unlocked" });
    h.unlinkManager.mockResolvedValue(undefined);
    h.loadLinkDoc.mockResolvedValue({ version: 1, links: [{ manager: "bitwarden", itemId: "l1", objects: [], fields: {}, here: {}, declined: {} }] });
    const { container } = render(<PasswordManagerSettings />);
    const unlinkIn = (m: string) =>
      Array.from(container.querySelectorAll<HTMLButtonElement>(`[data-pm-row="${m}"] button`)).find(
        (b) => b.textContent === "settings.integrations.passwordManagers.unlink",
      ) as HTMLButtonElement;
    await waitFor(() => expect(unlinkIn("bitwarden").disabled).toBe(false));
    expect(unlinkIn("onepassword").disabled).toBe(true);
    expect(container.querySelector('[data-pm-row="onepassword"]')?.textContent).toContain("settings.integrations.passwordManagers.noLinks");
    fireEvent.click(unlinkIn("bitwarden"));
    expect(h.unlinkManager).not.toHaveBeenCalled();
    fireEvent.click(container.querySelector("[data-pm-unlink-confirm]") as HTMLElement);
    await waitFor(() => expect(h.unlinkManager).toHaveBeenCalledWith("bitwarden"));
  });
});
