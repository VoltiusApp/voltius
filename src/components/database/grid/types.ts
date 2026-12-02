// Shared types of the data grid. Kept separate from DataGrid.tsx so the pure
// helpers (pendingChanges, gridClipboard, columnLayout) do not import React.

export interface GridColumn {
  name: string;
  type: string;
  writable: boolean;
  nullable?: boolean;
  /** 1-based position inside the primary key; 0/undefined when not part of it. */
  primaryKeyOrdinal?: number;
  foreignKey?: { schema: string; table: string; column: string };
  comment?: string | null;
}

/** A cell address in view coordinates: `row` is the display row, `col` the visible column slot. */
export interface CellPos {
  row: number;
  col: number;
}

/** Inclusive rectangle in view coordinates. */
export interface GridRange {
  r0: number;
  r1: number;
  c0: number;
  c1: number;
}
