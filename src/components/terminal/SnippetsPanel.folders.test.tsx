import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SnippetsPanel } from "./SnippetsPanel";
import { useSnippetStore } from "@/stores/snippetStore";
import { useSnippetFolderStore } from "@/stores/snippetFolderStore";
import { useToggleSettingsStore } from "@/stores/toggleSettingsStore";
import { useUIStore } from "@/stores/uiStore";
import type { Folder, Snippet } from "@/types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

const folder = (id: string, name: string) =>
  ({ id, name, object_type: "snippet", vault_id: "personal", created_at: "", updated_at: "", clocks: {} }) as Folder;
const snippet = (id: string, name: string, folder_id?: string, favorite = false) =>
  ({ id, name, folder_id, favorite, steps: [], tags: [], vault_id: "personal" }) as unknown as Snippet;

beforeEach(() => {
  useSnippetStore.setState({
    snippets: [snippet("s1", "deploy", "f-ops"), snippet("s2", "backup", "f-db")],
    loading: false,
    recentSnippetIds: [],
    loadSnippets: async () => {},
  });
  useSnippetFolderStore.setState({ folders: [folder("f-ops", "Ops"), folder("f-db", "Database")], loadFolders: async () => {} });
  useToggleSettingsStore.setState({ values: {} });
  useUIStore.setState({ rightPanelOpen: true });
});
afterEach(cleanup);

const shown = (name: string) => screen.queryByText(name) !== null;
const search = (value: string) =>
  fireEvent.change(screen.getByPlaceholderText("terminal.snippets.searchPlaceholder"), { target: { value } });
const setOpen = (rightPanelOpen: boolean) => act(() => useUIStore.setState({ rightPanelOpen }));
const startCollapsed = () => useToggleSettingsStore.setState({ values: { "collapse-snippet-folders": true } });

test("a search hides folders with no matching snippet", () => {
  render(<SnippetsPanel />);
  search("deploy");

  expect(screen.queryByText("Ops")).not.toBeNull();
  expect(screen.queryByText("Database")).toBeNull();
});

test("folders start expanded, and reopening the panel keeps what was collapsed", () => {
  render(<SnippetsPanel />);
  expect(shown("deploy")).toBe(true);
  fireEvent.click(screen.getByText("Ops"));

  setOpen(false);
  setOpen(true);

  expect(shown("deploy")).toBe(false);
  expect(shown("backup")).toBe(true);
});

test("with the setting on, folders start collapsed and open one by one", () => {
  startCollapsed();
  render(<SnippetsPanel />);
  expect(shown("deploy")).toBe(false);
  expect(shown("backup")).toBe(false);

  fireEvent.click(screen.getByText("Ops"));

  expect(shown("deploy")).toBe(true);
  expect(shown("backup")).toBe(false);
});

test("with the setting on, reopening the panel collapses every folder again", () => {
  startCollapsed();
  render(<SnippetsPanel />);
  fireEvent.click(screen.getByText("Ops"));
  expect(shown("deploy")).toBe(true);

  setOpen(false);
  setOpen(true);

  expect(shown("deploy")).toBe(false);
});

test("a folder that loads after the panel opened starts collapsed too", () => {
  startCollapsed();
  useSnippetFolderStore.setState({ folders: [] });
  render(<SnippetsPanel />);

  act(() => useSnippetFolderStore.setState({ folders: [folder("f-ops", "Ops")] }));

  expect(shown("Ops")).toBe(true);
  expect(shown("deploy")).toBe(false);
});

test("collapse all and expand all reach every folder", () => {
  render(<SnippetsPanel />);
  fireEvent.click(screen.getByText("Ops"));

  fireEvent.click(screen.getByTitle("layout.hostTree.collapseAll"));
  expect(shown("deploy") || shown("backup")).toBe(false);

  fireEvent.click(screen.getByTitle("layout.hostTree.expandAll"));
  expect(shown("deploy") && shown("backup")).toBe(true);
});

test("a search opens collapsed folders and leaves them collapsed afterwards", () => {
  render(<SnippetsPanel />);
  fireEvent.click(screen.getByText("Ops"));

  search("deploy");
  expect(shown("deploy")).toBe(true);
  // The header has nothing to toggle while the search holds the folder open.
  fireEvent.click(screen.getByText("Ops"));
  expect(screen.getByTitle<HTMLButtonElement>("layout.hostTree.collapseAll").disabled).toBe(true);

  search("");
  expect(shown("deploy")).toBe(false);
});

test("with the setting on, clearing a search brings back only the folder that was open", () => {
  startCollapsed();
  render(<SnippetsPanel />);
  fireEvent.click(screen.getByText("Database"));

  search("deploy");
  expect(shown("deploy")).toBe(true);
  search("");

  expect(shown("deploy")).toBe(false);
  expect(shown("backup")).toBe(true);
});

test("a search of only spaces is no search", () => {
  startCollapsed();
  render(<SnippetsPanel />);
  search(" ");

  expect(shown("Ops")).toBe(true);
  expect(shown("deploy")).toBe(false);
});

test("favorites and recent snippets stay visible when folders start collapsed", () => {
  startCollapsed();
  useSnippetStore.setState({
    snippets: [snippet("s1", "deploy", "f-ops", true), snippet("s2", "backup", "f-db"), snippet("s3", "loose")],
    recentSnippetIds: ["s2"],
  });
  render(<SnippetsPanel />);

  expect(screen.getAllByText("deploy")).toHaveLength(1);
  expect(screen.getAllByText("backup")).toHaveLength(1);
  expect(shown("loose")).toBe(true);
});
