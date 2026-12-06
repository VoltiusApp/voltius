// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

import type { Connection, DatabaseEnvironment } from "@/types";
import { useProductionConfirm, type ConfirmOptions } from "./useProductionConfirm";

afterEach(cleanup);

function Harness({ environment, run, options }: { environment?: DatabaseEnvironment; run: () => void; options?: ConfirmOptions }) {
  const connection = environment && ({ database: { engine: "postgres", environment } } as unknown as Connection);
  const { request, dialog } = useProductionConfirm(connection || undefined, run, "the message", options);
  return (
    <>
      <button type="button" onClick={request}>go</button>
      {dialog}
    </>
  );
}

test("runs at once off production", () => {
  const run = vi.fn();
  render(<Harness environment="staging" run={run} />);
  fireEvent.click(screen.getByText("go"));
  expect(run).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("the message")).toBeNull();
});

test("on production, asks first and runs only once confirmed", () => {
  const run = vi.fn();
  render(<Harness environment="production" run={run} />);
  fireEvent.click(screen.getByText("go"));
  expect(screen.getByText("database.workspace.edit.productionTitle")).toBeTruthy();
  expect(run).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "database.workspace.edit.apply" }));
  expect(run).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("the message")).toBeNull();
});

test("cancelling runs nothing", () => {
  const run = vi.fn();
  render(<Harness environment="production" run={run} />);
  fireEvent.click(screen.getByText("go"));
  fireEvent.click(screen.getByRole("button", { name: "common.action.cancel" }));
  expect(run).not.toHaveBeenCalled();
});

test("`ask` asks on every host under its own title", () => {
  const run = vi.fn();
  render(<Harness run={run} options={{ ask: "Replace every row?", confirmLabel: "Import" }} />);
  fireEvent.click(screen.getByText("go"));
  expect(screen.getByText("Replace every row?")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Import" }));
  expect(run).toHaveBeenCalledTimes(1);
});

test("`productionTitle` names what production confirms, over `ask`", () => {
  render(<Harness environment="production" run={vi.fn()} options={{ ask: "Replace every row?", productionTitle: "Import into production?" }} />);
  fireEvent.click(screen.getByText("go"));
  expect(screen.getByText("Import into production?")).toBeTruthy();
  expect(screen.queryByText("Replace every row?")).toBeNull();
});
