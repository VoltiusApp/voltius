// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/invoke", () => ({ invoke: vi.fn() }));
vi.mock("@/services/cliBridge", () => ({ applyCliPending: vi.fn(), writeCliMirror: vi.fn() }));
vi.mock("@/i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("@/services/saveFile", () => ({ notify: vi.fn() }));

import { TPM_POLICY_KEY, requiresTpm, tpmTeams } from "./tpmPolicy";
import { resetPolicy, withPolicy, withTeamPolicy } from "@/test/policy";

describe("tpmPolicy", () => {
  beforeEach(() => resetPolicy());

  it("is true only when the policy holds true", () => {
    expect(TPM_POLICY_KEY).toBe("security.systemAuthRequireTpm");
    withPolicy({ [TPM_POLICY_KEY]: true });
    expect(requiresTpm()).toBe(true);
  });

  it("is false for false or nothing", () => {
    expect(requiresTpm()).toBe(false);
    withPolicy({ [TPM_POLICY_KEY]: false });
    expect(requiresTpm()).toBe(false);
  });

  it("names the teams that require it", () => {
    expect(tpmTeams()).toEqual([]);
    withTeamPolicy({ [TPM_POLICY_KEY]: true });
    expect(tpmTeams()).toEqual(["Acme"]);
  });
});
