// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";

const h = vi.hoisted(() => ({ email: "jo@acme.example", serverFetch: vi.fn(), toast: vi.fn() }));
vi.mock("@/i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("@/services/appToast", () => ({ appToast: h.toast }));
vi.mock("@/services/authTokens", async (orig) => ({ ...(await orig<typeof import("@/services/authTokens")>()), getServerUrl: async () => "https://s" }));
vi.mock("@/services/account", () => ({ getCurrentUserEmail: async () => h.email }));
vi.mock("@/services/multiplayerService", () => ({ getMyX25519Keypair: async () => ({ publicKey: "pk" }) }));
vi.mock("@/services/teamService", () => ({ serverFetch: h.serverFetch }));
vi.mock("@/stores/teamStore", () => ({ useTeamStore: { getState: () => ({ loadTeams: async () => {} }) } }));

import { expectCompanyEntry, expectedCompanyEntry } from "./companyEntry";
import { enterExpectedCompany } from "./companySignIn";

const answer = (status: number, body: unknown) => h.serverFetch.mockResolvedValue(new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  h.email = "jo@acme.example";
  expectCompanyEntry({ id: "team:5b0c", name: "Acme" }, { serverUrl: "https://s", email: "Jo@acme.example" });
});

test("the account the company signed in joins its team once", async () => {
  answer(200, { status: "admitted", team_id: "5b0c" });
  await enterExpectedCompany();
  await enterExpectedCompany();
  expect(h.serverFetch).toHaveBeenCalledTimes(1);
  expect(h.serverFetch.mock.calls[0][0]).toBe("/v1/teams/5b0c/sso/enter");
  expect(h.toast).toHaveBeenCalledWith("success", "layout.provider.companyJoined");
});

test("a login and a stream that opens together ask once", async () => {
  answer(200, { status: "admitted", team_id: "5b0c" });
  await Promise.all([enterExpectedCompany(), enterExpectedCompany()]);
  expect(h.serverFetch).toHaveBeenCalledTimes(1);
  expect(h.toast).toHaveBeenCalledTimes(1);
});

test("another account that is open leaves the entry to the one it is for", async () => {
  h.email = "someone@else.example";
  await enterExpectedCompany();
  expect(h.serverFetch).not.toHaveBeenCalled();
  expect(expectedCompanyEntry()).not.toBeNull();
});

test.each([[429, true], [503, true], [402, false], [404, false]])("after a %i answer the entry is kept: %s", async (status, kept) => {
  answer(status, null);
  await enterExpectedCompany();
  expect(expectedCompanyEntry() !== null).toBe(kept);
  expect(h.toast).toHaveBeenCalledTimes(kept ? 0 : 1);
});
