import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@iconify/react", () => ({ Icon: () => <span /> }));
vi.mock("@/i18n", () => ({ default: { t: (key: string) => key, language: "en" } }));
vi.mock("@/lib/database/client", () => ({ query: vi.fn(), transaction: vi.fn(), cancel: vi.fn() }));

import type { WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { TableActionsMenu } from "./TableActionsMenu";
import { clearUnsaved, setUnsaved } from "./unsavedRegistry";

const session = { id: "s1", name: "shop", engine: "postgresql", writable: true, environment: "" } as unknown as WorkbenchSession;
const object = { schema: "public", name: "orders", kind: "table" as const };

function openMenu() {
  render(<TableActionsMenu session={session} tabId="tt1" object={object} onRefresh={vi.fn()} onDataChanged={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "database.table.actions.menu" }));
}

const item = (kind: string) => screen.getByText("database.table.actions." + kind).closest("button") as HTMLButtonElement;

afterEach(() => {
  cleanup();
  clearUnsaved("tt1");
});

describe("TableActionsMenu", () => {
  test("rename and truncate wait for pending row edits; duplicate and drop stay available", () => {
    setUnsaved("tt1", true, "data");
    openMenu();
    for (const kind of ["rename", "truncate"]) {
      expect(item(kind).disabled).toBe(true);
      expect(item(kind).title).toBe("database.table.actions.finishPending");
    }
    expect(item("duplicate").disabled).toBe(false);
    expect(item("drop").disabled).toBe(false);
  });

  test("a design draft blocks rename (the tab reopens) but not truncate", () => {
    setUnsaved("tt1", true, "design");
    openMenu();
    expect(item("rename").disabled).toBe(true);
    expect(item("truncate").disabled).toBe(false);
  });

  test("everything is available once the edits are gone", () => {
    openMenu();
    act(() => setUnsaved("tt1", false, "data"));
    expect(item("rename").disabled).toBe(false);
    expect(item("truncate").disabled).toBe(false);
  });
});
