// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

import type { Connection } from "@/types";
import { useDatabaseWorkbenchStore } from "@/stores/databaseWorkbenchStore";
import { tableObjectKey } from "@/lib/database/schemaObjects";
import { dbSession } from "@/lib/database/schemaTestFixtures";
import { QueryHistoryList } from "./QueryLibrary";

const HOST = "c1";
const connection = { id: HOST, name: "shop", host: "db.local", port: 5432, database: { engine: "postgres", database: "shop" } } as unknown as Connection;
const orders = tableObjectKey({ schema: "public", table: "orders" }, "table", null);
const clearButton = () => screen.getByRole("button", { name: "database.history.clear" }) as HTMLButtonElement;
const show = () => render(<QueryHistoryList sessionId="s1" session={dbSession({ hostId: HOST })} connection={connection} />);

afterEach(cleanup);

beforeEach(() => {
  useDatabaseWorkbenchStore.setState({ drafts: {}, history: [], objects: {} });
});

test("Clear history is greyed out with nothing recorded for the host", () => {
  show();
  expect(clearButton().disabled).toBe(true);
});

test("a host with only recent objects can clear them, and its pins stay", () => {
  useDatabaseWorkbenchStore.setState({ objects: { [HOST]: { pinned: [orders], recent: [orders] } } });
  show();
  expect(clearButton().disabled).toBe(false);
  fireEvent.click(clearButton());
  screen.getByText("database.history.clearMessage");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "database.history.clear" }));
  expect(useDatabaseWorkbenchStore.getState().objects[HOST]).toMatchObject({ pinned: [orders], recent: [] });
  expect(clearButton().disabled).toBe(true);
});
