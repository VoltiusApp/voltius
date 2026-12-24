import { describe, expect, it } from "vitest";
import { withReplacedKeys } from "./replacedKeys";
import { mergeMachineAndTeam } from "./mergeLayers";

const OLD = "appSettings.toggles.auto-forward";
const NEW = "appSettings.detectedPorts";

describe("withReplacedKeys", () => {
  it("reads the old toggle as the matching mode", () => {
    expect(withReplacedKeys({ [OLD]: false })).toEqual({ [NEW]: "off" });
    expect(withReplacedKeys({ [OLD]: true })).toEqual({ [NEW]: "auto" });
  });

  it("keeps an explicit new key over the old one", () => {
    expect(withReplacedKeys({ [OLD]: true, [NEW]: "ask" })).toEqual({ [NEW]: "ask" });
  });

  it("carries the sync rule over unchanged", () => {
    expect(withReplacedKeys({ [`sync.settings.${OLD}`]: false })).toEqual({ [`sync.settings.${NEW}`]: false });
  });
});

it("a machine policy written for older versions still locks forwarding off", () => {
  const { policy } = mergeMachineAndTeam({ [OLD]: false }, { policy: {}, teams: {}, issues: [] });
  expect(policy).toEqual({ [NEW]: "off" });
});
