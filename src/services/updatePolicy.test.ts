// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/invoke", () => ({ invoke: vi.fn() }));
vi.mock("@/services/cliBridge", () => ({ applyCliPending: vi.fn(), writeCliMirror: vi.fn() }));
vi.mock("@/i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("@/services/saveFile", () => ({ notify: vi.fn() }));

import { UPDATES_AUTO_DOWNLOAD_KEY, UPDATES_CHECK_KEY, updateChecksOff } from "./updatePolicy";
import { isEnforcedLock } from "@/stores/policyStore";
import { resetPolicy, withPolicy } from "@/test/policy";

describe("updatePolicy", () => {
  beforeEach(() => resetPolicy());

  it("turns checks off only when the machine policy holds false", () => {
    expect(updateChecksOff()).toBe(false);
    withPolicy({ [UPDATES_CHECK_KEY]: true });
    expect(updateChecksOff()).toBe(false);
    withPolicy({ [UPDATES_CHECK_KEY]: false });
    expect(updateChecksOff()).toBe(true);
  });

  it("locks the auto-download toggle to the policy value", () => {
    expect(isEnforcedLock(UPDATES_AUTO_DOWNLOAD_KEY)).toBe(false);
    withPolicy({ [UPDATES_AUTO_DOWNLOAD_KEY]: false });
    expect(isEnforcedLock(UPDATES_AUTO_DOWNLOAD_KEY)).toBe(true);
  });});
