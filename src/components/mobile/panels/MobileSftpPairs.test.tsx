// @vitest-environment jsdom
import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";

const h = vi.hoisted(() => ({ connections: [] as { id: string; name: string }[], toast: vi.fn() }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/lib/haptics", () => ({ haptic: vi.fn(() => true) }));
vi.mock("@/services/appToast", () => ({ appToast: h.toast }));
vi.mock("@/services/sync", () => ({ scheduleSync: vi.fn() }));
vi.mock("@/hooks/useAllConnections", () => ({ useAllConnections: () => h.connections }));
vi.mock("@/services/myDevices", () => ({ useMyDevices: () => [], routeLabel: () => "" }));
vi.mock("@/services/teamConnectionIds", () => ({ isTeamConnection: () => false }));

import MobileSftpPairs from "./MobileSftpPairs";
import { savedPairs, type PairBody, type PairEnds } from "@/services/sftpPairs";
import { useRecentPairsStore } from "@/stores/recentPairsStore";
import { useSftpPairsStore } from "@/stores/sftpPairsStore";

const dev: PairBody = {
  name: "dev to deploy",
  left: { kind: "remote", connectionId: "c-dev", path: "/srv/app" },
  right: { kind: "remote", connectionId: "c-deploy", path: "/opt/app" },
};
const backups: PairBody = { name: "Backups", left: { kind: "local", path: "/home/u" }, right: dev.right };

const onOpen = vi.fn();
const onRenaming = vi.fn();
const screen = (props: { shown?: PairEnds | null; renaming?: string | null } = {}) =>
  render(<MobileSftpPairs shown={props.shown ?? null} renaming={props.renaming ?? null} onRenaming={onRenaming} onOpen={onOpen} />);
const chip = (c: HTMLElement, id: string) => c.querySelector(`[data-mobile-pair="${id}"]`) as HTMLButtonElement;
const action = (slug: string) => document.querySelector(`[data-pair-action="${slug}"]`) as HTMLButtonElement;

beforeEach(() => {
  h.connections = [{ id: "c-dev", name: "dev" }, { id: "c-deploy", name: "deploy" }];
  h.toast.mockClear();
  onOpen.mockClear();
  onRenaming.mockClear();
  useSftpPairsStore.setState({ rows: {} });
  useRecentPairsStore.setState({ rows: [] });
});
afterEach(cleanup);

test("a tap opens both panes on the pair's hosts", () => {
  const id = useSftpPairsStore.getState().save(dev);
  const { container } = screen();

  fireEvent.click(chip(container, id));

  expect(onOpen).toHaveBeenCalledWith({ id, ...dev }, {
    left: { kind: "connection", id: "c-dev" },
    right: { kind: "connection", id: "c-deploy" },
  });
});

test("a pair with a local side is greyed, and a tap says why", () => {
  const id = useSftpPairsStore.getState().save(backups);
  const { container } = screen();

  fireEvent.click(chip(container, id));

  expect(onOpen).not.toHaveBeenCalled();
  expect(chip(container, id).getAttribute("aria-disabled")).toBe("true");
  expect(h.toast).toHaveBeenCalledWith("info", "fileTransfer.pairs.noLocalPane", { archive: false });
});

test("a pair whose host this device lacks is greyed too", () => {
  h.connections = [{ id: "c-dev", name: "dev" }];
  const id = useSftpPairsStore.getState().save(dev);
  const { container } = screen();

  expect(chip(container, id).title).toBe("fileTransfer.pairs.hostUnavailable");
});

test("a long-press offers the pair's actions, greyed where the panes do not fit", () => {
  const id = useSftpPairsStore.getState().save(dev);
  const { container } = screen({ shown: { left: { kind: "remote", connectionId: "c-deploy", path: "/" }, right: dev.right } });

  fireEvent.contextMenu(chip(container, id));

  expect(action("update").disabled).toBe(true);
  expect(action("update").textContent).toContain("fileTransfer.pairs.updateNeedsSameHosts");
  expect(action("replace").disabled).toBe(false);
  fireEvent.click(action("delete"));
  expect(savedPairs(useSftpPairsStore.getState().rows)).toEqual([]);
});

test("rename from the sheet keeps the typed name", () => {
  const id = useSftpPairsStore.getState().save(dev);
  screen({ renaming: id });

  fireEvent.change(document.querySelector("[data-pair-rename-input]")!, { target: { value: "  Alt-AI  " } });
  fireEvent.click(document.querySelector("[data-pair-rename-go]")!);

  expect(savedPairs(useSftpPairsStore.getState().rows)[0].name).toBe("Alt-AI");
  expect(onRenaming).toHaveBeenCalledWith(null);
});

test("recent pairs follow the saved ones and open the same way", () => {
  useRecentPairsStore.getState().note({ left: dev.left, right: dev.right });
  const { container } = screen();
  const recent = container.querySelector("[data-mobile-pair]") as HTMLButtonElement;

  expect(container.querySelector("[data-mobile-recent-pairs]")).not.toBeNull();
  expect(recent.textContent).toBe("dev ↔ deploy");
  fireEvent.click(recent);
  expect(onOpen.mock.calls[0][1]).toEqual({ left: { kind: "connection", id: "c-dev" }, right: { kind: "connection", id: "c-deploy" } });
});
