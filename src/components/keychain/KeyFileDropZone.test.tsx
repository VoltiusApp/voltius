import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";

type DragPayload =
  | { type: "enter"; paths: string[]; position: { x: number; y: number } }
  | { type: "over"; position: { x: number; y: number } }
  | { type: "drop"; paths: string[]; position: { x: number; y: number } }
  | { type: "leave" };

const h = vi.hoisted(() => ({
  handler: null as null | ((event: { payload: DragPayload }) => void),
  unlisten: vi.fn(),
  fsReadBytes: vi.fn<(path: string, maxBytes: number) => Promise<Uint8Array>>(),
  pickWithFileInput: vi.fn(),
  platform: "linux" as string | null,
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
        h.unlisten();
        if (h.handler === fn) h.handler = null;
      };
    },
  }),
}));
vi.mock("@/services/sftp", () => ({
  DEFAULT_EDITOR_MAX_BYTES: 5 * 1024 * 1024,
  fsReadBytes: (path: string, maxBytes: number) => h.fsReadBytes(path, maxBytes),
}));
vi.mock("@/services/systemDialog", () => ({
  pickWithFileInput: (input: HTMLInputElement) => h.pickWithFileInput(input),
}));
vi.mock("@/utils/platform", async (orig) => ({
  ...(await orig<typeof import("@/utils/platform")>()),
  usePlatform: () => h.platform,
  getPlatformSync: () => h.platform,
}));

import { ReadOnlyFields } from "@/components/shared/editAccess";
import { baseName } from "@/services/sshConfig/hostFields";
import { KeyFileDropZone } from "./KeyFileDropZone";

const PRIV = "-----BEGIN OPENSSH PRIVATE KEY-----\nbody\n-----END OPENSSH PRIVATE KEY-----";
const PUB = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA test@host";
const CERT = "ssh-ed25519-cert-v01@openssh.com AAAAC3NzaC1lZDI1NTE5AAAA";

const enc = (text: string) => new TextEncoder().encode(text);
const emit = (payload: DragPayload) => act(() => { h.handler?.({ payload }); });

let hitTarget: Element | null = null;

beforeEach(() => {
  hitTarget = null;
  document.elementFromPoint = vi.fn(() => hitTarget);
  Object.defineProperty(window, "devicePixelRatio", { value: 1, configurable: true });
});

afterEach(() => {
  cleanup();
  h.handler = null;
  h.unlisten.mockReset();
  h.platform = "linux";
  h.fsReadBytes.mockReset();
  h.pickWithFileInput.mockReset();
});

describe("KeyFileDropZone", () => {
  it("keeps GTK logical coordinates unscaled on Linux HiDPI and clears WebKitGTK dragenter state", async () => {
    Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
    h.fsReadBytes.mockResolvedValue(enc(`${PRIV}\n`));
    const onPrivateKey = vi.fn();
    const onPublicKey = vi.fn();

    const { container, getByText } = render(<KeyFileDropZone onPrivateKey={onPrivateKey} onPublicKey={onPublicKey} />);
    const zone = container.firstElementChild as HTMLElement;
    await waitFor(() => expect(h.handler).not.toBeNull());

    fireEvent.dragEnter(zone, { dataTransfer: { types: ["Files"], files: [] } });
    expect(getByText("keychain.dropZone.dropToLoad")).toBeTruthy();

    hitTarget = zone;
    emit({ type: "over", position: { x: 1050, y: 550 } });
    expect(document.elementFromPoint).toHaveBeenCalledWith(1050, 550);
    expect(getByText("keychain.dropZone.dropToLoad")).toBeTruthy();

    emit({ type: "drop", paths: ["/home/alice/.ssh/id_ed25519"], position: { x: 1050, y: 550 } });
    await waitFor(() => expect(onPrivateKey).toHaveBeenCalledWith(PRIV));
    expect(onPublicKey).not.toHaveBeenCalled();
    expect(getByText("keychain.dropZone.loaded")).toBeTruthy();
  });

  it("scales Win32 physical drop coordinates by devicePixelRatio on Windows", async () => {
    h.platform = "windows";
    Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
    h.fsReadBytes.mockResolvedValue(enc(`${PRIV}\n`));
    const onPrivateKey = vi.fn();

    const { container } = render(<KeyFileDropZone onPrivateKey={onPrivateKey} onPublicKey={vi.fn()} />);
    hitTarget = container.firstElementChild;
    await waitFor(() => expect(h.handler).not.toBeNull());

    emit({ type: "drop", paths: ["C:\\Users\\alice\\.ssh\\id_ed25519"], position: { x: 200, y: 120 } });
    expect(document.elementFromPoint).toHaveBeenCalledWith(100, 60);
    await waitFor(() => expect(onPrivateKey).toHaveBeenCalledWith(PRIV));
  });

  it("sorts private key, public key and certificate into separate slots", async () => {
    const byName: Record<string, Uint8Array> = {
      id_ed25519: enc(`${PRIV}\n`),
      "id_ed25519.pub": enc(`${PUB}\n`),
      "id_ed25519-cert.pub": enc(`${CERT}\n`),
    };
    h.fsReadBytes.mockImplementation(async (p) => byName[baseName(p)]);
    const onPrivateKey = vi.fn();
    const onPublicKey = vi.fn();
    const onCertificate = vi.fn();

    const { container, rerender, getByText } = render(
      <KeyFileDropZone onPrivateKey={onPrivateKey} onPublicKey={onPublicKey} onCertificate={onCertificate} />,
    );
    hitTarget = container.firstElementChild;
    await waitFor(() => expect(h.handler).not.toBeNull());

    emit({
      type: "drop",
      paths: [
        "/home/alice/.ssh/id_ed25519.pub",
        "/home/alice/.ssh/id_ed25519",
        "/home/alice/.ssh/id_ed25519-cert.pub",
      ],
      position: { x: 10, y: 10 },
    });

    await waitFor(() => {
      expect(onPrivateKey).toHaveBeenCalledExactlyOnceWith(PRIV);
      expect(onPublicKey).toHaveBeenCalledExactlyOnceWith(PUB);
      expect(onCertificate).toHaveBeenCalledExactlyOnceWith(CERT);
    });

    onPrivateKey.mockClear();
    onPublicKey.mockClear();
    rerender(<KeyFileDropZone onPrivateKey={onPrivateKey} onPublicKey={onPublicKey} />);

    emit({
      type: "drop",
      paths: [
        "/home/alice/.ssh/id_ed25519",
        "/home/alice/.ssh/id_ed25519.pub",
        "/home/alice/.ssh/id_ed25519-cert.pub",
      ],
      position: { x: 10, y: 10 },
    });
    await waitFor(() => {
      expect(onPrivateKey).toHaveBeenCalledExactlyOnceWith(PRIV);
      expect(onPublicKey).toHaveBeenCalledExactlyOnceWith(PUB);
    });

    onPrivateKey.mockClear();
    onPublicKey.mockClear();
    emit({ type: "drop", paths: ["/home/alice/.ssh/id_ed25519-cert.pub"], position: { x: 10, y: 10 } });
    await waitFor(() =>
      expect(getByText("keychain.dropZone.errorNamed:name=id_ed25519-cert.pub")).toBeTruthy(),
    );
    expect(onPublicKey).not.toHaveBeenCalled();
  });

  it("rejects multiple files competing for the same slot without calling any callback", async () => {
    h.fsReadBytes.mockImplementation(async (p) =>
      p.endsWith("config") ? enc("Host prod\n  HostName 10.0.0.1\n") : enc(`${PRIV}\n`),
    );
    const onPrivateKey = vi.fn();
    const onPublicKey = vi.fn();

    const { container, getByText } = render(<KeyFileDropZone onPrivateKey={onPrivateKey} onPublicKey={onPublicKey} />);
    hitTarget = container.firstElementChild;
    await waitFor(() => expect(h.handler).not.toBeNull());

    emit({
      type: "drop",
      paths: ["/home/alice/.ssh/id_a", "/home/alice/.ssh/id_b", "/home/alice/.ssh/config"],
      position: { x: 10, y: 10 },
    });

    await waitFor(() => expect(getByText("keychain.dropZone.multiplePerField")).toBeTruthy());
    expect(onPrivateKey).not.toHaveBeenCalled();
    expect(onPublicKey).not.toHaveBeenCalled();
  });

  it("names the failing file and loads nothing when one file in a multi-file drop fails", async () => {
    const onPrivateKey = vi.fn();
    const onPublicKey = vi.fn();

    const { container, getByText } = render(<KeyFileDropZone onPrivateKey={onPrivateKey} onPublicKey={onPublicKey} />);
    hitTarget = container.firstElementChild;
    await waitFor(() => expect(h.handler).not.toBeNull());

    h.fsReadBytes.mockImplementation(async (p) => {
      if (p.endsWith("bad.pub")) throw new Error("EACCES");
      return enc(`${PRIV}\n`);
    });
    emit({
      type: "drop",
      paths: ["/home/alice/.ssh/id_ed25519", "/home/alice/.ssh/bad.pub"],
      position: { x: 10, y: 10 },
    });
    await waitFor(() => expect(getByText("keychain.dropZone.errorNamed:name=bad.pub")).toBeTruthy());
    expect(onPrivateKey).not.toHaveBeenCalled();
    expect(onPublicKey).not.toHaveBeenCalled();

    h.fsReadBytes.mockImplementation(async (p) =>
      p.endsWith("avatar.png") ? new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00]) : enc(`${PRIV}\n`),
    );
    emit({
      type: "drop",
      paths: ["/home/alice/.ssh/id_ed25519", "/tmp/avatar.png"],
      position: { x: 10, y: 10 },
    });
    await waitFor(() => expect(getByText("keychain.dropZone.errorNamed:name=avatar.png")).toBeTruthy());
    expect(onPrivateKey).not.toHaveBeenCalled();
  });

  it("decodes Windows-1252 comments in public keys while rejecting NUL bytes", async () => {
    const prefix = enc("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA M");
    const suffix = enc("ller@pc\r\n");
    const win1252Pub = new Uint8Array(prefix.length + 1 + suffix.length);
    win1252Pub.set(prefix, 0);
    win1252Pub[prefix.length] = 0xfc;
    win1252Pub.set(suffix, prefix.length + 1);

    h.fsReadBytes.mockResolvedValueOnce(win1252Pub);
    const onPrivateKey = vi.fn();
    const onPublicKey = vi.fn();

    const { container } = render(<KeyFileDropZone onPrivateKey={onPrivateKey} onPublicKey={onPublicKey} />);
    hitTarget = container.firstElementChild;
    await waitFor(() => expect(h.handler).not.toBeNull());

    emit({ type: "drop", paths: ["C:\\Users\\muller\\.ssh\\id_ed25519.pub"], position: { x: 10, y: 10 } });
    await waitFor(() =>
      expect(onPublicKey).toHaveBeenCalledWith("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA Müller@pc"),
    );
    expect(onPrivateKey).not.toHaveBeenCalled();
  });

  it("ignores Tauri drops outside the drop zone", async () => {
    const onPrivateKey = vi.fn();
    render(<KeyFileDropZone onPrivateKey={onPrivateKey} onPublicKey={vi.fn()} />);
    await waitFor(() => expect(h.handler).not.toBeNull());

    hitTarget = document.body;
    emit({ type: "drop", paths: ["/home/alice/.ssh/id_ed25519"], position: { x: 5, y: 5 } });
    expect(h.fsReadBytes).not.toHaveBeenCalled();
    expect(onPrivateKey).not.toHaveBeenCalled();
  });

  it("supports HTML5 drop and file input selection on WebView platforms", async () => {
    h.platform = "ios";
    const pub = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA ipad@host";
    const onPrivateKey = vi.fn();
    const onPublicKey = vi.fn();

    const { container } = render(<KeyFileDropZone onPrivateKey={onPrivateKey} onPublicKey={onPublicKey} />);
    const zone = container.firstElementChild as HTMLElement;
    const file = new File([`${pub}\n`], "key_without_ext", { type: "text/plain" });

    fireEvent.drop(zone, { dataTransfer: { types: ["Files"], files: [file] } });
    await waitFor(() => expect(onPublicKey).toHaveBeenCalledWith(pub));
    expect(onPrivateKey).not.toHaveBeenCalled();
  });

  it("blocks drops and clicks inside ReadOnlyFields", async () => {
    const onPrivateKey = vi.fn();
    const onPublicKey = vi.fn();

    const { container } = render(
      <ReadOnlyFields readOnly>
        <KeyFileDropZone onPrivateKey={onPrivateKey} onPublicKey={onPublicKey} />
      </ReadOnlyFields>,
    );
    const zone = container.querySelector("div")!;
    fireEvent.click(zone);
    expect(h.pickWithFileInput).not.toHaveBeenCalled();
    expect(h.handler).toBeNull();

    const file = new File(["ssh-ed25519 AAAA test"], "id.pub");
    fireEvent.drop(zone, { dataTransfer: { types: ["Files"], files: [file] } });
    expect(onPublicKey).not.toHaveBeenCalled();
  });

  it("ignores text-selection drags without Files payload", () => {
    const onPrivateKey = vi.fn();
    const onPublicKey = vi.fn();

    const { container, queryByText } = render(<KeyFileDropZone onPrivateKey={onPrivateKey} onPublicKey={onPublicKey} />);
    const zone = container.firstElementChild as HTMLElement;

    fireEvent.dragEnter(zone, { dataTransfer: { types: ["text/plain"], files: [] } });
    expect(queryByText("keychain.dropZone.dropToLoad")).toBeNull();

    fireEvent.drop(zone, { dataTransfer: { types: ["text/plain"], files: [] } });
    expect(onPrivateKey).not.toHaveBeenCalled();
    expect(onPublicKey).not.toHaveBeenCalled();
  });

  it("clears nested WebKitGTK dragenter depth on Tauri over-outside and leave", async () => {
    const { container, getByText, queryByText } = render(
      <KeyFileDropZone onPrivateKey={vi.fn()} onPublicKey={vi.fn()} />,
    );
    const zone = container.firstElementChild as HTMLElement;
    await waitFor(() => expect(h.handler).not.toBeNull());

    fireEvent.dragEnter(zone, { dataTransfer: { types: ["Files"], files: [] } });
    fireEvent.dragEnter(zone, { dataTransfer: { types: ["Files"], files: [] } });
    expect(getByText("keychain.dropZone.dropToLoad")).toBeTruthy();

    hitTarget = document.body;
    emit({ type: "over", position: { x: 1, y: 1 } });
    expect(queryByText("keychain.dropZone.dropToLoad")).toBeNull();

    hitTarget = zone;
    emit({ type: "over", position: { x: 10, y: 10 } });
    expect(getByText("keychain.dropZone.dropToLoad")).toBeTruthy();

    emit({ type: "leave" });
    expect(queryByText("keychain.dropZone.dropToLoad")).toBeNull();
  });

  it("loads multiple selected files via file input and reports oversized files with name and limit", async () => {
    const onPrivateKey = vi.fn();
    const onPublicKey = vi.fn();

    const { container, getByText } = render(<KeyFileDropZone onPrivateKey={onPrivateKey} onPublicKey={onPublicKey} />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;

    fireEvent.change(input, {
      target: {
        files: [new File([`${PRIV}\n`], "id_ed25519"), new File([`${PUB}\n`], "id_ed25519.pub")],
      },
    });
    await waitFor(() => {
      expect(onPrivateKey).toHaveBeenCalledWith(PRIV);
      expect(onPublicKey).toHaveBeenCalledWith(PUB);
    });

    const oversized = new File(["x"], "huge.key");
    Object.defineProperty(oversized, "size", { value: 5 * 1024 * 1024 + 1 });
    fireEvent.change(input, { target: { files: [oversized] } });
    await waitFor(() =>
      expect(getByText("keychain.dropZone.tooLarge:name=huge.key,limit=5.0 MB")).toBeTruthy(),
    );
  });

  it("unsubscribes the Tauri drag-drop listener on unmount", async () => {
    const { unmount } = render(<KeyFileDropZone onPrivateKey={vi.fn()} onPublicKey={vi.fn()} />);
    await waitFor(() => expect(h.handler).not.toBeNull());

    unmount();
    expect(h.unlisten).toHaveBeenCalledTimes(1);
    expect(h.handler).toBeNull();
  });

  it("delivers drops to updated callback props without re-subscribing the Tauri listener", async () => {
    h.fsReadBytes.mockResolvedValue(enc(`${PRIV}\n`));
    const firstPriv = vi.fn();
    const secondPriv = vi.fn();

    const { container, rerender } = render(<KeyFileDropZone onPrivateKey={firstPriv} onPublicKey={vi.fn()} />);
    hitTarget = container.firstElementChild;
    await waitFor(() => expect(h.handler).not.toBeNull());
    const subscribed = h.handler;

    rerender(<KeyFileDropZone onPrivateKey={secondPriv} onPublicKey={vi.fn()} />);
    expect(h.unlisten).not.toHaveBeenCalled();
    expect(h.handler).toBe(subscribed);

    emit({ type: "drop", paths: ["/home/alice/.ssh/id_ed25519"], position: { x: 10, y: 10 } });
    await waitFor(() => expect(secondPriv).toHaveBeenCalledExactlyOnceWith(PRIV));
    expect(firstPriv).not.toHaveBeenCalled();
  });
});
