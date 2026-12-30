// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const sftpUpload = vi.fn(async (..._a: unknown[]) => {});
const sftpDownload = vi.fn(async (..._a: unknown[]) => {});
const sftpUploadDirTar = vi.fn(async (..._a: unknown[]) => {});
const sftpDownloadDirTar = vi.fn(async (..._a: unknown[]) => {});
const sftpClose = vi.fn(async (..._a: unknown[]) => {});
const sftpExists = vi.fn(async (..._a: unknown[]) => false);
const fsExists = vi.fn(async (..._a: unknown[]) => false);
const fsRename = vi.fn(async (..._a: unknown[]) => {});
const sftpRename = vi.fn(async (..._a: unknown[]) => {});
const fsDelete = vi.fn(async (..._a: unknown[]) => {});
const sftpDelete = vi.fn(async (..._a: unknown[]) => {});
const sftpTransfer = vi.fn(async (..._a: unknown[]) => {});
const sftpCancelTransfer = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/services/sftp", () => ({
  sftpUpload: (...a: unknown[]) => sftpUpload(...a),
  sftpDownload: (...a: unknown[]) => sftpDownload(...a),
  sftpUploadDirTar: (...a: unknown[]) => sftpUploadDirTar(...a),
  sftpDownloadDirTar: (...a: unknown[]) => sftpDownloadDirTar(...a),
  sftpClose: (...a: unknown[]) => sftpClose(...a),
  sftpExists: (...a: unknown[]) => sftpExists(...a),
  fsExists: (...a: unknown[]) => fsExists(...a),
  fsRename: (...a: unknown[]) => fsRename(...a),
  sftpRename: (...a: unknown[]) => sftpRename(...a),
  fsDelete: (...a: unknown[]) => fsDelete(...a),
  sftpDelete: (...a: unknown[]) => sftpDelete(...a),
  sftpTransfer: (...a: unknown[]) => sftpTransfer(...a),
  sftpCancelTransfer: (...a: unknown[]) => sftpCancelTransfer(...a),
}));
vi.mock("@/components/filetransfer/SFTPTypes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/filetransfer/SFTPTypes")>()),
  genId: () => "tid",
}));

const resolveSftpIdForTarget = vi.fn(async (..._a: unknown[]) => "fake-sftp-id");
vi.mock("@/services/sftpTarget", () => ({
  resolveSftpIdForTarget: (...a: unknown[]) => resolveSftpIdForTarget(...a),
}));

const readClipboard = vi.fn(async (..._a: unknown[]) => "PASTED");
vi.mock("@/utils/clipboard", () => ({ readClipboard: (...a: unknown[]) => readClipboard(...a) }));

import { runTransferStep, defaultTransferOps, transferRemoteNeeds, executeSequenceForTargets, runSnippetSequence, previewSnippetSequence, buildSummaryMessage, buildTargetContext, resolveTerminalTargets } from "./snippetSequence";
import type { SequencePrompt, SequenceRunResult } from "./snippetSequence";
import type { Connection, TerminalSession } from "@/types";
import type { Snippet } from "@/types";
import type { LeafStep } from "./snippetFlatten";
import { useConnectionStore } from "@/stores/connectionStore";
import { useSnippetStore } from "@/stores/snippetStore";

function mkConn(over: Partial<Connection>): Connection {
  return {
    id: "c", host: "h", port: 22, username: "u", auth_type: "password",
    tags: [], created_at: "", last_used_at: null, vault_id: "personal", ...over,
  } as Connection;
}

function sess(over: Partial<TerminalSession>): TerminalSession {
  return { id: "s", connectionId: "c", connectionName: "n", status: "connected", type: "ssh", ...over } as TerminalSession;
}

const immediateSubscribe = () => () => {};

beforeEach(() => {
  sftpUpload.mockClear(); sftpDownload.mockClear(); sftpUploadDirTar.mockClear();
  sftpDownloadDirTar.mockClear(); sftpClose.mockClear(); resolveSftpIdForTarget.mockClear();
  readClipboard.mockClear();
  sftpExists.mockClear(); fsExists.mockClear(); fsRename.mockClear();
  sftpRename.mockClear(); fsDelete.mockClear(); sftpDelete.mockClear(); sftpTransfer.mockClear();
});

describe("runTransferStep", () => {
  const CH = { remoteSftpId: "R1", remoteSftpId2: "R2" };
  function ops(over: Partial<typeof defaultTransferOps> = {}) {
    return {
      fsExists: vi.fn(async () => false),
      sftpExists: vi.fn(async () => false),
      fsRename: vi.fn(async () => {}),
      sftpRename: vi.fn(async () => {}),
      fsDelete: vi.fn(async () => {}),
      sftpDelete: vi.fn(async () => {}),
      transferItem: vi.fn(async () => {}),
      sftpCancelTransfer: vi.fn(async () => {}),
      ...over,
    };
  }
  const step = (over: Record<string, unknown>) => ({
    kind: "transfer" as const, from: "local" as const, to: "remote" as const,
    from_path: "/s", to_path: "/d", is_dir: false, mode: "copy" as const, on_conflict: "overwrite" as const,
    ...over,
  });

  it("copies via transferItem with the right channels (local→remote)", async () => {
    const o = ops();
    const outcome = await runTransferStep(step({}), CH, o);
    expect(outcome).toBe("done");
    expect(o.transferItem).toHaveBeenCalledWith(expect.objectContaining({
      from: "local", to: "remote", dstSftpId: "R1", srcSftpId: undefined, srcPath: "/s", dstPath: "/d",
    }));
  });

  it("remote→remote copy uses two distinct channels", async () => {
    const o = ops();
    await runTransferStep(step({ from: "remote", to: "remote" }), CH, o);
    expect(o.transferItem).toHaveBeenCalledWith(expect.objectContaining({ srcSftpId: "R1", dstSftpId: "R2" }));
  });

  it("same-side move renames instead of copying (remote→remote)", async () => {
    const o = ops();
    await runTransferStep(step({ from: "remote", to: "remote", mode: "move" }), CH, o);
    expect(o.sftpRename).toHaveBeenCalledWith("R1", "/s", "/d");
    expect(o.transferItem).not.toHaveBeenCalled();
  });

  it("same-side move renames locally (local→local)", async () => {
    const o = ops();
    await runTransferStep(step({ from: "local", to: "local", mode: "move" }), CH, o);
    expect(o.fsRename).toHaveBeenCalledWith("/s", "/d");
  });

  it("cross-side move copies then deletes the source", async () => {
    const o = ops();
    await runTransferStep(step({ from: "remote", to: "local", mode: "move" }), CH, o);
    expect(o.transferItem).toHaveBeenCalled();
    expect(o.sftpDelete).toHaveBeenCalledWith("R1", "/s");
  });

  it("a stop cancels the running transfer and keeps the source of a move", async () => {
    const stop = new AbortController();
    const o = ops({ transferItem: vi.fn(async () => { stop.abort(); }) });
    await expect(runTransferStep(step({ from: "remote", to: "local", mode: "move" }), CH, o, stop.signal)).rejects.toThrow();
    expect(o.sftpCancelTransfer).toHaveBeenCalledWith("tid");
    expect(o.sftpDelete).not.toHaveBeenCalled();
  });

  it("a stop lets a local copy finish, as half of it would stay behind", async () => {
    const stop = new AbortController();
    const o = ops({ transferItem: vi.fn(async () => { stop.abort(); }) });
    await expect(runTransferStep(step({ to: "local" }), CH, o, stop.signal)).rejects.toThrow();
    expect(o.sftpCancelTransfer).not.toHaveBeenCalled();
  });

  it("a stop while the destination is checked leaves it alone", async () => {
    const stop = new AbortController();
    const o = ops({ sftpExists: vi.fn(async () => { stop.abort(); return true; }) });
    await expect(runTransferStep(step({ from: "remote", mode: "move" }), CH, o, stop.signal)).rejects.toThrow();
    expect(o.sftpDelete).not.toHaveBeenCalled();
    expect(o.sftpRename).not.toHaveBeenCalled();
  });

  it("cross-side move does not delete the source when the transfer fails", async () => {
    const o = ops({ transferItem: vi.fn(async () => { throw new Error("boom"); }) });
    await expect(runTransferStep(step({ from: "remote", to: "local", mode: "move" }), CH, o)).rejects.toThrow("boom");
    expect(o.sftpDelete).not.toHaveBeenCalled();
    expect(o.fsDelete).not.toHaveBeenCalled();
  });

  it("on_conflict skip returns 'skipped' and does nothing when dest exists", async () => {
    const o = ops({ sftpExists: vi.fn(async () => true) });
    const outcome = await runTransferStep(step({ on_conflict: "skip" }), CH, o);
    expect(outcome).toBe("skipped");
    expect(o.transferItem).not.toHaveBeenCalled();
  });

  it("on_conflict fail throws when dest exists", async () => {
    const o = ops({ sftpExists: vi.fn(async () => true) });
    await expect(runTransferStep(step({ on_conflict: "fail" }), CH, o)).rejects.toThrow();
  });

  it("overwrite move-rename deletes the existing destination first", async () => {
    const o = ops({ sftpExists: vi.fn(async () => true) });
    await runTransferStep(step({ from: "remote", to: "remote", mode: "move" }), CH, o);
    expect(o.sftpDelete).toHaveBeenCalledWith("R1", "/d");
    expect(o.sftpRename).toHaveBeenCalledWith("R1", "/s", "/d");
    expect(vi.mocked(o.sftpDelete).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(o.sftpRename).mock.invocationCallOrder[0]);
  });

  it("R→R move honors skip using the primary channel (no second channel)", async () => {
    const o = ops({ sftpExists: vi.fn(async () => true) });
    const outcome = await runTransferStep(step({ from: "remote", to: "remote", mode: "move", on_conflict: "skip" }), { remoteSftpId: "R1", remoteSftpId2: null }, o);
    expect(outcome).toBe("skipped");
    expect(o.sftpRename).not.toHaveBeenCalled();
    expect(o.sftpExists).toHaveBeenCalledWith("R1", "/d");
  });

  it("R→R move honors fail using the primary channel (no second channel)", async () => {
    const o = ops({ sftpExists: vi.fn(async () => true) });
    await expect(runTransferStep(step({ from: "remote", to: "remote", mode: "move", on_conflict: "fail" }), { remoteSftpId: "R1", remoteSftpId2: null }, o)).rejects.toThrow();
  });
});

describe("transferRemoteNeeds", () => {
  const t = (over: Record<string, unknown>) => ({ kind: "transfer" as const, from: "local", to: "remote", from_path: "", to_path: "", is_dir: false, mode: "copy", on_conflict: "overwrite", ...over } as LeafStep);
  it("no remote for local-only steps", () => {
    expect(transferRemoteNeeds([t({ from: "local", to: "local" })])).toEqual({ needsRemote: false, needsSecond: false });
  });
  it("second channel only for remote→remote copy", () => {
    expect(transferRemoteNeeds([t({ from: "remote", to: "remote", mode: "copy" })])).toEqual({ needsRemote: true, needsSecond: true });
    expect(transferRemoteNeeds([t({ from: "remote", to: "remote", mode: "move" })])).toEqual({ needsRemote: true, needsSecond: false });
  });
});

describe("executeSequenceForTargets", () => {
  it("isolates target failures and reports per-target outcome", async () => {
    const good = { runScript: vi.fn(async () => {}), runTransfer: vi.fn(async () => {}), close: vi.fn(async () => {}) };
    const bad = { runScript: vi.fn(async () => { throw new Error("perm denied"); }), runTransfer: vi.fn(async () => {}), close: vi.fn(async () => {}) };
    const leaf = [{ kind: "script", content: "x" }] as const;
    const res = await executeSequenceForTargets(
      [
        { label: "web-1", steps: leaf as never, exec: good },
        { label: "web-2", steps: leaf as never, exec: bad },
      ],
    );
    expect(res.targets.find((t) => t.label === "web-1")?.ok).toBe(true);
    expect(res.targets.find((t) => t.label === "web-2")?.ok).toBe(false);
    expect(res.targets.find((t) => t.label === "web-2")?.error).toMatch(/perm denied/);
    expect(good.runScript).toHaveBeenCalledWith("x");
  });
});

describe("buildTargetContext — per-target dynamic resolution", () => {
  const conn = (over: Partial<Connection>): Connection => ({
    id: "c", host: "h", port: 22, username: "u", auth_type: "password",
    tags: [], created_at: "", last_used_at: null, vault_id: "personal", ...over,
  } as Connection);

  it("resolves connection host/username/name per target", () => {
    const t2 = buildTargetContext({ kind: "connection", connection: conn({ host: "h2", username: "u2", name: "n2" }) });
    const t3 = buildTargetContext({ kind: "connection", connection: conn({ host: "h3", username: "u3" }) });
    expect(t2.connectionHost).toBe("h2");
    expect(t2.connectionUsername).toBe("u2");
    expect(t2.connectionName).toBe("n2");
    // A second fan-out target resolves {{connection.host}} to ITS own host, not h2.
    expect(t3.connectionHost).toBe("h3");
    expect(t3.connectionName).toBe("h3"); // falls back to host when name unset
    expect(t2.connectionPort).toBe(22);
  });

  it("prefers a session target's captured context over the store lookup", () => {
    // A post-command's session row is already gone; without the capture the store
    // lookup falls back to the local-shell context.
    const gone = buildTargetContext({ kind: "session", sessionId: "dead", sessionType: "ssh" }, { clipboard: "cb" });
    expect(gone.connectionHost).toBe("localhost");

    const captured = buildTargetContext(
      {
        kind: "session", sessionId: "dead", sessionType: "ssh",
        context: { connectionHost: "h9", connectionUsername: "u9", connectionName: "web-09" },
      },
      { clipboard: "cb" },
    );
    expect(captured).toEqual({
      connectionHost: "h9", connectionUsername: "u9", connectionName: "web-09", clipboard: "cb",
    });
  });
});

describe("runSnippetSequence — sftp channel lifecycle", () => {
  function transferSnippet(): Snippet {
    return {
      id: "s1",
      name: "xfer",
      steps: [{ kind: "transfer", from: "local", to: "remote", from_path: "/l", to_path: "/r", is_dir: false, mode: "copy", on_conflict: "overwrite" }],
      tags: [],
      favorite: false,
      only_for_connection_tags: [],
      only_for_distros: [],
      created_at: "", updated_at: "", vault_id: "personal", clocks: {},
    };
  }

  it("closes a session-opened sftp channel after a transfer run", async () => {
    const res = await runSnippetSequence(
      transferSnippet(),
      [{ kind: "session", sessionId: "sess-1", sessionType: "ssh" }],
      () => {},
    );
    expect(res).not.toBe("prompting");
    expect(sftpUpload).toHaveBeenCalledWith({ sftpId: "fake-sftp-id", localPath: "/l", remotePath: "/r", transferId: "tid" });
    expect(sftpClose).toHaveBeenCalledWith("fake-sftp-id");
  });

  function remoteCopySnippet(): Snippet {
    return {
      id: "s2",
      name: "r2r-copy",
      steps: [{ kind: "transfer", from: "remote", to: "remote", from_path: "/a", to_path: "/b", is_dir: false, mode: "copy", on_conflict: "overwrite" }],
      tags: [],
      favorite: false,
      only_for_connection_tags: [],
      only_for_distros: [],
      created_at: "", updated_at: "", vault_id: "personal", clocks: {},
    };
  }

  it("closes both sftp channels after a remote→remote copy run", async () => {
    const res = await runSnippetSequence(
      remoteCopySnippet(),
      [{ kind: "session", sessionId: "sess-1", sessionType: "ssh" }],
      () => {},
    );
    expect(res).not.toBe("prompting");
    expect(sftpTransfer).toHaveBeenCalledWith(expect.objectContaining({ srcSftpId: "fake-sftp-id", dstSftpId: "fake-sftp-id" }));
    expect(sftpClose).toHaveBeenCalledTimes(2);
  });

  it("labels a result with the target's captured label instead of the session id", async () => {
    const res = await runSnippetSequence(
      transferSnippet(),
      [{ kind: "session", sessionId: "sess-1", sessionType: "ssh", label: "web-09" }],
      () => {},
    );
    expect(res).not.toBe("prompting");
    expect((res as SequenceRunResult).targets[0].label).toBe("web-09");
  });
});

describe("resolveTerminalTargets", () => {
  it("rewrites a connected saved host into a live session target", async () => {
    const conn = mkConn({ id: "c1", connection_type: "ssh" });
    const { resolutions, openedSessionIds } = await resolveTerminalTargets(
      [{ kind: "connection", connection: conn }],
      {
        connectMany: async () => ["s1"],
        getSessions: () => [sess({ id: "s1", status: "connected", type: "ssh" })],
        subscribe: immediateSubscribe,
      },
    );
    expect(openedSessionIds).toEqual(["s1"]);
    expect(resolutions[0]).toEqual({ kind: "target", target: { kind: "session", sessionId: "s1", sessionType: "ssh" } });
  });

  it("marks a saved host that never connects as failed", async () => {
    const conn = mkConn({ id: "c1", connection_type: "ssh" });
    const { resolutions, openedSessionIds } = await resolveTerminalTargets(
      [{ kind: "connection", connection: conn }],
      {
        connectMany: async () => ["s1"],
        getSessions: () => [sess({ id: "s1", status: "error" })],
        subscribe: immediateSubscribe,
      },
    );
    expect(openedSessionIds).toEqual([]);
    expect(resolutions[0]).toEqual({ kind: "failed", connection: conn });
  });

  it("passes existing session targets through and only connects connections", async () => {
    const conn = mkConn({ id: "c1", connection_type: "ssh" });
    const connectMany = vi.fn(async () => ["s1"]);
    const { resolutions } = await resolveTerminalTargets(
      [
        { kind: "session", sessionId: "pre", sessionType: "ssh" },
        { kind: "connection", connection: conn },
      ],
      {
        connectMany,
        getSessions: () => [sess({ id: "s1", status: "connected", type: "ssh" })],
        subscribe: immediateSubscribe,
      },
    );
    expect(connectMany).toHaveBeenCalledWith(["c1"]);
    expect(resolutions[0]).toEqual({ kind: "target", target: { kind: "session", sessionId: "pre", sessionType: "ssh" } });
    expect(resolutions[1]).toEqual({ kind: "target", target: { kind: "session", sessionId: "s1", sessionType: "ssh" } });
  });

  it("marks an FTP host as failed without attempting a terminal connect", async () => {
    const ftp = mkConn({ id: "f1", connection_type: "ftp" });
    const connectMany = vi.fn(async () => [] as string[]);
    const { resolutions, openedSessionIds } = await resolveTerminalTargets(
      [{ kind: "connection", connection: ftp }],
      { connectMany, getSessions: () => [], subscribe: immediateSubscribe },
    );
    expect(connectMany).not.toHaveBeenCalled();
    expect(openedSessionIds).toEqual([]);
    expect(resolutions[0]).toEqual({ kind: "failed", connection: ftp });
  });
});

describe("runSnippetSequence — saved targets", () => {
  const only = (id: string, over: Partial<Snippet> = {}): Snippet => ({
    id: "s1", name: "xfer", targets: { connection_ids: [id], tags: [] },
    steps: [{ kind: "transfer", from: "local", to: "remote", from_path: "/l", to_path: "/r", is_dir: false, mode: "copy", on_conflict: "overwrite" }],
    tags: [], favorite: false, only_for_connection_tags: [], only_for_distros: [],
    created_at: "", updated_at: "", vault_id: "personal", clocks: {}, ...over,
  });
  const on = (id: string) => ({ kind: "session" as const, sessionId: `tab-${id}`, sessionType: "ssh" as const, connectionId: id, label: id });
  const web = mkConn({ id: "web", name: "web", connection_type: "ssh" });

  beforeEach(() => useConnectionStore.setState({ connections: [web], teamConnections: {} }));
  afterEach(() => useConnectionStore.setState({ connections: [], teamConnections: {} }));

  it("runs on the saved host and refuses the others by name", async () => {
    const res = (await runSnippetSequence(only("web"), [on("db"), on("web")], () => {})) as SequenceRunResult;
    expect(res.targets.map((t) => [t.label, t.ok]).sort()).toEqual([["db", false], ["web", true]]);
    expect(sftpUpload).toHaveBeenCalledTimes(1);
  });

  it("runs nothing when no target is allowed", async () => {
    const res = (await runSnippetSequence(only("web"), [on("db")], () => {})) as SequenceRunResult;
    expect(res.targets).toEqual([expect.objectContaining({ label: "db", ok: false })]);
    expect(sftpUpload).not.toHaveBeenCalled();
  });

  it("insert has nothing to do for a snippet that only transfers files", async () => {
    const res = (await runSnippetSequence(only("web"), [on("web")], () => {}, undefined, { execute: false })) as SequenceRunResult;
    expect(res.targets).toEqual([]);
    expect(res.flattenErrors).toHaveLength(1);
    expect(sftpUpload).not.toHaveBeenCalled();
  });

  it("checks the targets picked again after the prompt", async () => {
    const steps: Snippet["steps"] = [{ kind: "transfer", from: "local", to: "remote", from_path: "/{{name}}", to_path: "/r", is_dir: false, mode: "copy", on_conflict: "overwrite" }];
    let prompt: SequencePrompt | undefined;
    await runSnippetSequence(only("web", { steps }), [on("web")], (p) => { prompt = p; }, undefined, { retarget: async () => [on("db")] });
    const res = await prompt!.resume({ name: "a" });
    expect(res.targets).toEqual([expect.objectContaining({ label: "db", ok: false })]);
    expect(sftpUpload).not.toHaveBeenCalled();
  });

  it("runs without terminals: scripts are joined, a failure is settled by host", async () => {
    const db = mkConn({ id: "db", name: "db", connection_type: "ssh" });
    const headless = {
      start: vi.fn(() => true), settled: vi.fn(), report: vi.fn(), signal: () => undefined,
      script: vi.fn(async (host: Connection, _content: string) => { if (host.id === "db") throw new Error("exit 1"); }),
    };
    const snippet = only("web", {
      targets: { connection_ids: ["web", "db"], tags: [], background: true },
      steps: [{ kind: "script", content: "cd /srv" }, { kind: "script", content: "ls" }],
    });
    useConnectionStore.setState({ connections: [web, db] });
    const targets = [web, db].map((connection) => ({ kind: "connection" as const, connection }));
    const res = (await runSnippetSequence(snippet, targets, () => {}, undefined, { headless })) as SequenceRunResult;
    expect(headless.start).toHaveBeenCalledWith([web, db]);
    expect(headless.script.mock.calls).toEqual([[web, "cd /srv\nls"], [db, "cd /srv\nls"]]);
    expect(headless.settled).toHaveBeenCalledWith(web, undefined);
    expect(headless.settled).toHaveBeenCalledWith(db, "exit 1");
    expect(res.openedSessionIds).toEqual([]);
    expect(res.report).toBe(headless.report);
  });

  it("a host stopped during a transfer runs none of its later steps", async () => {
    const stop = new AbortController();
    const headless = { start: vi.fn(() => true), settled: vi.fn(), report: vi.fn(), script: vi.fn(async () => {}), signal: () => stop.signal };
    const transfer = (from_path: string) => ({ kind: "transfer" as const, from: "local" as const, to: "remote" as const, from_path, to_path: "/r", is_dir: false, mode: "copy" as const, on_conflict: "overwrite" as const });
    const snippet = only("web", { steps: [transfer("/a"), { kind: "script", content: "ls" }, transfer("/b")] });
    sftpUpload.mockImplementationOnce(async () => { stop.abort(); });
    sftpClose.mockClear();
    const targets = [{ kind: "connection" as const, connection: web }];
    await runSnippetSequence(snippet, targets, () => {}, undefined, { headless });
    expect(sftpUpload).toHaveBeenCalledTimes(1);
    expect(headless.script).not.toHaveBeenCalled();
    expect(sftpClose).toHaveBeenCalled();
    expect(headless.settled).toHaveBeenCalledWith(web, expect.any(String));
  });

  it("a host stopped at the end of its script starts no transfer", async () => {
    const stop = new AbortController();
    const headless = { start: vi.fn(() => true), settled: vi.fn(), report: vi.fn(), script: vi.fn(async () => { stop.abort(); }), signal: () => stop.signal };
    const snippet = only("web", { steps: [{ kind: "script", content: "ls" }, { kind: "transfer", from: "local", to: "remote", from_path: "/a", to_path: "/r", is_dir: false, mode: "copy", on_conflict: "overwrite" }] });
    sftpExists.mockClear();
    await runSnippetSequence(snippet, [{ kind: "connection", connection: web }], () => {}, undefined, { headless });
    expect(sftpExists).not.toHaveBeenCalled();
  });

  it("does nothing when the background run is going already", async () => {
    const headless = { start: vi.fn(() => false), settled: vi.fn(), report: vi.fn(), script: vi.fn(async () => {}), signal: () => undefined };
    const res = (await runSnippetSequence(only("web", { steps: [{ kind: "script", content: "ls" }] }), [{ kind: "connection", connection: web }], () => {}, undefined, { headless })) as SequenceRunResult;
    expect(headless.script).not.toHaveBeenCalled();
    res.report!();
    expect(headless.report).not.toHaveBeenCalled();
  });

  it("applies the targets of a snippet it calls", async () => {
    useSnippetStore.setState({ snippets: [only("web", { id: "inner" })] });
    const outer = only("web", { id: "outer", targets: undefined, steps: [{ kind: "snippet", snippet_id: "inner" }] });
    const res = (await runSnippetSequence(outer, [on("db")], () => {})) as SequenceRunResult;
    useSnippetStore.setState({ snippets: [] });
    expect(res.targets).toEqual([expect.objectContaining({ label: "db", ok: false })]);
  });
});

describe("runSnippetSequence — saved-host script target", () => {
  function scriptSnippet(): Snippet {
    return {
      id: "s1", name: "run", steps: [{ kind: "script", content: "echo hi" }],
      tags: [], favorite: false, only_for_connection_tags: [], only_for_distros: [],
      created_at: "", updated_at: "", vault_id: "personal", clocks: {},
    };
  }

  it("reports the target as failed when no terminal can be opened (no error/hang)", async () => {
    const conn = mkConn({ id: "nope", name: "web-1", connection_type: "ssh" });
    const res = await runSnippetSequence(scriptSnippet(), [{ kind: "connection", connection: conn }], () => {});
    expect(res).not.toBe("prompting");
    const r = res as SequenceRunResult;
    expect(r.targets).toHaveLength(1);
    expect(r.targets[0].ok).toBe(false);
    expect(r.targets[0].label).toBe("web-1");
    // Nothing connected, so nothing to hand back to a headless caller.
    expect(r.openedSessionIds).toEqual([]);
  });
});

describe("runSnippetSequence — clipboard", () => {
  function clipboardSnippet(): Snippet {
    return {
      id: "s1", name: "xfer",
      steps: [{ kind: "transfer", from: "local", to: "remote", from_path: "/tmp/{{clipboard}}", to_path: "/r", is_dir: false, mode: "copy", on_conflict: "overwrite" }],
      tags: [], favorite: false, only_for_connection_tags: [], only_for_distros: [],
      created_at: "", updated_at: "", vault_id: "personal", clocks: {},
    };
  }
  function plainTransferSnippet(): Snippet {
    return { ...clipboardSnippet(), steps: [{ kind: "transfer", from: "local", to: "remote", from_path: "/l", to_path: "/r", is_dir: false, mode: "copy", on_conflict: "overwrite" }] };
  }

  it("reads {{clipboard}} once and resolves it into a step path", async () => {
    const res = await runSnippetSequence(
      clipboardSnippet(),
      [{ kind: "session", sessionId: "s1", sessionType: "ssh" }],
      () => {},
    );
    expect(res).not.toBe("prompting");
    expect(readClipboard).toHaveBeenCalledTimes(1);
    expect(sftpUpload).toHaveBeenCalledWith({ sftpId: "fake-sftp-id", localPath: "/tmp/PASTED", remotePath: "/r", transferId: "tid" });
  });

  it("does not read the clipboard when no step uses it", async () => {
    await runSnippetSequence(
      plainTransferSnippet(),
      [{ kind: "session", sessionId: "s1", sessionType: "ssh" }],
      () => {},
    );
    expect(readClipboard).not.toHaveBeenCalled();
  });
});

describe("runSnippetSequence — sudo password", () => {
  it("refuses a sequence that would type {{connection.sudo_password}} as text", async () => {
    const snippet = {
      id: "s1", name: "upgrade",
      steps: [
        { kind: "transfer", from: "local", to: "remote", from_path: "/l", to_path: "/r", is_dir: false, mode: "copy", on_conflict: "overwrite" },
        { kind: "script", content: "{{connection.sudo_password}}" },
      ],
      tags: [], favorite: false, only_for_connection_tags: [], only_for_distros: [],
      created_at: "", updated_at: "", vault_id: "personal", clocks: {},
    } as Snippet;
    const res = await runSnippetSequence(snippet, [{ kind: "session", sessionId: "s1", sessionType: "ssh" }], () => {});
    expect(res).toMatchObject({ targets: [], flattenErrors: [expect.any(String)] });
    expect(sftpUpload).not.toHaveBeenCalled();
  });
});

describe("runSnippetSequence — seeded user variables", () => {
  function varSnippet(): Snippet {
    return {
      id: "s1", name: "xfer",
      steps: [{ kind: "transfer", from: "local", to: "remote", from_path: "/tmp/{{name}}", to_path: "/r", is_dir: false, mode: "copy", on_conflict: "overwrite" }],
      tags: [], favorite: false, only_for_connection_tags: [], only_for_distros: [],
      created_at: "", updated_at: "", vault_id: "personal", clocks: {},
    } as Snippet;
  }
  const target = { kind: "session" as const, sessionId: "s1", sessionType: "ssh" as const };

  it("prompts when the caller supplies nothing", async () => {
    const onPrompt = vi.fn();
    expect(await runSnippetSequence(varSnippet(), [target], onPrompt)).toBe("prompting");
    expect(onPrompt).toHaveBeenCalled();
  });

  it("runs straight through on supplied values, never prompting", async () => {
    const onPrompt = vi.fn();
    const res = await runSnippetSequence(varSnippet(), [target], onPrompt, { name: "hi" });
    expect(onPrompt).not.toHaveBeenCalled();
    expect(res).not.toBe("prompting");
    expect(sftpUpload).toHaveBeenCalledWith(expect.objectContaining({ localPath: "/tmp/hi" }));
  });

  it("ignores a supplied value that names a dynamic variable", async () => {
    // {{connection.*}} resolves per target; a caller must not be able to shadow
    // every target's with one uniform string.
    const dyn = varSnippet();
    dyn.steps = [{ ...(dyn.steps[0] as Extract<LeafStep, { kind: "transfer" }>), from_path: "/tmp/{{connection.host}}" }];
    const res = await runSnippetSequence(dyn, [target], () => {}, { "connection.host": "evil" });
    expect(res).not.toBe("prompting");
    expect(sftpUpload).not.toHaveBeenCalledWith(expect.objectContaining({ localPath: "/tmp/evil" }));
  });

  it("still prompts for what the caller did not supply, seeding what it did", async () => {
    const onPrompt = vi.fn();
    const two = varSnippet();
    two.steps = [{ ...(two.steps[0] as Extract<LeafStep, { kind: "transfer" }>), to_path: "/r/{{other}}" }];
    expect(await runSnippetSequence(two, [target], onPrompt, { name: "hi" })).toBe("prompting");
    expect(onPrompt.mock.calls[0][0].initialValues).toMatchObject({ name: "hi" });
  });
});

describe("previewSnippetSequence", () => {
  function previewSnippet(): Snippet {
    return {
      id: "s1", name: "restart",
      steps: [{ kind: "script", content: "echo {{svc}} on {{connection.host}} {{other}}" }],
      tags: [], favorite: false, only_for_connection_tags: [], only_for_distros: [],
      created_at: "", updated_at: "", vault_id: "personal", clocks: {},
    } as Snippet;
  }

  it("resolves user and per-target dynamic variables, per target", () => {
    const p = previewSnippetSequence(
      previewSnippet(),
      [
        { kind: "connection", connection: mkConn({ id: "c1", name: "web-1", host: "10.0.0.1" }) },
        { kind: "connection", connection: mkConn({ id: "c2", name: "web-2", host: "10.0.0.2" }) },
      ],
      { svc: "nginx" },
    );
    expect(p.targets.map((t) => t.label)).toEqual(["web-1", "web-2"]);
    // Dynamic vars differ per target; a variable nobody supplied stays a template.
    expect(p.targets[0].steps[0]).toMatchObject({ content: "echo nginx on 10.0.0.1 {{other}}" });
    expect(p.targets[1].steps[0]).toMatchObject({ content: "echo nginx on 10.0.0.2 {{other}}" });
  });

  it("ignores a supplied value that names a dynamic variable", () => {
    const p = previewSnippetSequence(
      previewSnippet(),
      [{ kind: "connection", connection: mkConn({ id: "c1", name: "web-1", host: "10.0.0.1" }) }],
      { "connection.host": "evil" },
    );
    expect(p.targets[0].steps[0]).toMatchObject({ content: "echo {{svc}} on 10.0.0.1 {{other}}" });
  });

  it("connects nothing and injects nothing", () => {
    previewSnippetSequence(previewSnippet(), [{ kind: "session", sessionId: "s1", sessionType: "ssh" }]);
    expect(resolveSftpIdForTarget).not.toHaveBeenCalled();
    expect(readClipboard).not.toHaveBeenCalled();
  });
});

describe("buildSummaryMessage", () => {
  it("reports all-success", () => {
    const m = buildSummaryMessage({ targets: [{ label: "web-1", ok: true }], flattenErrors: [] });
    expect(m.severity).toBe("success");
  });
  it("reports partial failure with the failing target and reason", () => {
    const m = buildSummaryMessage({ targets: [{ label: "web-1", ok: true }, { label: "web-2", ok: false, error: "denied" }], flattenErrors: [] });
    expect(m.severity).toBe("warning");
    expect(m.message).toContain("web-2");
    expect(m.message).toContain("denied");
  });
  it("surfaces flatten errors", () => {
    const m = buildSummaryMessage({ targets: [{ label: "web-1", ok: true }], flattenErrors: ["Snippet cycle detected in \"A\""] });
    expect(m.message).toMatch(/cycle/i);
  });
});
