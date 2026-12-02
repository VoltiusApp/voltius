import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ColumnInfo, TableDetails } from "@/lib/database/types";
import { ER_COLORS } from "../tools/er/erColors";
import { RelationsView } from "./RelationsView";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

const column = (name: string, primaryKeyOrdinal = 0): ColumnInfo => ({
  name,
  type: "integer",
  nullable: false,
  defaultValue: null,
  comment: null,
  collation: null,
  primaryKeyOrdinal,
  writable: true,
  autoIncrement: false,
});

const orders: TableDetails = {
  ref: { schema: "shop", name: "orders", kind: "table" },
  columns: [column("id", 1), column("customer_id")],
  primaryKey: ["id"],
  indexes: [],
  foreignKeys: [{
    name: "orders_customer_id_fkey",
    schema: "shop",
    table: "orders",
    columns: ["customer_id"],
    refSchema: "shop",
    refTable: "customers",
    refColumns: ["id"],
  }],
  referencedBy: [],
  constraints: [],
  triggers: [],
  comment: null,
};

afterEach(cleanup);

describe("relations diagram", () => {
  it("draws foreign key lines and table outlines in colors every theme shows", () => {
    render(<RelationsView details={orders} onOpenTable={() => {}} />);
    const diagram = screen.getAllByRole("img", { name: "database.table.relations.diagram" })[0];
    const edges = [...diagram.querySelectorAll(":scope > path")];
    expect(edges).toHaveLength(1);
    expect(edges[0].getAttribute("stroke")).toBe(ER_COLORS.edge);
    const outlines = [...diagram.querySelectorAll("g > rect:first-child")].map((r) => r.getAttribute("stroke"));
    expect(outlines).toContain(ER_COLORS.nodeBorder);
    expect(diagram.innerHTML).not.toContain("--t-border-hover");
  });
});
