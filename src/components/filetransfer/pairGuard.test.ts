import { expect, test, vi } from "vitest";

vi.mock("@/services/teamConnectionIds", () => ({ isTeamConnection: (id: string) => id === "c-team" }));

import { unsavable } from "./pairGuard";

const own = { kind: "remote", connectionId: "c-own", path: "/srv" } as const;
const team = { kind: "remote", connectionId: "c-team", path: "/srv" } as const;

test("the panes cannot be kept as a pair until both sides are connected", () => {
  expect(unsavable(null)).toBe("needsBothSides");
  expect(unsavable({ left: own, right: { kind: "local", path: "/home/u" } })).toBeNull();
});

test("a team host on either side keeps the pair from being saved", () => {
  expect(unsavable({ left: own, right: team })).toBe("noTeamHosts");
  expect(unsavable({ left: team, right: own })).toBe("noTeamHosts");
});

test("panes already kept as a pair cannot be saved again", () => {
  const ends = { left: own, right: { kind: "local", path: "/home/u" } } as const;
  expect(unsavable(ends, [ends])).toBe("alreadySaved");
  expect(unsavable(ends, [{ ...ends, right: { kind: "local", path: "/tmp" } }])).toBeNull();
});
