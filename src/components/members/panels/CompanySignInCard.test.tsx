// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { CompanySetup } from "@/services/companySignIn";

const h = vi.hoisted(() => ({
  supported: true,
  owner: true,
  locked: false,
  api: { get: vi.fn(), set: vi.fn(), change: vi.fn(), remove: vi.fn(), addDomain: vi.fn(), checkDomain: vi.fn(), removeDomain: vi.fn() },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/hooks/useBusinessLock", () => ({ useBusinessLock: () => ({ locked: h.locked, isOwner: h.owner }) }));
vi.mock("@/hooks/useOwnershipContext", () => ({ useOwnershipContext: () => ({ viewerIsOwner: h.owner, viewerIsPrimary: false }) }));
vi.mock("@/services/serverCapabilities", async (orig) => ({
  ...(await orig<typeof import("@/services/serverCapabilities")>()),
  useServerCapability: () => h.supported,
}));
vi.mock("@/services/teamActionFeedback", () => ({ runTeamAction: ({ run }: { run: () => Promise<unknown> }) => run() }));
vi.mock("@/services/billingCheckout", () => ({ openBillingCheckout: vi.fn() }));
vi.mock("@/services/companySignIn", () => ({ companySignInApi: h.api }));

import { CompanySignInCard } from "./CompanySignInCard";
import { useTeamStore } from "@/stores/teamStore";
import { makeTeam } from "@/test/team";

const P = "members.companySignIn";
const domain = (extra = {}) => ({
  domain: "acme.example", record_name: "_voltius.acme.example", record_value: "voltius=abc", verified_at: "2027-01-01T00:00:00Z", missing_since: null, ...extra,
});
const setup = (extra: Partial<CompanySetup> = {}): CompanySetup => ({
  redirect_url: "https://s/callback",
  provider: { issuer: "https://login.acme.example/v2", client_id: "cid", name: "Acme", auto_join: true, required: false, max_age_days: 1 },
  domains: [domain()],
  members: 8,
  not_signed_in: 3,
  ...extra,
});

const show = async (found: CompanySetup) => {
  h.api.get.mockResolvedValue(found);
  await act(async () => { render(<CompanySignInCard teamId="t" />); });
};
const press = (name: string) => act(async () => { fireEvent.click(screen.getByText(name)); });
const flip = (name: string) => act(async () => { fireEvent.click(screen.getByRole("switch", { name })); });

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(h, { supported: true, owner: true, locked: false });
  useTeamStore.setState({ teams: [makeTeam("t")], membersByTeam: {}, rolesByTeam: {}, loadTeams: vi.fn(async () => {}) });
});
afterEach(cleanup);

test.each([["the server has none", { supported: false }], ["the plan does not include it", { locked: true }]])("nothing shows when %s", async (_, state) => {
  Object.assign(h, state);
  await show(setup({ provider: null, domains: [] }));
  expect(document.querySelector("[data-company-sign-in]")).toBeNull();
});

test("only an owner can set it up, and others see why not", async () => {
  h.owner = false;
  await show(setup());
  const button = screen.getByText(`${P}.setUp`).closest("button")!;
  expect(button.disabled).toBe(true);
  expect(button.title).toBe(`${P}.ownerOnly`);
  expect(h.api.get).not.toHaveBeenCalled();
});

test("the switches wait for a verified domain", async () => {
  await show(setup({ domains: [domain({ verified_at: null })] }));
  expect(screen.getByText(`${P}.notVerified`)).toBeTruthy();
  expect(screen.queryByRole("switch")).toBeNull();
});

test("requiring the sign-in asks first, letting go of it does not", async () => {
  await show(setup());
  await flip(`${P}.require`);
  expect(h.api.change).not.toHaveBeenCalled();
  await press(`${P}.requireConfirm`);
  expect(h.api.change).toHaveBeenCalledWith("t", { required: true });

  cleanup();
  await show(setup({ provider: { ...setup().provider!, required: true } }));
  await flip(`${P}.require`);
  expect(h.api.change).toHaveBeenLastCalledWith("t", { required: false });
});

test.each([[7, "1 day", true, 1], [1, "7 days", false, 7]])("asked again after %i days, choosing %s asks first: %s", async (from, label, asks, to) => {
  await show(setup({ provider: { ...setup().provider!, required: true, max_age_days: from } }));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: `${P}.askAgain` })); });
  await press(label);
  if (asks) {
    expect(h.api.change).not.toHaveBeenCalled();
    await press("common.action.save");
  }
  expect(h.api.change).toHaveBeenCalledExactlyOnceWith("t", { max_age_days: to });
});

test("the question counts the members as they are now", async () => {
  await show(setup());
  h.api.get.mockResolvedValue(setup({ not_signed_in: 0 }));
  await flip(`${P}.require`);
  expect(screen.getByText(`${P}.requireBodyAll`)).toBeTruthy();
});

test("a card that could not load can be tried again", async () => {
  h.api.get.mockRejectedValueOnce(new Error("offline"));
  await act(async () => { render(<CompanySignInCard teamId="t" />); });
  h.api.get.mockResolvedValue(setup());
  await press("common.action.retry");
  expect(screen.getByText("Acme")).toBeTruthy();
});

test("a lapsed plan can still stop requiring it", async () => {
  h.locked = true;
  await show(setup({ provider: { ...setup().provider!, required: true } }));
  const disabled = (name: string) => (screen.getByRole("switch", { name }) as HTMLButtonElement).disabled;
  expect(disabled(`${P}.autoJoin`)).toBe(true);
  expect(disabled(`${P}.require`)).toBe(false);
});

test("a record that disappeared is shown again with what to put back", async () => {
  await show(setup({ domains: [domain({ missing_since: new Date().toISOString() })] }));
  expect(screen.getByText(`${P}.recordMissing`)).toBeTruthy();
  expect(screen.getByDisplayValue("voltius=abc")).toBeTruthy();
});

test("editing keeps the stored secret unless a new one is typed", async () => {
  await show(setup());
  await press("common.action.edit");
  await press(`${P}.checkAndSave`);
  expect(h.api.set).toHaveBeenCalledWith("t", { issuer: "https://login.acme.example/v2", client_id: "cid", name: "Acme" });
});
