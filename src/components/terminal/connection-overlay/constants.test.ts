import { describe, expect, test, vi } from "vitest";

vi.mock("@/i18n", () => ({ default: { t: (k: string) => k } }));

const { getSshSteps } = await import("./constants");

describe("getSshSteps", () => {
  test("lists the knocking step only when asked, after the wake step", () => {
    expect(getSshSteps(true).slice(0, 2).map((s) => s.id)).toEqual(["waking", "knocking"]);
    expect(getSshSteps().map((s) => s.id)).not.toContain("knocking");
  });

  test("the wake step shows only once a wake reports it", () => {
    expect(getSshSteps()[0]).toMatchObject({ id: "waking", lazy: true });
  });
});
