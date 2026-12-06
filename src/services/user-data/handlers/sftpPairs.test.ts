// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/services/sync", () => ({ scheduleSync: vi.fn() }));

import { sftpPairsHandler } from "./sftpPairs";
import { mergeUserDataBundle } from "../registry";
import type { UserDataBundle } from "../formats";
import { savedPairs, type PairBody, type PairsSection } from "@/services/sftpPairs";
import { useSftpPairsStore } from "@/stores/sftpPairsStore";

const ago = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();
const T1 = ago(3);
const T2 = ago(2);
const T3 = ago(1);

const body = (name: string, path = "/srv/app"): PairBody => ({
  name,
  left: { kind: "remote", connectionId: "c-dev", path },
  right: { kind: "local", path: "/home/u" },
});
const row = (name: string, updatedAt: string, path?: string) => ({ ...body(name, path), updatedAt });
const merge = (local: unknown, remote: unknown) =>
  sftpPairsHandler.merge(local, remote, "", "") as { value: PairsSection; updated: boolean };
const names = (section: PairsSection) => savedPairs(section).map((p) => p.name);

beforeEach(() => useSftpPairsStore.setState({ rows: {} }));

describe("two devices", () => {
  test("pairs saved on each device are both kept", () => {
    const { value, updated } = merge({ a: row("dev", T1) }, { b: row("staging", T2) });
    expect(names(value)).toEqual(["dev", "staging"]);
    expect(updated).toBe(true);
  });

  test("the later edit of the same pair wins", () => {
    expect(names(merge({ a: row("dev", T1) }, { a: row("dev box", T2) }).value)).toEqual(["dev box"]);
    expect(merge({ a: row("dev box", T2) }, { a: row("dev", T1) })).toMatchObject({ updated: false });
  });

  test("a pair deleted on one device goes on the other, where it pointed included", async () => {
    const { value, updated } = merge({ a: row("dev", T1) }, { a: { updatedAt: T1, deletedAt: T2 } });
    expect(updated).toBe(true);

    await sftpPairsHandler.import(value);

    expect(savedPairs(useSftpPairsStore.getState().rows)).toEqual([]);
    expect(JSON.stringify(sftpPairsHandler.export())).not.toContain("/srv/app");
  });

  test("a pair repointed after the other device deleted it comes back", () => {
    const { value } = merge({ a: { updatedAt: T1, deletedAt: T2 } }, { a: row("dev", T3, "/srv/next") });
    expect(savedPairs(value)).toEqual([{ id: "a", ...body("dev", "/srv/next") }]);
  });

  test("a section this version cannot read changes nothing", () => {
    const local = { a: row("dev", T1) };
    expect(merge(local, { a: { name: "dev", updatedAt: T2, left: { kind: "s3" }, right: { kind: "s3" } } })).toEqual({ value: local, updated: false });
    expect(merge(local, "pairs")).toEqual({ value: local, updated: false });
  });
});

describe("in the settings bundle", () => {
  const bundle = (sections: UserDataBundle["sections"]): UserDataBundle =>
    ({ type: "voltius-user-data", version: 2, exported_at: T3, sections });

  test("a device on a version without pairs does not take them away", () => {
    const local = bundle({ sftpPairs: { data: { a: row("dev", T1) }, updated_at: T1 } });
    const fromOlderVersion = bundle({ themes: { data: { activeThemeId: "x", customThemes: [] }, updated_at: T3 } });

    const { merged, updatedKeys } = mergeUserDataBundle(local, fromOlderVersion);

    expect(names(merged.sections.sftpPairs.data as PairsSection)).toEqual(["dev"]);
    expect(updatedKeys).not.toContain("sftpPairs");
  });

  test("pairs arriving on a device that has none are applied", () => {
    const remote = bundle({ sftpPairs: { data: { a: row("dev", T1) }, updated_at: T1 } });

    const { merged, updatedKeys } = mergeUserDataBundle(bundle({}), remote);

    expect(updatedKeys).toContain("sftpPairs");
    expect(names(merged.sections.sftpPairs.data as PairsSection)).toEqual(["dev"]);
  });
});

describe("export and import", () => {
  test("what one device exports, another imports as the same pairs", async () => {
    const id = useSftpPairsStore.getState().save(body("dev"));
    const exported = JSON.parse(JSON.stringify(sftpPairsHandler.export()));
    useSftpPairsStore.setState({ rows: {} });

    await sftpPairsHandler.import(exported);

    expect(savedPairs(useSftpPairsStore.getState().rows)).toEqual([{ id, ...body("dev") }]);
  });

  test("the timestamp is the newest row's, deletions included", () => {
    expect(sftpPairsHandler.getTimestamp()).toBe(new Date(0).toISOString());
    useSftpPairsStore.setState({ rows: { a: row("dev", T1), b: { updatedAt: T1, deletedAt: T3 } } });
    expect(sftpPairsHandler.getTimestamp()).toBe(T3);
  });

  test("describes itself by its live pairs", () => {
    useSftpPairsStore.setState({ rows: { a: row("dev", T1), b: { updatedAt: T1, deletedAt: T3 } } });
    expect(sftpPairsHandler.describe()).toBe("1 saved pair");
  });
});
