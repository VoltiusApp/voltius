import { create } from "zustand";
import { persist } from "zustand/middleware";
import { touchAppSetting, writeAndTouchUnlessLocked } from "./appSettingsTimestampStore";
import { storeSetting } from "@/services/policy/effectiveCore";
import {
  DEFAULT_COLUMN_WIDTHS, DEFAULT_VISIBLE_COLS, LEGACY_DEFAULT_SIZE_WIDTH,
  type ColumnWidths, type VisibleCols,
} from "@/components/filetransfer/SFTPTypes";

import { DEFAULT_EDITOR_MAX_BYTES } from "@/services/editorLimits";

export { DEFAULT_EDITOR_MAX_BYTES };

export const DEFAULT_AUTO_REFRESH_INTERVAL_MS = 2000;

export const DEFAULT_PARALLEL_TRANSFERS = 4;
export const MAX_PARALLEL_TRANSFERS = 10;

export function transferLimit(value: number): number {
  return Number.isFinite(value)
    ? Math.max(1, Math.min(MAX_PARALLEL_TRANSFERS, Math.trunc(value)))
    : DEFAULT_PARALLEL_TRANSFERS;
}

interface SftpSettingsStore {
  parallelTransfers: number;
  setParallelTransfers: (v: number) => void;
  autoRefreshIntervalMs: number;
  setAutoRefreshIntervalMs: (v: number) => void;
  editorAutoSave: boolean;
  setEditorAutoSave: (v: boolean) => void;
  editorMaxBytes: number;
  setEditorMaxBytes: (n: number) => void;
  /** Show dotfiles in file panes. Persisted so the choice sticks across panes,
   *  sessions, and relaunches (as mainstream SFTP clients do). */
  showHidden: boolean;
  setShowHidden: (v: boolean) => void;
  /** The terminal side panel lists folders as a tree instead of a flat list. */
  panelTree: boolean;
  setPanelTree: (v: boolean) => void;
  /** Column widths and per-column visibility. Persisted and shared by every pane
   *  for the same reason as `showHidden`: a pane remount used to throw them away. */
  columnWidths: ColumnWidths;
  setColumnWidths: (update: Updater<ColumnWidths>) => void;
  visibleColumns: VisibleCols;
  setVisibleColumns: (update: Updater<VisibleCols>) => void;
}

type Updater<T> = T | ((prev: T) => T);

const applyUpdate = <T,>(update: Updater<T>, prev: T): T =>
  typeof update === "function" ? (update as (p: T) => T)(prev) : update;

// Every setter reports its leaf; the settings registry decides whether it syncs.
const sftpKey = (key: keyof SftpSettingsStore) => `appSettings.sftp.${key}`;
const touchSftp = (key: keyof SftpSettingsStore) => touchAppSetting(sftpKey(key));

export function migrateSftpSettings(persisted: unknown, version: number): unknown {
  const state = (persisted ?? {}) as { columnWidths?: ColumnWidths };
  if (version < 1 && state.columnWidths?.size === LEGACY_DEFAULT_SIZE_WIDTH) {
    state.columnWidths = { ...state.columnWidths, size: DEFAULT_COLUMN_WIDTHS.size };
  }
  return state;
}

export const useSftpSettingsStore = create<SftpSettingsStore>()(
  persist(
    (set) => ({
      parallelTransfers: DEFAULT_PARALLEL_TRANSFERS,
      setParallelTransfers: (v) => { set({ parallelTransfers: transferLimit(v) }); touchSftp("parallelTransfers"); },
      autoRefreshIntervalMs: DEFAULT_AUTO_REFRESH_INTERVAL_MS,
      setAutoRefreshIntervalMs: (v) =>
        writeAndTouchUnlessLocked(sftpKey("autoRefreshIntervalMs"), () => set({ autoRefreshIntervalMs: v })),
      editorAutoSave: false,
      setEditorAutoSave: (v) => { set({ editorAutoSave: v }); touchSftp("editorAutoSave"); },
      editorMaxBytes: DEFAULT_EDITOR_MAX_BYTES,
      setEditorMaxBytes: (n) => { set({ editorMaxBytes: n }); touchSftp("editorMaxBytes"); },
      showHidden: false,
      setShowHidden: (v) => { set({ showHidden: v }); touchSftp("showHidden"); },
      panelTree: false,
      setPanelTree: (v) => { set({ panelTree: v }); touchSftp("panelTree"); },
      columnWidths: DEFAULT_COLUMN_WIDTHS,
      setColumnWidths: (update) => { set((s) => ({ columnWidths: applyUpdate(update, s.columnWidths) })); touchSftp("columnWidths"); },
      visibleColumns: DEFAULT_VISIBLE_COLS,
      setVisibleColumns: (update) => { set((s) => ({ visibleColumns: applyUpdate(update, s.visibleColumns) })); touchSftp("visibleColumns"); },
    }),
    {
      name: "voltius-sftp-settings",
      version: 1,
      migrate: (persisted, version) => migrateSftpSettings(persisted, version) as SftpSettingsStore,
      merge: (persisted, current) => {
        const state = { ...current, ...(persisted as Partial<SftpSettingsStore>) };
        return { ...state, parallelTransfers: transferLimit(state.parallelTransfers) };
      },
    },
  ),
);

export const autoRefreshIntervalSetting = storeSetting(useSftpSettingsStore, "autoRefreshIntervalMs", sftpKey("autoRefreshIntervalMs"));
