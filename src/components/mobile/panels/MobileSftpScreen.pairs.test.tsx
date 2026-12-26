import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";

const h = vi.hoisted(() => ({ gates: new Map<string, Promise<void>>() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/services/sync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/sync")>()),
  scheduleSync: vi.fn(),
}));
vi.mock("@/services/deviceFiles", () => ({ connectDevice: vi.fn(async (deviceId: string) => ({ sftpId: `s-${deviceId}` })) }));
vi.mock("@/services/myDevices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/myDevices")>()),
  useMyDevices: () => ["Work PC", "Laptop", "NAS"].map((name, i) => (
    { deviceId: `d${i + 1}`, deviceKey: "k", name, platform: "linux", state: "ready", route: "lan", lastSeen: null }
  )),
}));
vi.mock("@/services/sftp", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/sftp")>()),
  sftpClose: vi.fn(async () => {}),
  sftpCanonicalize: async (sftpId: string) => `/home/${sftpId}`,
  sftpListDir: async () => [],
  sftpIsDir: async (_sftpId: string, path: string) => { await h.gates.get(path); return true; },
}));

import MobileSftpScreen from "./MobileSftpScreen";
import { useUIStore } from "@/stores/uiStore";
import { useRecentPairsStore } from "@/stores/recentPairsStore";
import { useSftpPairsStore } from "@/stores/sftpPairsStore";

type View = ReturnType<typeof render>;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const pane = (view: View, id: "a" | "b") => view.container.querySelector(`[data-sftp-pane="${id}"]`) as HTMLElement;
const folder = (view: View, id: "a" | "b") => pane(view, id).querySelector('[aria-current="location"]')?.getAttribute("data-sftp-crumb");
const hostName = (view: View, id: "a" | "b") => pane(view, id).querySelector("[data-sftp-pane-host]")?.textContent;

/** Picks a device by hand and waits until its pane has opened at that device's home. */
async function pick(view: View, id: "a" | "b", name: string, deviceId: string) {
  fireEvent.click(pane(view, id).querySelector("[data-sftp-pick-host], [data-sftp-pane-host]")!);
  fireEvent.click(await view.findByText(name, { selector: "[data-my-devices] *" }));
  await vi.waitFor(() => expect(folder(view, id)).toBe(`/home/s-${deviceId}`));
  expect(hostName(view, id)).toContain(name);
}

/** Both panes on the pair's hosts, then the pair tapped while pane a's folder check is still out. */
async function openPairWithPaneAPending(): Promise<{ view: View; release: () => void }> {
  const id = useSftpPairsStore.getState().save({
    name: "work to laptop",
    left: { kind: "device", deviceId: "d1", path: "/srv" },
    right: { kind: "device", deviceId: "d2", path: "/opt" },
  });
  const view = render(<MobileSftpScreen asTab />);
  await pick(view, "a", "Work PC", "d1");
  await pick(view, "b", "Laptop", "d2");
  let release!: () => void;
  h.gates.set("/srv", new Promise<void>((r) => { release = r; }));
  fireEvent.click(view.container.querySelector(`[data-mobile-pair="${id}"]`)!);
  await settle();
  expect(folder(view, "b")).toBe("/opt");
  expect(folder(view, "a")).toBe("/home/s-d1");
  return { view, release };
}

beforeEach(() => {
  h.gates = new Map();
  localStorage.clear();
  useUIStore.setState({ mobileSftpTwoPanes: true });
  useSftpPairsStore.setState({ rows: {} });
  useRecentPairsStore.setState({ rows: [] });
});
afterEach(() => {
  cleanup();
  useUIStore.setState({ mobileSftpTwoPanes: false });
});

test("a pair's folder check answering late still moves a pane nobody touched", async () => {
  const { view, release } = await openPairWithPaneAPending();

  release();
  await settle();

  expect(folder(view, "a")).toBe("/srv");
});

test("a host picked by hand while a pair's folder check is out keeps its own folder", async () => {
  const { view, release } = await openPairWithPaneAPending();
  await pick(view, "a", "NAS", "d3");

  release();
  await settle();

  expect(hostName(view, "a")).toContain("NAS");
  expect(folder(view, "a")).toBe("/home/s-d3");
});

test("a folder opened by hand while a pair's folder check is out stays open", async () => {
  const { view, release } = await openPairWithPaneAPending();
  await act(async () => { fireEvent.click(pane(view, "a").querySelector('[data-sftp-crumb="/home"]')!); });
  expect(folder(view, "a")).toBe("/home");

  release();
  await settle();

  expect(folder(view, "a")).toBe("/home");
});

test("a pair asked for from another screen opens in two panes", async () => {
  const device = (deviceId: string, name: string) => ({
    kind: "device" as const,
    device: { deviceId, deviceKey: "k", name, platform: "linux", state: "ready" as const, route: "lan" as const, lastSeen: null },
  });
  useUIStore.setState({ mobileSftpTwoPanes: false });
  const view = render(<MobileSftpScreen asTab />);

  await act(async () => {
    useUIStore.getState().openSftpPair({
      pair: { left: { kind: "device", deviceId: "d1", path: "/srv" }, right: { kind: "device", deviceId: "d2", path: "/opt" } },
      hosts: { left: device("d1", "Work PC"), right: device("d2", "Laptop") },
    });
  });

  await vi.waitFor(() => expect(folder(view, "b")).toBe("/opt"));
  expect(folder(view, "a")).toBe("/srv");
  expect(useUIStore.getState().pendingSftpPair).toBeNull();
});
