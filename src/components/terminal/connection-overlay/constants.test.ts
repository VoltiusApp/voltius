import { describe, expect, test, vi } from "vitest";

vi.mock("@/i18n", () => ({ default: { t: (k: string) => k } }));

const { getDatabaseSteps, getSshSteps } = await import("./constants");

describe("getSshSteps", () => {
  test("lists the knocking step only when asked, after the wake step", () => {
    expect(getSshSteps(true).slice(0, 2).map((s) => s.id)).toEqual(["waking", "knocking"]);
    expect(getSshSteps().map((s) => s.id)).not.toContain("knocking");
  });

  test("the wake step shows only once a wake reports it", () => {
    expect(getSshSteps()[0]).toMatchObject({ id: "waking", lazy: true });
  });
});

describe("getDatabaseSteps", () => {
  test("a container target looks up its address between the jump hosts and the sign-in", () => {
    const ids = (container: boolean) => getDatabaseSteps(false, container).map((s) => s.id);
    expect(ids(true)).toEqual(["waking", "tcp_connected", "resolving_container", "authenticating"]);
    expect(ids(false)).not.toContain("resolving_container");
    const socket = getDatabaseSteps(false, false, true).map((s) => s.id);
    expect(socket).toEqual(["waking", "tcp_connected", "opening_socket", "authenticating"]);
  });
});
