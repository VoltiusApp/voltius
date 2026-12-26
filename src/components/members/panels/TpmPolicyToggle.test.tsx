// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@/i18n";

const h = vi.hoisted(() => ({ locked: false, get: vi.fn(), put: vi.fn() }));
vi.mock("@/hooks/useBusinessLock", () => ({ useBusinessLock: () => ({ locked: h.locked, isOwner: true }) }));
vi.mock("@/services/teamService", async (orig) => ({
  ...(await orig<typeof import("@/services/teamService")>()),
  getTeamPolicy: h.get,
  putTeamPolicy: h.put,
}));

import { TpmPolicyToggle } from "./TpmPolicyToggle";
import { PolicyRevisionMismatch, type TeamPolicyDoc } from "@/services/teamService";
import { useTeamStore } from "@/stores/teamStore";
import { useNotificationStore } from "@/stores/notificationStore";
import { makeTeam } from "@/test/team";

const KEY = "security.systemAuthRequireTpm";
const doc = (policy: Record<string, unknown>): TeamPolicyDoc => ({ version: 1, policy });
const serve = (policy: TeamPolicyDoc | null, revision: number) => {
  h.get.mockResolvedValue({ policy, revision, updated_at: null, updated_by: null });
  useTeamStore.setState({
    teams: [makeTeam("t", { name: "Acme", policy, policy_revision: revision })],
    membersByTeam: {},
    loadTeams: vi.fn(async () => {}),
  });
};
const sw = () => screen.findByRole("switch", { name: "Require the TPM for Windows Hello" }) as Promise<HTMLButtonElement>;

beforeEach(() => {
  h.locked = false;
  h.get.mockReset();
  h.put.mockReset();
  h.put.mockResolvedValue(undefined);
  useNotificationStore.setState({ toasts: [] });
});
afterEach(cleanup);

test("turning on adds only the key, with the stored revision", async () => {
  serve(doc({ "security.lockAction": "vault" }), 3);
  render(<TpmPolicyToggle teamId="t" />);
  const s = await sw();
  await waitFor(() => expect(s.getAttribute("aria-checked")).toBe("false"));
  fireEvent.click(s);
  await waitFor(() => expect(h.put).toHaveBeenCalledWith("t", doc({ "security.lockAction": "vault", [KEY]: true }), 3));
});

test("first save with no stored document uses the server revision", async () => {
  serve(null, 0);
  render(<TpmPolicyToggle teamId="t" />);
  fireEvent.click(await sw());
  await waitFor(() => expect(h.put).toHaveBeenCalledWith("t", doc({ [KEY]: true }), 0));
});

test("turning off removes only that key", async () => {
  serve(doc({ "security.lockAction": "vault", [KEY]: true }), 4);
  render(<TpmPolicyToggle teamId="t" />);
  const s = await sw();
  await waitFor(() => expect(s.getAttribute("aria-checked")).toBe("true"));
  fireEvent.click(s);
  await waitFor(() => expect(h.put).toHaveBeenCalledWith("t", doc({ "security.lockAction": "vault" }), 4));
});

test("a revision conflict is reported, the document re-fetched and the server value shown", async () => {
  serve(doc({}), 1);
  h.put.mockRejectedValueOnce(new PolicyRevisionMismatch());
  render(<TpmPolicyToggle teamId="t" />);
  const s = await sw();
  await waitFor(() => expect(h.get).toHaveBeenCalledTimes(1));
  h.get.mockResolvedValue({ policy: doc({ [KEY]: true }), revision: 2, updated_at: null, updated_by: null });
  fireEvent.click(s);
  await waitFor(() => expect(h.get).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(s.getAttribute("aria-checked")).toBe("true"));
  expect(useNotificationStore.getState().toasts.some((t) => t.severity === "error")).toBe(true);
});

test("a lapsed business plan disables the switch", async () => {
  h.locked = true;
  serve(doc({}), 1);
  render(<TpmPolicyToggle teamId="t" />);
  expect((await sw()).disabled).toBe(true);
});
