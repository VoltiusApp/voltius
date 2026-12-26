import { test, expect, vi, afterEach } from "vitest";
import { render, cleanup, fireEvent, screen } from "@testing-library/react";
import { useState } from "react";

vi.mock("@iconify/react", () => ({ Icon: () => null }));

import { useListReorder } from "@/hooks/useListReorder";
import { ReorderableRow } from "./reorder";

afterEach(cleanup);

const onOrder = vi.fn();

function Harness({ ids = ["x", "y"] }: { ids?: string[] }) {
  const [items, setItems] = useState(ids.map((id) => ({ id })));
  const dnd = useListReorder(items, (next) => { setItems(next); onOrder(next.map((i) => i.id)); });
  return (
    <div {...dnd.containerProps}>
      {items.map((it, i) => (
        <ReorderableRow
          key={it.id}
          dnd={dnd}
          id={it.id}
          index={i}
          onRemove={() => onOrder(`remove-${it.id}`)}
          removeLabel={`remove-${it.id}`}
          dragLabel={`drag-${it.id}`}
        >
          <span>{`row-${it.id}`}</span>
        </ReorderableRow>
      ))}
    </div>
  );
}

const ThreeRows = () => <Harness ids={["a", "b", "c"]} />;

test("badges number the rows", () => {
  render(<Harness />);
  expect(screen.getByText("1")).toBeTruthy();
  expect(screen.getByText("2")).toBeTruthy();
});

test("dragging x after y swaps them", () => {
  onOrder.mockClear();
  render(<Harness />);
  fireEvent.pointerDown(screen.getByLabelText("drag-x"), { pointerId: 1 });
  fireEvent.pointerMove(screen.getByText("row-y").parentElement!, { pointerId: 1, clientY: 10 });
  fireEvent.pointerUp(screen.getByLabelText("drag-x"), { pointerId: 1 });
  expect(onOrder).toHaveBeenCalledWith(["y", "x"]);
});

test("a touch drag from the grip finds the row under the finger", () => {
  onOrder.mockClear();
  render(<ThreeRows />);
  const first = screen.getByText("row-a").parentElement!;
  vi.spyOn(first, "getBoundingClientRect").mockReturnValue({ top: 0, height: 40 } as DOMRect);
  const original = document.elementFromPoint;
  document.elementFromPoint = () => first;
  const grip = screen.getByLabelText("drag-c");
  fireEvent.pointerDown(grip, { pointerId: 2, pointerType: "touch" });
  fireEvent.pointerMove(grip, { pointerId: 2, pointerType: "touch", clientY: 5 });
  fireEvent.pointerUp(grip, { pointerId: 2, pointerType: "touch" });
  expect(onOrder).toHaveBeenCalledWith(["c", "a", "b"]);
  document.elementFromPoint = original;
});

test("a cancelled pointer drops nothing", () => {
  onOrder.mockClear();
  render(<Harness />);
  fireEvent.pointerDown(screen.getByLabelText("drag-x"), { pointerId: 1 });
  fireEvent.pointerMove(screen.getByText("row-y").parentElement!, { pointerId: 1, clientY: 10 });
  fireEvent.pointerCancel(screen.getByLabelText("drag-x"), { pointerId: 1 });
  fireEvent.pointerUp(screen.getByLabelText("drag-x"), { pointerId: 1 });
  expect(onOrder).not.toHaveBeenCalled();
});

test("pressing remove does not start a drag", () => {
  onOrder.mockClear();
  render(<Harness />);
  fireEvent.pointerDown(screen.getByLabelText("remove-x"), { pointerId: 1 });
  fireEvent.pointerMove(screen.getByText("row-y").parentElement!, { pointerId: 1, clientY: 10 });
  fireEvent.pointerUp(screen.getByLabelText("remove-x"), { pointerId: 1 });
  expect(onOrder).not.toHaveBeenCalled();
});

test("remove calls onRemove", () => {
  onOrder.mockClear();
  render(<Harness />);
  fireEvent.click(screen.getByLabelText("remove-y"));
  expect(onOrder).toHaveBeenCalledWith("remove-y");
});
