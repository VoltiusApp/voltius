// Offers an uploaded build to the public TestFlight beta: sets up the external
// group and its test information on first use, adds the build, fills "What to
// Test" from CHANGELOG.md and submits it to Beta App Review.
//   node scripts/asc/testflight.mjs [--version 0.88.2 --build 194.1]
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { changelogSection, storeNotes } from "../store/release-notes.mjs";
import { latestBuild, validBuild } from "./release.mjs";

export const GROUP = "Public beta";
export const INTERNAL_GROUP = "Team";
const LOCALE = "en-US";
const WHAT_TO_TEST_LIMIT = 4000;
const listing = JSON.parse(readFileSync(new URL("./listing.json", import.meta.url), "utf8"));

const testInformation = {
  description: "Early builds of Voltius SSH, before they reach the App Store. Send feedback from TestFlight or to contact@voltius.app.",
  feedbackEmail: "contact@voltius.app",
  marketingUrl: listing.marketingUrl,
  privacyPolicyUrl: listing.privacyPolicyUrl,
};
const REVIEW_CONTACT = ["contactFirstName", "contactLastName", "contactPhone", "contactEmail"];

async function upsert(api, existing, type, attributes, relationships) {
  if (existing) {
    const { locale: _, ...changes } = attributes;
    return api.asc("PATCH", `/v1/${type}/${existing.id}`, { data: { type, id: existing.id, attributes: changes } });
  }
  return api.asc("POST", `/v1/${type}`, { data: { type, attributes, relationships } });
}

async function setUpTestInformation(api, appId) {
  const app = { app: { data: { type: "apps", id: appId } } };
  const locs = (await api.get(`/v1/apps/${appId}/betaAppLocalizations`)).data;
  await upsert(api, locs.find((l) => l.attributes.locale === LOCALE), "betaAppLocalizations", { locale: LOCALE, ...testInformation }, app);

  const detail = (await api.get(`/v1/apps/${appId}/betaAppReviewDetail`)).data;
  if (REVIEW_CONTACT.every((k) => detail.attributes[k])) return;
  // Beta App Review needs the same contact as App Review, which ASC only holds per version.
  const version = (await api.get(`/v1/apps/${appId}/appStoreVersions?filter[platform]=IOS&limit=1`)).data[0];
  const review = version && (await api.get(`/v1/appStoreVersions/${version.id}/appStoreReviewDetail`)).data;
  if (!review || !REVIEW_CONTACT.every((k) => review.attributes[k])) throw new Error("no App Review contact to copy into the Beta App Review details");
  const attributes = Object.fromEntries(REVIEW_CONTACT.map((k) => [k, review.attributes[k]]));
  await api.asc("PATCH", `/v1/betaAppReviewDetails/${detail.id}`, {
    data: { type: "betaAppReviewDetails", id: detail.id, attributes: { ...attributes, notes: review.attributes.notes ?? "", demoAccountRequired: false } },
  });
}

async function group(api, appId, name, attributes) {
  const found = (await api.get(`/v1/betaGroups?filter[app]=${appId}&filter[name]=${encodeURIComponent(name)}`)).data[0];
  if (found) return found;
  return (await api.asc("POST", "/v1/betaGroups", {
    data: {
      type: "betaGroups",
      attributes: { name, feedbackEnabled: true, ...attributes },
      relationships: { app: { data: { type: "apps", id: appId } } },
    },
  })).data;
}

/** Apple answers 409 when it refuses a public link before a build has passed Beta App Review. */
async function tolerating409(step, log, what) {
  try {
    return await step();
  } catch (e) {
    if (e.status !== 409) throw e;
    log(`${what}: ${e.message}`);
  }
}

/** `api` is { asc(method, path, body), get(path) } from client.mjs. Returns the public link, or null until Apple allows one. */
export async function testflight(api, { appId, version, build, changelog = "", pollMs = 60_000, timeoutMs = 90 * 60_000, sleep, log = console.log }) {
  const wait = sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  if (!version) ({ version, build } = await latestBuild(api, appId));
  const b = await validBuild(api, { appId, version, build, pollMs, timeoutMs, wait, log });

  await setUpTestInformation(api, appId);
  // Team members added to the internal group get every build at once, without Beta App Review.
  await group(api, appId, INTERNAL_GROUP, { isInternalGroup: true, hasAccessToAllBuilds: true });
  let pub = await group(api, appId, GROUP);
  await api.asc("POST", `/v1/betaGroups/${pub.id}/relationships/builds`, { data: [{ type: "builds", id: b.id }] });

  const section = changelogSection(changelog, version);
  if (section) {
    const locs = (await api.get(`/v1/builds/${b.id}/betaBuildLocalizations`)).data;
    await upsert(api, locs.find((l) => l.attributes.locale === LOCALE), "betaBuildLocalizations",
      { locale: LOCALE, whatsNew: storeNotes(section, WHAT_TO_TEST_LIMIT) }, { build: { data: { type: "builds", id: b.id } } });
  }

  const review = (await api.get(`/v1/builds/${b.id}/buildBetaDetail`)).data.attributes.externalBuildState;
  if (review === "READY_FOR_BETA_SUBMISSION") {
    await api.asc("POST", "/v1/betaAppReviewSubmissions", {
      data: { type: "betaAppReviewSubmissions", relationships: { build: { data: { type: "builds", id: b.id } } } },
    });
  } else {
    log(`Beta App Review: build is ${review}`);
  }

  if (!pub.attributes.publicLinkEnabled) {
    const enabled = await tolerating409(() => api.asc("PATCH", `/v1/betaGroups/${pub.id}`, {
      data: { type: "betaGroups", id: pub.id, attributes: { publicLinkEnabled: true, publicLinkLimitEnabled: false } },
    }), log, "public link");
    if (enabled) pub = enabled.data;
  }
  const link = pub.attributes.publicLinkEnabled ? pub.attributes.publicLink : null;
  log(`${version} (${build}) is in "${GROUP}"; public link: ${link ?? "not yet, Apple enables it once a build passes Beta App Review"}`);
  return link;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { values: o } = parseArgs({ options: { version: { type: "string" }, build: { type: "string" } } });
  if (!o.version !== !o.build) throw new Error("--version and --build go together");
  const client = await import("./client.mjs");
  await testflight(client, {
    appId: (await client.app()).id,
    version: o.version,
    build: o.build,
    changelog: readFileSync("CHANGELOG.md", "utf8"),
  });
}
