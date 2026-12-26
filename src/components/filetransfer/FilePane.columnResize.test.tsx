// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

import { useUIStore } from "@/stores/uiStore";
import { ColumnHeaders } from "./FilePane";
import { DEFAULT_VISIBLE_COLS } from "./SFTPTypes";

const NAME_WIDTH = 240;

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => ({ width: NAME_WIDTH * useUIStore.getState().uiScale }) as DOMRect,
  );
});

afterEach(() => {
  cleanup();
  useUIStore.setState({ uiScale: 1 });
  vi.restoreAllMocks();
});

it.each([0.75, 1, 1.25])("keeps a column's edge under the pointer at a UI scale of %s", (uiScale) => {
  useUIStore.setState({ uiScale });
  const onResize = vi.fn();
  render(
    <ColumnHeaders
      sortCol="name"
      sortDir="asc"
      withPermissions={false}
      colWidths={{ name: NAME_WIDTH, size: 80, modified: 120, permissions: 90 }}
      visibleCols={DEFAULT_VISIBLE_COLS}
      viewport={{ scrollLeft: 0, gutter: 0, end: false }}
      onSort={() => {}}
      onResize={onResize}
    />,
  );
  const handle = screen.getByText("fileTransfer.pane.columns.name").parentElement!.lastElementChild!;
  fireEvent.pointerDown(handle, { button: 0, clientX: 500, pointerId: 1 });
  fireEvent.pointerMove(handle, { clientX: 500 + 60 * uiScale, pointerId: 1 });
  expect(onResize).toHaveBeenLastCalledWith("name", NAME_WIDTH + 60);
});
