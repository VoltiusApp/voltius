import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { greyedTapProps } from "@/components/mobile/tapOrExplain";
import { IconOnlyButton } from "@/components/database/shared/IconOnlyButton";
import { useNotificationStore } from "@/stores/notificationStore";
import { installGreyedTapReasons } from "./greyedReason";

vi.mock("@iconify/react", () => ({ Icon: () => null }));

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

const touch = (el: Element, type: string, x: number) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const point = [{ clientX: x, clientY: 0 }];
  Object.defineProperties(event, { touches: { value: type === "touchend" ? [] : point }, changedTouches: { value: point } });
  el.dispatchEvent(event);
};

const tap = (el: Element, moveX = 0) => {
  touch(el, "touchstart", 0);
  touch(el, "touchend", moveX);
  fireEvent.click(el);
};

const toasts = () => useNotificationStore.getState().toasts.map((t) => [t.severity, t.message]);

test("a touch tap on a greyed button with a reason toasts the reason and runs nothing", () => {
  const onClick = vi.fn();
  render(<ToolbarButton icon="lucide:trash-2" label="Delete" disabled title={REASON} onClick={onClick} />);
  tap(screen.getByRole("button"));
  expect(toasts()).toEqual([["info", REASON]]);
  expect(onClick).not.toHaveBeenCalled();
});

test("a mouse click on a greyed button keeps today's behaviour: no toast, no action", () => {
  const onClick = vi.fn();
  render(<ToolbarButton icon="lucide:trash-2" label="Delete" disabled title={REASON} onClick={onClick} />);
  fireEvent.click(screen.getByRole("button"));
  expect(toasts()).toEqual([]);
  expect(onClick).not.toHaveBeenCalled();
});

test("a greyed button without a reason, or whose title only repeats its name, toasts nothing", () => {
  render(
    <>
      <ToolbarButton icon="lucide:trash-2" label="Delete" disabled />
      <ToolbarButton icon="lucide:copy" label="Copy" compact disabled />
      <IconOnlyButton icon="lucide:play" label="Run" size={16} disabled />
      <button type="button" disabled title="Share">Share</button>
    </>,
  );
  for (const button of screen.getAllByRole("button")) tap(button);
  expect(toasts()).toEqual([]);
});

test("an icon button that carries its reason in both title and aria-label still explains it", () => {
  render(<button type="button" disabled title={REASON} aria-label={REASON} />);
  tap(screen.getByRole("button"));
  expect(toasts()).toEqual([["info", REASON]]);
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
  render(<ToolbarButton icon="lucide:trash-2" label="Delete" disabled title={REASON} />);
  const button = screen.getByRole("button");
  touch(button, "touchstart", 0);
  touch(button, "touchend", 40);
  expect(toasts()).toEqual([]);
});

test("a greyed text field's title is not read out as a reason", () => {
  render(<input disabled title="/home/me/projects" aria-label="Path" />);
  tap(screen.getByRole("textbox"));
  expect(toasts()).toEqual([]);
});
