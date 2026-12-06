// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ invoke: vi.fn(), open: vi.fn(), platform: null as string | null }));
vi.mock("@/lib/invoke", () => ({ invoke: h.invoke }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: h.open, save: vi.fn() }));
vi.mock("@/utils/platform", () => ({ getPlatformSync: () => h.platform }));
vi.mock("@/services/sftp", () => ({ sftpExists: vi.fn(), sftpUpload: vi.fn() }));
vi.mock("@/stores/transferQueueStore", () => ({ useTransferQueueStore: { getState: () => ({}) } }));
vi.mock("@/components/filetransfer/osDropPipeline", () => ({ queueAfterConflicts: vi.fn() }));

import { pickImportFile, pickLocalFile } from "./importFile";

describe("pickImportFile", () => {
  beforeEach(() => {
    h.invoke.mockReset();
    h.open.mockReset();
    h.platform = null;
  });

  it("returns the desktop dialog's path with its file name", async () => {
    h.open.mockResolvedValue("/home/u/orders.csv");

    const picked = await pickImportFile();

    expect(picked?.path).toBe("/home/u/orders.csv");
    expect(picked?.name).toBe("orders.csv");
    expect(h.open).toHaveBeenCalledWith(expect.objectContaining({ multiple: false }));
    await picked?.release();
    expect(h.invoke).not.toHaveBeenCalled();
  });

  it("filters the desktop dialog by the requested extensions", async () => {
    h.open.mockResolvedValue("/home/u/dump.sql");

    const picked = await pickLocalFile({ extensions: ["sql"] });

    expect(picked?.name).toBe("dump.sql");
    expect(h.open).toHaveBeenCalledWith(expect.objectContaining({ filters: [{ name: "sql", extensions: ["sql"] }] }));
  });

  it("offers csv, tsv and txt to the import", async () => {
    h.open.mockResolvedValue(null);

    await pickImportFile();

    expect(h.open).toHaveBeenCalledWith(
      expect.objectContaining({ filters: [expect.objectContaining({ extensions: ["csv", "tsv", "txt"] })] }),
    );
  });

  it("returns null when the dialog is cancelled", async () => {
    h.open.mockResolvedValue(null);

    expect(await pickImportFile()).toBeNull();
  });

  it("stages the Android pick and clears it with the same transfer id on release", async () => {
    h.platform = "android";
    h.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "upload_pick") return [{ uri: "content://x/1", name: "orders.csv", size: 4 }];
      if (cmd === "upload_stage") return "/cache/x";
      return undefined;
    });

    const staging = vi.fn(() => expect(h.invoke).not.toHaveBeenCalledWith("upload_stage", expect.anything()));
    const picked = await pickImportFile(staging);

    expect(staging).toHaveBeenCalledTimes(1);
    expect(picked?.path).toBe("/cache/x");
    expect(picked?.name).toBe("orders.csv");
    const staged = h.invoke.mock.calls.find((c) => c[0] === "upload_stage")?.[1] as { transferId: string };
    await picked?.release();
    expect(h.invoke).toHaveBeenCalledWith("upload_stage_clear", { transferId: staged.transferId });
  });

  it("returns null when the Android picker returns nothing", async () => {
    h.platform = "android";
    h.invoke.mockResolvedValue([]);
    const staging = vi.fn();

    expect(await pickImportFile(staging)).toBeNull();
    expect(staging).not.toHaveBeenCalled();
  });
});
