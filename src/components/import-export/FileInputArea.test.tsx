import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";

type DragPayload =
  | { type: "over"; position: { x: number; y: number } }
  | { type: "drop"; paths: string[]; position: { x: number; y: number } };

const h = vi.hoisted(() => ({
  handler: null as null | ((event: { payload: DragPayload }) => void),
  fsReadBytes: vi.fn<(path: string, maxBytes: number) => Promise<Uint8Array>>(),
  appToast: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${Object.entries(opts).map(([k, v]) => `${k}=${v}`).join(",")}` : key,
  }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/lib/windowWebview", () => ({
  webviewOf: async () => ({
    onDragDropEvent: async (fn: (event: { payload: DragPayload }) => void) => {
      h.handler = fn;
      return () => {
        if (h.handler === fn) h.handler = null;
      };
    },
  }),
}));
vi.mock("@/services/appToast", () => ({
  appToast: (...args: unknown[]) => h.appToast(...args),
}));
vi.mock("@/services/sftp", () => ({
  DEFAULT_EDITOR_MAX_BYTES: 5 * 1024 * 1024,
  fsReadBytes: (path: string, maxBytes: number) => h.fsReadBytes(path, maxBytes),
}));
vi.mock("@/utils/platform", async (orig) => ({
  ...(await orig<typeof import("@/utils/platform")>()),
  usePlatform: () => "linux",
  getPlatformSync: () => "linux",
}));

import { FileInputArea, IMPORT_FILE_MAX_BYTES } from "./FileInputArea";

let hitTarget: Element | null = null;

function utf16le(text: string): Uint8Array {
  const out = new Uint8Array(2 + text.length * 2);
  out[0] = 0xff;
  out[1] = 0xfe;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out[2 + i * 2] = code & 0xff;
    out[3 + i * 2] = code >> 8;
  }
  return out;
}

beforeEach(() => {
  hitTarget = null;
  document.elementFromPoint = vi.fn(() => hitTarget);
});

afterEach(() => {
  cleanup();
  h.handler = null;
  h.fsReadBytes.mockReset();
  h.appToast.mockReset();
});

describe("FileInputArea", () => {
  it("decodes UTF-16LE files dropped via Tauri onDragDropEvent with the raised import cap", async () => {
    const regText = "Windows Registry Editor Version 5.00\r\n";
    h.fsReadBytes.mockResolvedValue(utf16le(regText));
    const onChange = vi.fn();

    const { container } = render(
      <FileInputArea text="" onChange={onChange} placeholder="paste" fileAccept=".reg" />,
    );
    hitTarget = container.querySelector("textarea");
    await waitFor(() => expect(h.handler).not.toBeNull());

    act(() => {
      h.handler?.({
        payload: {
          type: "drop",
          paths: ["C:\\Exports\\putty.reg", "C:\\Exports\\second.reg"],
          position: { x: 20, y: 20 },
        },
      });
    });

    await waitFor(() => expect(onChange).toHaveBeenCalledWith(regText, "putty.reg"));
    expect(h.fsReadBytes).toHaveBeenCalledExactlyOnceWith("C:\\Exports\\putty.reg", IMPORT_FILE_MAX_BYTES);
  });

  it("loads 6 MB exports via web drop and reports oversized or unreadable files by name", async () => {
    const onChange = vi.fn();
    const { container } = render(
      <FileInputArea text="" onChange={onChange} placeholder="paste" fileAccept=".json" />,
    );
    const zone = container.querySelector("textarea")!.parentElement!;
    await waitFor(() => expect(h.handler).not.toBeNull());

    const sixMb = new File(['{"version":1}'], "export-6mb.json", { type: "application/json" });
    Object.defineProperty(sixMb, "size", { value: 6 * 1024 * 1024 });
    fireEvent.drop(zone, { dataTransfer: { types: ["Files"], files: [sixMb] } });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('{"version":1}', "export-6mb.json"));

    const overlay = document.createElement("div");
    document.body.appendChild(overlay);
    hitTarget = overlay;
    act(() => {
      h.handler?.({ payload: { type: "drop", paths: ["/tmp/backup.json"], position: { x: 20, y: 20 } } });
    });
    expect(h.fsReadBytes).not.toHaveBeenCalled();
    overlay.remove();

    h.fsReadBytes.mockRejectedValueOnce({ kind: "too_large", size: 120 * 1024 * 1024, limit: IMPORT_FILE_MAX_BYTES });
    hitTarget = container.querySelector("textarea");
    act(() => {
      h.handler?.({ payload: { type: "drop", paths: ["/tmp/huge.json"], position: { x: 20, y: 20 } } });
    });
    await waitFor(() =>
      expect(h.appToast).toHaveBeenCalledWith("error", "keychain.dropZone.tooLarge:name=huge.json,limit=100.0 MB"),
    );

    h.fsReadBytes.mockRejectedValueOnce(new Error("EACCES"));
    act(() => {
      h.handler?.({ payload: { type: "drop", paths: ["/tmp/broken.json"], position: { x: 20, y: 20 } } });
    });
    await waitFor(() =>
      expect(h.appToast).toHaveBeenCalledWith("error", "keychain.dropZone.errorNamed:name=broken.json"),
    );
  });
});
