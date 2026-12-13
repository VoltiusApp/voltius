import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ invoke: vi.fn(), platform: "android" as string | null }));
vi.mock("@/lib/invoke", () => ({ invoke: h.invoke }));
vi.mock("@/lib/logger", () => ({ logFailure: () => () => {} }));
vi.mock("@/utils/platform", () => ({ getPlatformSync: () => h.platform }));
vi.mock("@/services/leaveLockSuppression", () => ({ withLeaveLockSuppressed: <T>(run: () => Promise<T>) => run() }));
vi.mock("@/services/sftp", () => ({ sftpExists: vi.fn(), sftpUpload: vi.fn() }));
vi.mock("@/components/filetransfer/osDropPipeline", () => ({ queueAfterConflicts: vi.fn() }));
vi.mock("@/stores/transferQueueStore", () => ({ useTransferQueueStore: { getState: () => ({}) } }));

import { fromWebviewFiles, stageContentFile, stagePickedFiles } from "./uploads";

type Args = Record<string, string>;
const calls = (command: string) => h.invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args as Args);

afterEach(() => {
  h.invoke.mockReset();
  h.platform = "android";
});

describe("stagePickedFiles", () => {
  const picked = (uris: string[]) => h.invoke.mockImplementation(async (command: string, args?: Args) => {
    if (command === "upload_pick") return uris.map((uri, i) => ({ uri, name: `f${i}.txt`, size: 1 }));
    if (command === "upload_stage") return `/cache/voltius-uploads/${args?.transferId}/${args?.name}`;
  });
  const tidsOf = (uri: string) => calls("upload_stage").filter((args) => args.uri === uri).map((args) => args.transferId);

  it("stages each picked file under its own transfer and clears that session's previous copies", async () => {
    picked(["content://a/1", "content://a/2"]);
    const paths = await stagePickedFiles("s1");
    const staged = calls("upload_stage");
    expect(staged.map((args) => [args.uri, args.name])).toEqual([["content://a/1", "f0.txt"], ["content://a/2", "f1.txt"]]);
    expect(new Set(staged.map((args) => args.transferId)).size).toBe(2);
    expect(paths).toEqual(staged.map((args) => `/cache/voltius-uploads/${args.transferId}/${args.name}`));
    expect(calls("upload_stage_clear")).toEqual([]);
    await stagePickedFiles("s1");
    expect(calls("upload_stage_clear").map((args) => args.transferId)).toEqual(staged.map((args) => args.transferId));
  });

  it("a send in one session keeps another session's staged copies", async () => {
    picked(["content://a/x"]);
    await stagePickedFiles("a");
    picked(["content://b/y"]);
    await stagePickedFiles("b");
    expect(calls("upload_stage_clear")).toEqual([]);
    picked(["content://a/z"]);
    await stagePickedFiles("a");
    expect(calls("upload_stage_clear").map((args) => args.transferId)).toEqual(tidsOf("content://a/x"));
  });

  it("a failed staging clears what it copied and reports the error", async () => {
    h.invoke.mockImplementation(async (command: string, args?: Args) => {
      if (command === "upload_pick") return [{ uri: "content://a/1", name: "a", size: 1 }, { uri: "content://a/2", name: "b", size: 1 }];
      if (command === "upload_stage" && args?.uri === "content://a/2") throw new Error("No space left on device");
      if (command === "upload_stage") return "/cache/voltius-uploads/x/a";
    });
    await expect(stagePickedFiles("f")).rejects.toThrow("No space left on device");
    const tids = calls("upload_stage").map((args) => args.transferId);
    expect(calls("upload_stage_clear").map((args) => args.transferId).sort()).toEqual([...tids].sort());
    h.invoke.mockClear();
    picked(["content://a/3"]);
    await stagePickedFiles("f");
    expect(calls("upload_stage_clear")).toEqual([]);
  });

  it("a cancelled pick stages nothing", async () => {
    picked([]);
    expect(await stagePickedFiles("c")).toEqual([]);
    expect(calls("upload_stage")).toEqual([]);
  });
});

describe("stageContentFile", () => {
  it("stages a webview file in chunks under its picked name", async () => {
    h.platform = "ios";
    h.invoke.mockResolvedValue("/cache/voltius-uploads/t1/résumé.pdf");
    const [file] = fromWebviewFiles([new File(["abc"], "résumé.pdf")]);
    expect(await stageContentFile(file, "t1")).toBe("/cache/voltius-uploads/t1/résumé.pdf");
    const [command, bytes, options] = h.invoke.mock.calls[0];
    expect(command).toBe("upload_stage_chunk");
    expect(new TextDecoder().decode(bytes as Uint8Array)).toBe("abc");
    expect(options).toEqual({ headers: { "transfer-id": "t1", offset: "0", name: "r%C3%A9sum%C3%A9.pdf" } });
  });
});
