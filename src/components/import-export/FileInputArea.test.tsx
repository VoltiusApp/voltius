import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";

type DragPayload =
  | { type: "over"; position: { x: number; y: number } }
  | { type: "drop"; paths: string[]; position: { x: number; y: number } };

const h = vi.hoisted(() => ({
  handler: null as null | ((event: { payload: DragPayload }) => void),
  fsReadBytes: vi.fn<(path: string, maxBytes: number) => Promise<Uint8Array>>(),
  appToast: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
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

import { FileInputArea } from "./FileInputArea";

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
  it("decodes UTF-16LE files dropped via Tauri onDragDropEvent and reads only the first dropped path", async () => {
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
    expect(h.fsReadBytes).toHaveBeenCalledTimes(1);
  });

  it("ignores drops occluded by an overlay and shows an error toast when reading fails", async () => {
    const onChange = vi.fn();
    const { container } = render(
      <FileInputArea text="" onChange={onChange} placeholder="paste" fileAccept=".json" />,
    );
    await waitFor(() => expect(h.handler).not.toBeNull());

    const overlay = document.createElement("div");
    document.body.appendChild(overlay);
    hitTarget = overlay;
    act(() => {
      h.handler?.({ payload: { type: "drop", paths: ["/tmp/backup.json"], position: { x: 20, y: 20 } } });
    });
    expect(h.fsReadBytes).not.toHaveBeenCalled();
    overlay.remove();

    h.fsReadBytes.mockRejectedValueOnce({ kind: "too_large", size: 6 * 1024 * 1024, limit: 5 * 1024 * 1024 });
    hitTarget = container.querySelector("textarea");
    act(() => {
      h.handler?.({ payload: { type: "drop", paths: ["/tmp/huge.json"], position: { x: 20, y: 20 } } });
    });

    await waitFor(() => expect(h.appToast).toHaveBeenCalledWith("error", "keychain.dropZone.error"));
    expect(onChange).not.toHaveBeenCalled();
  });
});
