import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { CardActionButton } from "@/components/shared/CardActionButton";
import { Toggle } from "@/components/shared/Toggle";
import { reasonTitle } from "@/components/shared/greyed";
import { greyedTapProps } from "@/components/mobile/tapOrExplain";
import { IconOnlyButton } from "@/components/database/shared/IconOnlyButton";
import { NullToggle } from "@/components/database/shared/ResultCell";
import { ChipButton } from "@/components/database/mobile/MobileControls";
import { useNotificationStore } from "@/stores/notificationStore";
import type { WindowScope } from "@/stores/workspaceWindowScope";
import { touchTap } from "@/test/touchTap";
import { installGreyedTapReasons } from "./greyedReason";

vi.mock("@iconify/react", () => ({ Icon: () => <svg data-icon="" /> }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@/components/mobile/sheets/BottomSheet", () => ({ default: () => null }));

const REASON = "Ask an owner for the Edit permission";
let uninstall: () => void;

beforeEach(() => {
  useNotificationStore.setState({ toasts: [], history: [] });
  uninstall = installGreyedTapReasons(document);
});

afterEach(() => {
  uninstall();
  cleanup();
});

const tap = (el: Element) => {
  touchTap(el);
  fireEvent.click(el);
};

const toasts = () => useNotificationStore.getState().toasts.map((t) => [t.severity, t.message]);

test("a touch tap on a greyed button with a reason toasts the reason and runs nothing", () => {
  const onClick = vi.fn();
  render(<ToolbarButton icon="lucide:trash-2" label="Delete" disabled {...reasonTitle(REASON)} onClick={onClick} />);
  tap(screen.getByRole("button"));
  expect(toasts()).toEqual([["info", REASON]]);
  expect(onClick).not.toHaveBeenCalled();
});

test("a tap on the icon inside a greyed button still explains it", () => {
  const { container } = render(<ToolbarButton icon="lucide:trash-2" label="Delete" compact disabled {...reasonTitle(REASON)} />);
  touchTap(container.querySelector("[data-icon]")!);
  expect(toasts()).toEqual([["info", REASON]]);
});

test("a mouse click on a greyed button keeps today's behaviour: no toast, no action", () => {
  const onClick = vi.fn();
  render(<ToolbarButton icon="lucide:trash-2" label="Delete" disabled {...reasonTitle(REASON)} onClick={onClick} />);
  fireEvent.click(screen.getByRole("button"));
  expect(toasts()).toEqual([]);
  expect(onClick).not.toHaveBeenCalled();
});

test("greyed buttons whose title is only their name or a tooltip stay quiet", () => {
  render(
    <>
      <button type="button" disabled title="Save"><svg /></button>
      <ToolbarButton icon="lucide:play" label="Run" disabled title="Run (Ctrl+Enter)" />
      <ToolbarButton icon="lucide:copy" label="Copy" compact disabled />
      <IconOnlyButton icon="lucide:refresh-cw" label="Refresh" size={16} disabled />
      <CardActionButton icon="lucide:trash-2" title="Delete" disabled onClick={() => {}} />
      <ToolbarButton icon="lucide:trash-2" label="Delete" disabled />
    </>,
  );
  for (const button of screen.getAllByRole("button")) tap(button);
  expect(toasts()).toEqual([]);
});

test("a card action that carries its reason in both title and aria-label explains it", () => {
  render(<CardActionButton icon="lucide:pencil" title="Edit" reason={REASON} onClick={() => {}} />);
  const button = screen.getByRole("button", { name: REASON });
  expect(button.hasAttribute("disabled")).toBe(true);
  tap(button);
  expect(toasts()).toEqual([["info", REASON]]);
});

test("a reason on a wrapper explains the untitled disabled toggle inside it", () => {
  render(
    <span {...reasonTitle(REASON)} aria-disabled>
      <Toggle aria-label="Hide idle" checked={false} disabled onChange={() => {}} />
    </span>,
  );
  tap(screen.getByRole("switch"));
  expect(toasts()).toEqual([["info", REASON]]);
});

test("an enabled control inside a greyed wrapper is not explained", () => {
  render(
    <div {...reasonTitle(REASON)} aria-disabled>
      <button type="button">Open</button>
    </div>,
  );
  tap(screen.getByRole("button"));
  expect(toasts()).toEqual([]);
});

test("an enabled button runs its action and toasts nothing", () => {
  const onClick = vi.fn();
  render(<ToolbarButton icon="lucide:refresh-cw" label="Refresh" title="Reload the list" onClick={onClick} />);
  tap(screen.getByRole("button"));
  expect(onClick).toHaveBeenCalledTimes(1);
  expect(toasts()).toEqual([]);
});

test("an aria-disabled control that explains on click shows one toast per tap, and repeated taps do not stack", () => {
  const onTap = vi.fn();
  render(<button type="button" {...greyedTapProps(REASON, onTap)}>Leave</button>);
  const button = screen.getByRole("button");
  tap(button);
  tap(button);
  expect(toasts()).toEqual([["info", REASON]]);
  expect(onTap).not.toHaveBeenCalled();
});

test("a finger that slides off as a scroll is not a tap", () => {
  render(<ToolbarButton icon="lucide:trash-2" label="Delete" disabled {...reasonTitle(REASON)} />);
  touchTap(screen.getByRole("button"), 40);
  expect(toasts()).toEqual([]);
});

test("a reason toast goes to the window that was tapped and stays out of notification history", () => {
  uninstall();
  uninstall = installGreyedTapReasons(document, { id: "w2" } as WindowScope);
  render(<ToolbarButton icon="lucide:trash-2" label="Delete" disabled {...reasonTitle(REASON)} />);
  touchTap(screen.getByRole("button"));
  const [toast] = useNotificationStore.getState().toasts;
  expect(toast.windowId).toBe("w2");
  useNotificationStore.getState().dismissToast(toast.id);
  expect(useNotificationStore.getState().toasts).toEqual([]);
  expect(useNotificationStore.getState().history).toEqual([]);
});

test("the NULL toggle of a column that cannot be null explains why, and a nullable one stays quiet", () => {
  render(
    <>
      <NullToggle pressed={false} nullable={false} onToggle={() => {}} className="" />
      <NullToggle pressed={false} nullable onToggle={() => {}} className="" />
    </>,
  );
  for (const button of screen.getAllByRole("button")) tap(button);
  expect(toasts()).toEqual([["info", "database.workspace.edit.notNullable"]]);
});

test("a database chip greyed with a reason carries the marker to the DOM", () => {
  render(<ChipButton ariaLabel="Commit mode" title="Auto commit" reason={REASON} className="" onClick={() => {}} />);
  const chip = screen.getByRole("button", { name: "Commit mode" });
  expect(chip.getAttribute("title")).toBe(REASON);
  expect(chip.getAttribute("aria-disabled")).toBe("true");
  touchTap(chip);
  expect(toasts()).toEqual([["info", REASON]]);
});
