// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import type { Connection, SnippetTargets } from "@/types";
import { useTeamStore } from "@/stores/teamStore";
import { hasSavedTargets, savedTargetHosts, targetBlock } from "./snippetTargets";

const host = (id: string, over: Partial<Connection> = {}): Connection =>
  ({ id, name: id, host: `${id}.lan`, port: 22, username: "u", tags: [], vault_id: "personal", connection_type: "ssh", ...over }) as Connection;
const targets = (connection_ids: string[], tags: string[] = []): { targets: SnippetTargets } => ({ targets: { connection_ids, tags } });
const ids = (hosts: Connection[]) => hosts.map((c) => c.id);

const initialTeam = useTeamStore.getState();
afterEach(() => useTeamStore.setState(initialTeam, true));

describe("savedTargetHosts", () => {
  it("adds up picked and tagged hosts, each once", () => {
    const hosts = [host("web", { tags: ["prod"] }), host("db", { tags: ["prod"] }), host("nas"), host("other")];
    expect(ids(savedTargetHosts(targets(["nas", "web"], ["prod"]), hosts))).toEqual(["web", "db", "nas"]);
  });

  it("leaves out deleted hosts and hosts without a shell", () => {
    const hosts = [host("gone", { tags: ["prod"], deleted_at: "2026-01-01" }), host("screen", { tags: ["prod"], connection_type: "rdp" })];
    expect(savedTargetHosts(targets([], ["prod"]), hosts)).toEqual([]);
  });

  it("keeps a team snippet inside its team, whatever the tags", () => {
    useTeamStore.setState({ teams: [{ id: "ops", name: "Ops", role_ids: [] }] as never });
    const hosts = [host("mine", { tags: ["prod"] }), host("theirs", { tags: ["prod"], vault_id: "ops" })];
    expect(ids(savedTargetHosts({ ...targets(["mine"], ["prod"]), vault_id: "ops" }, hosts))).toEqual(["theirs"]);
    expect(ids(savedTargetHosts({ ...targets([], ["prod"]), vault_id: "personal" }, hosts))).toEqual(["mine", "theirs"]);
  });
});

describe("targetBlock", () => {
  it("lets a snippet without targets run anywhere", () => {
    expect(targetBlock({}, "web", [host("web")])).toBeNull();
  });

  it("allows only the saved hosts, and never a tab without a host", () => {
    const hosts = [host("web"), host("db")];
    expect(targetBlock(targets(["web"]), "web", hosts)).toBeNull();
    expect(targetBlock(targets(["web"]), "db", hosts)).toContain("web");
    expect(targetBlock(targets(["web"]), undefined, hosts)).toContain("web");
  });

  it("stays blocked everywhere once its hosts are gone", () => {
    expect(hasSavedTargets(targets(["gone"]))).toBe(true);
    expect(targetBlock(targets(["gone"]), "web", [host("web")])).toBeTruthy();
    expect(targetBlock(targets([]), "web", [host("web")])).toBeTruthy();
  });
});
