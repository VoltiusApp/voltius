import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ invoke: vi.fn(), platform: "android" as string | null }));
vi.mock("@/lib/invoke", () => ({ invoke: h.invoke }));
vi.mock("@/lib/logger", () => ({ logFailure: () => () => {} }));
vi.mock("@/utils/platform", () => ({ getPlatformSync: () => h.platform }));
vi.mock("@/services/leaveLockSuppression", () => ({ withLeaveLockSuppressed: <T>(run: () => Promise<T>) => run() }));
vi.mock("@/services/sftp", () => ({ sftpExists: vi.fn(), sftpUpload: vi.fn(), sftpUploadDir: vi.fn() }));
vi.mock("@/components/filetransfer/osDropPipeline", () => ({ queueAfterConflicts: vi.fn() }));
vi.mock("@/stores/transferQueueStore", () => ({ useTransferQueueStore: { getState: () => ({}) } }));

import { fromWebviewFiles, stageContentFile, stageContentFiles } from "./uploads";

type Args = Record<string, string>;
const calls = (command: string) => h.invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args as Args);

afterEach(() => {
  h.invoke.mockReset();
  h.platform = "android";
});

describe("stageContentFiles", () => {
  const stage = () => h.invoke.mockImplementation(async (command: string, args?: Args) => {
    if (command === "upload_stage") return `/cache/voltius-uploads/${args?.transferId}/${args?.dir}/${args?.name}`;
  });

  it("copies every picked file under the one transfer, each in its own numbered folder, and counts the bytes", async () => {
    stage();
    const progress = vi.fn();
    const files = [{ uri: "content://a/1", name: "a.txt", size: 3 }, { uri: "content://a/2", name: "a.txt", size: 4 }];
    const paths = await stageContentFiles(files, "t1", progress);
    expect(calls("upload_stage")).toEqual([
      { uri: "content://a/1", name: "a.txt", transferId: "t1", dir: "0" },
      { uri: "content://a/2", name: "a.txt", transferId: "t1", dir: "1" },
    ]);
    expect(paths).toEqual(["/cache/voltius-uploads/t1/0/a.txt", "/cache/voltius-uploads/t1/1/a.txt"]);
    expect(progress.mock.calls.map(([p]) => p)).toEqual([{ transferred: 3, total: 7 }, { transferred: 7, total: 7 }]);
  });

  it("reports webview files chunk by chunk", async () => {
    h.platform = "ios";
    h.invoke.mockResolvedValue("/cache/voltius-uploads/t1/0/big.bin");
    const progress = vi.fn();
    const files = fromWebviewFiles([new File([new Uint8Array(5 * 1024 * 1024)], "big.bin")]);
    await stageContentFiles(files, "t1", progress);
    expect(progress.mock.calls.map(([p]) => p.transferred)).toEqual([4 * 1024 * 1024, 5 * 1024 * 1024]);
    expect(h.invoke.mock.calls.map(([, , opts]) => (opts as { headers: Args }).headers.dir)).toEqual(["0", "0"]);
  });

  it("stops at the first failure and leaves clearing to the caller", async () => {
    h.invoke.mockImplementation(async (command: string, args?: Args) => {
      if (command === "upload_stage" && args?.uri === "content://a/1") throw new Error("No space left on device");
    });
    const files = [{ uri: "content://a/1", name: "a", size: 1 }, { uri: "content://a/2", name: "b", size: 1 }];
    await expect(stageContentFiles(files, "t1", vi.fn())).rejects.toThrow("No space left on device");
    expect(calls("upload_stage")).toHaveLength(1);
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
