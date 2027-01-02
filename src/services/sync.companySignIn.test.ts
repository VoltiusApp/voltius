// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";

const h = vi.hoisted(() => ({ listed: [] as unknown[], fetchTeamData: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@/services/teamService", async (orig) => ({
  ...(await orig<typeof import("@/services/teamService")>()),
  listTeams: async () => h.listed,
}));
vi.mock("@/services/teamVaultSync", async (orig) => ({
  ...(await orig<typeof import("@/services/teamVaultSync")>()),
  fetchTeamData: h.fetchTeamData,
}));

import "./sync";
import { useTeamStore } from "@/stores/teamStore";
import { useTeamVaultStateStore } from "@/stores/teamVaultStateStore";
import { makeTeam } from "@/test/team";

const list = async (signed_in_at: string, open = true) => {
  h.listed = [{
    ...makeTeam("t1"),
    company_sign_in: { provider: "team:t1", name: "Acme", required: true, max_age_days: 1, signed_in_at, open },
  }];
  await useTeamStore.getState().loadTeams();
  await new Promise((resolve) => setTimeout(resolve, 0));
};
const status = (value: "company_sign_in" | "loaded") => useTeamVaultStateStore.setState({ statusByTeamId: { t1: value } });

beforeEach(() => {
  vi.clearAllMocks();
  status("company_sign_in");
});

test("a vault the server refuses although the list calls it open is asked for once per sign-in", async () => {
  h.fetchTeamData.mockImplementation(async () => false);
  await list("2027-01-01T00:00:00Z");
  await list("2027-01-01T00:00:00Z");
  expect(h.fetchTeamData).toHaveBeenCalledTimes(1);

  await list("2027-01-02T00:00:00Z");
  expect(h.fetchTeamData).toHaveBeenCalledTimes(2);
});

test("a refusal is forgotten once the list says something else", async () => {
  h.fetchTeamData.mockImplementation(async () => false);
  await list("2027-01-04T00:00:00Z");
  await list("2027-01-04T00:00:00Z", false);
  await list("2027-01-04T00:00:00Z");
  expect(h.fetchTeamData).toHaveBeenCalledTimes(2);
});

test("a vault that opened can be opened again", async () => {
  h.fetchTeamData.mockImplementation(async () => { status("loaded"); return true; });
  await list("2027-01-03T00:00:00Z");
  status("company_sign_in");
  await list("2027-01-03T00:00:00Z");
  expect(h.fetchTeamData).toHaveBeenCalledTimes(2);
});
