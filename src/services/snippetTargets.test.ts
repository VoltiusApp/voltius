// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import type { Connection, SnippetTargets } from "@/types";
import { useTeamStore } from "@/stores/teamStore";
import { useVaultStore } from "@/stores/vaultStore";
import { hasSavedTargets, savedTargetHosts, targetBlock } from "./snippetTargets";

const host = (id: string, over: Partial<Connection> = {}): Connection =>
  ({ id, name: id, host: `${id}.lan`, port: 22, username: "u", tags: [], vault_id: "personal", connection_type: "ssh", ...over }) as Connection;
const targets = (connection_ids: string[], tags: string[] = []): { targets: SnippetTargets } => ({ targets: { connection_ids, tags: tags.map((tag) => ({ tag })) } });
const ids = (hosts: Connection[]) => hosts.map((c) => c.id);

const initialTeam = useTeamStore.getState();
const initialVaults = useVaultStore.getState();
afterEach(() => {
  useTeamStore.setState(initialTeam, true);
  useVaultStore.setState(initialVaults, true);
});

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
  });

  it("looks for a tag in one vault only: its own, or the snippet's", () => {
    useTeamStore.setState({ teams: [{ id: "ops", name: "Ops", role_ids: [] }] as never });
    const hosts = [host("mine", { tags: ["prod"] }), host("theirs", { tags: ["prod"], vault_id: "ops" }), host("other", { tags: ["prod"], vault_id: "lab" })];
    const found = (tags: SnippetTargets["tags"], connection_ids: string[] = []) =>
      ids(savedTargetHosts({ targets: { connection_ids, tags }, vault_id: "personal" }, hosts));
    expect(found([{ tag: "prod" }])).toEqual(["mine"]);
    expect(found([{ tag: "prod", vault_id: "ops" }])).toEqual(["theirs"]);
    expect(found([{ tag: "prod" }, { tag: "prod", vault_id: "lab" }])).toEqual(["mine", "other"]);
    expect(found([{ tag: "prod" }], ["other"])).toEqual(["mine", "other"]);
  });

  it("does not switch to the new vault's hosts when the snippet moves, and follows a vault that becomes a team", () => {
    const tagged = { targets: { connection_ids: [], tags: [{ tag: "prod", vault_id: "lab" }] } };
    const hosts = [host("lab", { tags: ["prod"], vault_id: "lab" }), host("team", { tags: ["prod"], vault_id: "ops" })];
    useTeamStore.setState({ teams: [{ id: "ops", name: "Ops", role_ids: [] }] as never });
    expect(savedTargetHosts({ ...tagged, vault_id: "ops" }, hosts)).toEqual([]);
    useVaultStore.setState({ vaults: [{ id: "lab", name: "Lab", teamId: "t-lab" }] as never });
    useTeamStore.setState({ teams: [{ id: "t-lab", name: "Lab", role_ids: [] }] as never });
    expect(ids(savedTargetHosts({ ...tagged, vault_id: "personal" }, [host("lab", { tags: ["prod"], vault_id: "t-lab" })]))).toEqual(["lab"]);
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
