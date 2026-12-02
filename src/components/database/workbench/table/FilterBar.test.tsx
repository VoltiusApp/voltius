import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import type { FilterCondition, SortKey } from "@/lib/database/types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@iconify/react", () => ({ Icon: () => <span /> }));
vi.mock("@/lib/database/browse", () => ({
  describeFilter: (name: string, f: FilterCondition) => `${name} ${f.op} ${f.value}`.trim(),
  operatorsFor: (type: string) => (type === "integer" ? ["=", ">", "between", "is-null"] : ["=", "contains", "is-null"]),
  validateWhere: (where: string) => (where.includes(";") ? "Semicolons are not allowed" : null),
}));

import { FilterBar } from "./FilterBar";
import { EMPTY_FILTERS, type FilterState } from "./filterChips";

afterEach(cleanup);

const columns = [
  { name: "id", type: "integer" },
  { name: "status", type: "varchar(20)" },
  { name: "customer_name", type: "text" },
];

function Harness({ initial = EMPTY_FILTERS, sort: initialSort = [], onState }: {
  initial?: FilterState;
  sort?: SortKey[];
  onState?: (s: FilterState, sort: SortKey[]) => void;
}) {
  const [state, setState] = useState(initial);
  const [sort, setSort] = useState(initialSort);
  return (
    <FilterBar
      columns={columns}
      state={state}
      onChange={(next) => {
        setState(next);
        onState?.(next, sort);
      }}
      sort={sort}
      onSortChange={(next) => {
        setSort(next);
        onState?.(state, next);
      }}
    />
  );
}

const chip = (patch: Partial<FilterCondition>): FilterCondition => ({ id: "c1", column: 1, op: "=", value: "open", enabled: true, ...patch });

describe("FilterBar", () => {
  test("adds a filter through the searchable column picker", async () => {
    const user = userEvent.setup();
    const onState = vi.fn();
    render(<Harness onState={onState} />);
    await user.click(screen.getByRole("button", { name: "database.table.filter.addFilter" }));
    const search = await screen.findByRole("combobox", { name: "database.table.filter.searchColumns" });
    await user.type(search, "stat");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["statusvarchar(20)"]);
    await user.keyboard("{Enter}");
    await user.click(screen.getByRole("button", { name: "database.table.filter.ops.contains" }));
    await user.type(screen.getByRole("textbox", { name: "database.table.filter.value" }), "pen{Enter}");
    const [state] = onState.mock.lastCall!;
    expect(state.filters).toEqual([expect.objectContaining({ column: 1, op: "contains", value: "pen", enabled: true })]);
    expect(screen.getByText("status contains pen")).toBeTruthy();
  });

  test("offers type-aware operators and two inputs for between", async () => {
    const user = userEvent.setup();
    const onState = vi.fn();
    render(<Harness onState={onState} />);
    await user.click(screen.getByRole("button", { name: "database.table.filter.addFilter" }));
    await user.click(await screen.findByRole("option", { name: /^id/ }));
    const operators = within(screen.getByRole("group", { name: "database.table.filter.operator" })).getAllByRole("button");
    expect(operators.map((b) => b.textContent)).toEqual([
      "database.table.filter.ops.eq",
      "database.table.filter.ops.gt",
      "database.table.filter.ops.between",
      "database.table.filter.ops.isNull",
    ]);
    expect(operators[0].getAttribute("aria-pressed")).toBe("true");
    await user.click(screen.getByRole("button", { name: "database.table.filter.ops.between" }));
    await user.type(screen.getByRole("textbox", { name: "database.table.filter.value" }), "1");
    const add = screen.getByRole("button", { name: "database.table.filter.add" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    await user.type(screen.getByRole("textbox", { name: "database.table.filter.value2" }), "9");
    await user.click(add);
    expect(onState.mock.lastCall![0].filters[0]).toMatchObject({ op: "between", value: "1", value2: "9" });
  });

  test("toggles, edits and removes chips; clear all empties the bar", async () => {
    const user = userEvent.setup();
    const onState = vi.fn();
    const initial = { ...EMPTY_FILTERS, filters: [chip({}), chip({ id: "c2", column: 0, value: "5" })] };
    render(<Harness initial={initial} onState={onState} />);
    await user.click(screen.getAllByRole("checkbox", { name: "database.table.filter.toggle" })[0]);
    expect(onState.mock.lastCall![0].filters[0].enabled).toBe(false);
    await user.click(screen.getAllByRole("button", { name: "database.table.filter.remove" })[1]);
    expect(onState.mock.lastCall![0].filters.map((f: FilterCondition) => f.id)).toEqual(["c1"]);
    await user.click(screen.getByText("status = open"));
    const value = await screen.findByRole("textbox", { name: "database.table.filter.value" });
    await user.clear(value);
    await user.type(value, "closed{Enter}");
    expect(onState.mock.lastCall![0].filters).toEqual([expect.objectContaining({ id: "c1", value: "closed" })]);
    await user.click(screen.getByRole("button", { name: "database.table.filter.clearAll" }));
    expect(onState.mock.lastCall![0]).toEqual({ ...EMPTY_FILTERS, filters: [], where: "" });
  });

  test("switches AND/OR when there are two or more filters", async () => {
    const user = userEvent.setup();
    const onState = vi.fn();
    const initial = { ...EMPTY_FILTERS, filters: [chip({}), chip({ id: "c2" })] };
    render(<Harness initial={initial} onState={onState} />);
    await user.click(screen.getByRole("button", { name: "database.table.filter.or" }));
    expect(onState.mock.lastCall![0].conjunction).toBe("or");
  });

  test("raw WHERE is validated before it applies", async () => {
    const user = userEvent.setup();
    const onState = vi.fn();
    render(<Harness onState={onState} />);
    await user.click(screen.getByRole("button", { name: "database.table.filter.whereToggle" }));
    const input = screen.getByRole("textbox", { name: "database.table.filter.whereLabel" });
    await user.type(input, "id = 1; drop table x{Enter}");
    expect(screen.getByRole("alert").textContent).toBe("Semicolons are not allowed");
    expect(onState).not.toHaveBeenCalled();
    await user.clear(input);
    await user.type(input, "id > 10{Enter}");
    expect(onState.mock.lastCall![0].where).toBe("id > 10");
    expect(screen.getByRole("button", { name: /WHERE id > 10/ })).toBeTruthy();
  });

  test("sort chips mirror the sort and can be flipped or removed", () => {
    const onState = vi.fn();
    render(<Harness sort={[{ column: 2, descending: false }]} onState={onState} />);
    fireEvent.click(screen.getByText("customer_name"));
    expect(onState.mock.lastCall![1]).toEqual([{ column: 2, descending: true }]);
    fireEvent.click(screen.getByRole("button", { name: "database.table.filter.removeSort" }));
    expect(onState.mock.lastCall![1]).toEqual([]);
  });
});
