import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without type declarations
import { GROUP, INTERNAL_GROUP, testflight } from "../scripts/asc/testflight.mjs";

const CHANGELOG = `## [0.88.2] - 2026-11-29

### Fixed

- LXC tabs survive closing the PVE tab (#970)
`;

const CONTACT = { contactFirstName: "A", contactLastName: "B", contactPhone: "+33 1", contactEmail: "a@b.c" };

function fakeAsc({
  group = null as null | { id: string; attributes: { publicLinkEnabled: boolean; publicLink: string | null } },
  betaContact = {} as Record<string, string>,
  submitted = false as boolean,
  linkRefused = false,
} = {}) {
  const writes: Array<{ method: string; path: string; body: any }> = [];
  const api = {
    async get(path: string) {
      if (path.startsWith("/v1/builds?")) return { data: [{ id: "b1", attributes: { processingState: "VALID", usesNonExemptEncryption: true } }] };
      if (path.endsWith("/betaAppLocalizations")) return { data: [] };
      if (path.endsWith("/betaAppReviewDetail")) return { data: { id: "brd", attributes: betaContact } };
      if (path.includes("/appStoreVersions?")) return { data: [{ id: "v1" }] };
      if (path.endsWith("/appStoreReviewDetail")) return { data: { attributes: { ...CONTACT, notes: "notes" } } };
      if (path.startsWith("/v1/betaGroups?")) {
        if (path.includes(`filter[name]=${encodeURIComponent(INTERNAL_GROUP)}`)) return { data: group ? [{ id: "g-team" }] : [] };
        return { data: group ? [group] : [] };
      }
      if (path.endsWith("/buildBetaDetail")) return { data: { attributes: { externalBuildState: submitted ? "WAITING_FOR_BETA_REVIEW" : "READY_FOR_BETA_SUBMISSION" } } };
      if (path.endsWith("/betaBuildLocalizations")) return { data: [{ id: "bl", attributes: { locale: "en-US" } }] };
      throw new Error(`unexpected GET ${path}`);
    },
    async asc(method: string, path: string, body: any) {
      writes.push({ method, path, body });
      if (path === "/v1/betaGroups") {
        const internal = body.data.attributes.isInternalGroup;
        return { data: { id: internal ? "g-team" : "g-new", attributes: { publicLinkEnabled: false, publicLink: null } } };
      }
      if (path === "/v1/betaGroups/g-new" && method === "PATCH") {
        if (linkRefused) throw Object.assign(new Error("no approved build"), { status: 409 });
        return { data: { id: "g-new", attributes: { publicLinkEnabled: true, publicLink: "https://testflight.apple.com/join/abc" } } };
      }
      return { data: {} };
    },
  };
  return { api, writes };
}

const run = (api: unknown) =>
  testflight(api, { appId: "app1", version: "0.88.2", build: "194.1", changelog: CHANGELOG, sleep: async () => {}, log: () => {} });
const calls = (writes: Array<{ method: string; path: string }>) => writes.map((w) => `${w.method} ${w.path}`);

describe("testflight", () => {
  it("sets up the public group on first use, adds the build and submits it", async () => {
    const { api, writes } = fakeAsc();
    expect(await run(api)).toBe("https://testflight.apple.com/join/abc");
    expect(calls(writes)).toEqual([
      "POST /v1/betaAppLocalizations",
      "PATCH /v1/betaAppReviewDetails/brd",
      "POST /v1/betaGroups",
      "POST /v1/betaGroups",
      "POST /v1/betaGroups/g-new/relationships/builds",
      "PATCH /v1/betaBuildLocalizations/bl",
      "POST /v1/betaAppReviewSubmissions",
      "PATCH /v1/betaGroups/g-new",
    ]);
    expect(writes[0].body.data.attributes).toMatchObject({ locale: "en-US", feedbackEmail: "contact@voltius.app", privacyPolicyUrl: "https://voltius.app/privacy" });
    expect(writes[1].body.data.attributes).toEqual({ ...CONTACT, notes: "notes", demoAccountRequired: false });
    expect(writes[2].body.data.attributes).toEqual({ name: INTERNAL_GROUP, feedbackEnabled: true, isInternalGroup: true, hasAccessToAllBuilds: true });
    expect(writes[3].body.data.attributes.name).toBe(GROUP);
    expect(writes[4].body).toEqual({ data: [{ type: "builds", id: "b1" }] });
    expect(writes[5].body.data.attributes).toEqual({ whatsNew: "• LXC tabs survive closing the PVE tab" });
  });

  it("keeps existing groups and contact, and leaves a build already in review alone", async () => {
    const group = { id: "g1", attributes: { publicLinkEnabled: true, publicLink: "https://testflight.apple.com/join/xyz" } };
    const { api, writes } = fakeAsc({ group, betaContact: CONTACT, submitted: true });
    expect(await run(api)).toBe("https://testflight.apple.com/join/xyz");
    expect(calls(writes)).toEqual([
      "POST /v1/betaAppLocalizations",
      "POST /v1/betaGroups/g1/relationships/builds",
      "PATCH /v1/betaBuildLocalizations/bl",
    ]);
  });

  it("returns no link while Apple refuses one before the first approval", async () => {
    const { api } = fakeAsc({ linkRefused: true });
    expect(await run(api)).toBeNull();
  });
});
