// @vitest-environment jsdom
import { test, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ invoke: vi.fn(), fetchWithAuth: vi.fn() }));
vi.mock("@/lib/invoke", () => ({ invoke: h.invoke }));
vi.mock("@/services/authTokens", () => ({ getServerUrl: async () => "https://sync.example.com" }));
vi.mock("@/services/sync", async () => {
  class BlobDecryptError extends Error {}
  return {
    fetchWithAuth: h.fetchWithAuth,
    sessionBlobKeys: () => [[9, 9]],
    BlobDecryptError,
    decryptBlob: async (keys: number[][], bytes: number[]) => h.invoke("backup_decrypt", { encKey: keys[0], blob: bytes }),
  };
});

import { listVersions, loadVersion, VaultHistoryPaymentRequired, VaultVersionExpired } from "./api";

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

beforeEach(() => {
  h.invoke.mockReset();
  h.fetchWithAuth.mockReset();
});

test("lists_versions_mapping_snake_case", async () => {
  h.fetchWithAuth.mockResolvedValue(
    json(200, { versions: [{ id: "a", captured_at: "2026-01-02T00:00:00Z", device_id: "d", reason: "pre_restore", size_bytes: 5, metadata: {} }] }),
  );
  expect(await listVersions()).toEqual([
    { id: "a", capturedAt: "2026-01-02T00:00:00Z", deviceId: "d", reason: "pre_restore", sizeBytes: 5 },
  ]);
  expect(h.fetchWithAuth.mock.calls[0][0]).toBe("https://sync.example.com/v1/sync/versions");
});

test("load_version_decrypts_with_session_keys", async () => {
  const payload = { files: {}, secrets: {} };
  h.fetchWithAuth.mockResolvedValue(json(200, { blob: btoa("AB"), captured_at: "t", reason: "auto", metadata: {} }));
  h.invoke.mockResolvedValue(payload);
  expect(await loadVersion("v/1")).toEqual({ payload, capturedAt: "t" });
  expect(h.invoke).toHaveBeenCalledWith("backup_decrypt", { encKey: [9, 9], blob: [65, 66] });
  expect(h.fetchWithAuth.mock.calls[0][0]).toBe("https://sync.example.com/v1/sync/versions/v%2F1");
});

test("load_version_reports_unreadable_on_BlobDecryptError", async () => {
  const { BlobDecryptError } = await import("@/services/sync");
  h.fetchWithAuth.mockResolvedValue(json(200, { blob: btoa("AB"), captured_at: "t", reason: "auto", metadata: {} }));
  h.invoke.mockRejectedValue(new BlobDecryptError());
  expect(await loadVersion("x")).toEqual({ unreadable: true, capturedAt: "t" });
});

test("402_throws_VaultHistoryPaymentRequired", async () => {
  h.fetchWithAuth.mockResolvedValue(json(402, {}));
  await expect(listVersions()).rejects.toBeInstanceOf(VaultHistoryPaymentRequired);
  await expect(loadVersion("x")).rejects.toBeInstanceOf(VaultHistoryPaymentRequired);
});

test("404_on_a_version_throws_VaultVersionExpired", async () => {
  h.fetchWithAuth.mockResolvedValue(json(404, {}));
  await expect(loadVersion("x")).rejects.toBeInstanceOf(VaultVersionExpired);
});
