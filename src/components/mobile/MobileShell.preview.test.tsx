import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act, fireEvent, waitFor } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/services/teamVaultSync", () => ({ fetchTeamData: vi.fn(async () => {}) }));

vi.mock("./MobileSessionLayer", () => ({ default: () => null }));
vi.mock("@/hooks/usePfToastBridge", () => ({ usePfToastBridge: () => {} }));
vi.mock("./screens/MobileHostsScreen", () => ({ default: () => <Probe id="hosts" /> }));
vi.mock("./screens/MobileKeychainScreen", () => ({ default: () => <Probe id="keychain" /> }));
vi.mock("./sheets/HostActionsSheet", () => ({ default: () => <Probe id="host-actions" /> }));
vi.mock("./sheets/VaultSwitcherSheet", () => ({ default: () => <Probe id="vault-switcher" /> }));
vi.mock("@/components/hosts/TeamSessions", () => ({ TeamSessions: () => <Probe id="team-sessions" /> }));
vi.mock("./panels/MobileSftpScreen", () => ({ default: () => null }));
vi.mock("./screens/MobileSnippetsScreen", () => ({ default: () => <Probe id="snippets" /> }));
vi.mock("@/components/snippets/ScriptEditor", () => ({ ScriptEditor: () => null }));
vi.mock("./MobileRemoteDeviceSessions", () => ({ default: () => <div>remote-sessions</div> }));

import { usePreviewActive } from "@/hooks/previewScope";
import MobileShell from "./MobileShell";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import { useSessionStore } from "@/stores/sessionStore";
import { pinWindow, PHONE_LANDSCAPE } from "@/test/windowSize";
import { stubAnimate, unstubAnimate } from "@/test/stubAnimate";
import { startPreview, stopPreview } from "@/test/preview";
import { revealTerminal } from "./revealTerminal";
import { useSnippetStore } from "@/stores/snippetStore";
import { useNotificationStore } from "@/stores/notificationStore";
import { usePreviewStore } from "@/stores/previewStore";

function Probe({ id }: { id: string }) {
  return <div data-testid={id}>{String(usePreviewActive() !== null)}</div>;
}

beforeEach(() => {
  // Phone-sized by default: the wide rail has its own tests below.
  pinWindow(390);
  useMobileNavStore.setState({ tab: "hosts", stack: [], sheet: null });
  useSessionStore.setState({ sessions: [] });
  startPreview();
});
afterEach(() => {
  cleanup();
  unstubAnimate();
  stopPreview();
  usePreviewStore.setState({ draft: null });
});

test("tab_screens_and_pushed_pages_are_in_the_content_scope", () => {
  useMobileNavStore.setState({ stack: [{ kind: "more-page", page: "keychain" }] });
  render(<MobileShell />);
  expect(screen.getByTestId("keychain").textContent).toBe("true");
});

test("tab screens are in the content scope", () => {
  render(<MobileShell />);
  expect(screen.getByTestId("hosts").textContent).toBe("true");
});

test("content_sheets_are_in_the_content_scope", () => {
  useMobileNavStore.setState({ sheet: { kind: "host-actions", hostId: "h1" } });
  render(<MobileShell />);
  expect(screen.getByTestId("host-actions").textContent).toBe("true");
});

test("vault_switcher_is_outside_the_content_scope", () => {
  useMobileNavStore.setState({ sheet: { kind: "vault-switcher" } });
  render(<MobileShell />);
  expect(screen.getByTestId("vault-switcher").textContent).toBe("false");
});

test("remote_device_sessions_not_rendered_while_previewing", async () => {
  const { default: Real } = await vi.importActual<typeof import("./screens/MobileHostsScreen")>("./screens/MobileHostsScreen");
  const { PreviewContentScope } = await import("@/hooks/previewScope");
  const view = render(<PreviewContentScope><Real /></PreviewContentScope>);
  expect(view.queryByText("remote-sessions")).toBeNull();
  stopPreview();
  view.rerender(<PreviewContentScope><Real /></PreviewContentScope>);
  expect(view.queryByText("remote-sessions")).not.toBeNull();
});

test("sessions_page_renders_team_sessions", () => {
  useMobileNavStore.setState({ stack: [{ kind: "more-page", page: "sessions" }] });
  render(<MobileShell />);
  expect(screen.getByTestId("team-sessions").textContent).toBe("true");
  expect(document.querySelector("[data-vt-hit-scope] [data-testid='team-sessions']")).not.toBeNull();
  expect(screen.getByTestId("team-sessions").parentElement!.className).toMatch(/(?=.*\bpx-4\b)(?=.*\bbreak-words\b)/);
});

test("draft_bar_in_the_column_only_while_the_sheet_is_closed", () => {
  const bars = () => document.querySelectorAll("[data-mobile-view-as-draft]");
  const { rerender } = render(<MobileShell />);
  expect(bars().length).toBe(0);

  act(() => usePreviewStore.setState({ draft: { role_ids: [], allow: 0, deny: 0 } }));
  rerender(<MobileShell />);
  expect(bars().length).toBe(1);
  expect(bars()[0].previousElementSibling!.hasAttribute("data-mobile-tab-content")).toBe(true);
  expect(bars()[0].nextElementSibling!.hasAttribute("data-mobile-tab-bar")).toBe(true);

  act(() => usePreviewStore.setState({ side: { kind: "access" } }));
  rerender(<MobileShell />);
  expect(bars().length).toBe(1);
  expect(bars()[0].closest("[data-mobile-sheet-footer]")).not.toBeNull();
});

test("wide_shell_replaces_the_bottom_bar_with_the_rail", () => {
  pinWindow(900);
  render(<MobileShell />);
  const rail = document.querySelector("[data-mobile-rail]");
  expect(rail).not.toBeNull();
  expect(rail!.querySelectorAll("[data-mobile-tab]").length).toBe(5);
  expect(document.querySelector("[data-mobile-tab-bar]")).toBeNull();
  // 900 is expanded: the hosts list splits from the terminal detail column.
  expect(document.querySelector("[data-mobile-list-column]")!.className).toContain("w-[360px]");
  expect(document.querySelector("[data-mobile-detail-column]")!.className).toContain("flex-1");
  expect(screen.getByTestId("hosts")).toBeTruthy();
});

test("medium_window_is_one_column_without_the_split", () => {
  pinWindow(700);
  render(<MobileShell />);
  expect(document.querySelector("[data-mobile-rail]")).not.toBeNull();
  expect(document.querySelector("[data-mobile-tab-content]")!.className).toContain("max-w-[840px]");
  expect(document.querySelector("[data-mobile-list-column]")!.className).toBe("contents");
});

test("a_pushed_page_leaves_the_split_list_visible", () => {
  pinWindow(1032);
  useMobileNavStore.setState({ stack: [{ kind: "more-page", page: "keychain" }] });
  render(<MobileShell />);
  expect(document.querySelector("[data-mobile-tab-screen]")).not.toBeNull();
  expect(screen.getByTestId("hosts")).toBeTruthy();
  const page = screen.getByTestId("keychain");
  expect(page.closest("[data-mobile-detail-column]")).not.toBeNull();
  expect(page.closest("[data-mobile-stack-page]")).not.toBeNull();
});

test("expanded_snippets_tab_also_splits", () => {
  pinWindow(1032);
  useMobileNavStore.setState({ tab: "snippets" });
  render(<MobileShell />);
  expect(document.querySelector("[data-mobile-tab-content]")!.className).toContain("flex-row");
});

test("wide_terminal_keeps_the_rail_visible", () => {
  pinWindow(900);
  useMobileNavStore.setState({ tab: "terminal" });
  useSessionStore.setState({ sessions: [{ id: "s1", type: "ssh", status: "connected" }] as never });
  render(<MobileShell />);
  expect(document.querySelector("[data-mobile-rail]")).not.toBeNull();
});

test("a_phone_in_landscape_keeps_the_phone_layout", () => {
  pinWindow(844, PHONE_LANDSCAPE);
  render(<MobileShell />);
  expect(document.querySelector("[data-mobile-rail]")).toBeNull();
  expect(document.querySelector("[data-mobile-tab-bar]")).not.toBeNull();
});

test("the_wide_terminal_uses_the_full_width", () => {
  pinWindow(1032);
  useMobileNavStore.setState({ tab: "terminal" });
  render(<MobileShell />);
  expect(document.querySelector("[data-mobile-tab-content]")!.className).not.toContain("max-w-");
});

const snippet = (id: string, name: string) => ({
  id, name, steps: [{ kind: "script", content: "ls" }], tags: [], favorite: false,
  only_for_connection_tags: [], only_for_distros: [], vault_id: "personal", created_at: "", updated_at: "", clocks: {},
});
const nameInput = () => document.querySelector<HTMLInputElement>("[data-mobile-snippet-name]");
const typeName = (value: string) => fireEvent.change(nameInput()!, { target: { value } });
const answer = async (slug: string) => {
  await act(async () => fireEvent.click(document.querySelector(`[data-edit-leave="${slug}"]`)!));
};

/** The shell on the snippets tab with the editor of "First" open. */
function openSnippetEditor(width: number) {
  stopPreview();
  pinWindow(width);
  useSnippetStore.setState({ snippets: [snippet("s1", "First"), snippet("s2", "Second")] } as never);
  useMobileNavStore.setState({ tab: "snippets", stack: [{ kind: "snippet-edit", snippetId: "s1" }] });
  render(<MobileShell />);
  expect(nameInput()!.value).toBe("First");
}

test.each([[820, 1180], [1180, 820], [390, 1180], [1180, 390]])("a_pushed_page_keeps_typed_text_from_%i_to_%i", async (from, to) => {
  openSnippetEditor(from);
  typeName("Typed");
  act(() => {
    pinWindow(to);
    window.dispatchEvent(new Event("resize"));
  });
  await waitFor(() => expect(document.querySelector("[data-mobile-list-column]")!.className.includes("w-[360px]")).toBe(to >= 840));
  expect(nameInput()!.value).toBe("Typed");
});

test("a_second_editor_opened_from_the_split_list_shows_its_own_snippet", () => {
  openSnippetEditor(1180);
  act(() => useMobileNavStore.getState().push({ kind: "snippet-edit", snippetId: "s2" }));
  expect(nameInput()!.value).toBe("Second");
});

test("opening_a_second_editor_over_unsaved_edits_asks_first", async () => {
  openSnippetEditor(1180);
  typeName("Typed");
  act(() => useMobileNavStore.getState().push({ kind: "snippet-edit", snippetId: "s2" }));
  expect(nameInput()!.value).toBe("Typed");
  await answer("discard-confirm");
  expect(nameInput()!.value).toBe("Second");
  expect(useMobileNavStore.getState().stack).toEqual([{ kind: "snippet-edit", snippetId: "s2" }]);
});

test("a_rail_tap_over_unsaved_edits_asks_and_can_be_called_off", async () => {
  openSnippetEditor(1180);
  typeName("Typed");
  fireEvent.click(more());
  expect(useMobileNavStore.getState().tab).toBe("snippets");
  await answer("keep");
  expect(nameInput()!.value).toBe("Typed");

  fireEvent.click(more());
  await answer("discard-confirm");
  expect(useMobileNavStore.getState()).toMatchObject({ tab: "more", stack: [] });
});

test("a_rail_tap_can_save_the_edits_before_it_leaves", async () => {
  const updateSnippet = vi.fn(async () => {});
  openSnippetEditor(1180);
  useSnippetStore.setState({ updateSnippet } as never);
  await waitFor(() => expect(nameInput()).not.toBeNull());
  typeName("Typed");
  fireEvent.click(more());
  await answer("save");
  expect(updateSnippet).toHaveBeenCalledWith("s1", expect.objectContaining({ name: "Typed" }));
  expect(useMobileNavStore.getState()).toMatchObject({ tab: "more", stack: [] });
});

test("connecting_in_the_split_closes_the_page_over_the_terminal_but_asks_about_edits", async () => {
  openSnippetEditor(1180);
  typeName("Typed");
  act(() => revealTerminal());
  expect(nameInput()!.value).toBe("Typed");
  await answer("discard-confirm");
  expect(nameInput()).toBeNull();
  expect(useMobileNavStore.getState().tab).toBe("snippets");
});

const more = () => document.querySelector('[data-mobile-rail] [data-mobile-tab="more"]')!;
/** The page on top; one that slides out is still in the document. */
const topName = () => document.querySelector<HTMLInputElement>('[data-mobile-stack-page="top"] [data-mobile-snippet-name]')!.value;

test.each(["discard-confirm", "save"])("a_page_opened_after_%s_does_not_inherit_the_one_sliding_out", async (slug) => {
  stubAnimate();
  openSnippetEditor(1180);
  useSnippetStore.setState({ updateSnippet: vi.fn(async () => {}) } as never);
  typeName("Typed");
  act(() => useMobileNavStore.getState().push({ kind: "snippet-edit", snippetId: "s2" }));
  await answer(slug);
  expect(topName()).toBe("Second");
});

test("a_popped_page_no_longer_holds_navigation_while_it_slides_out", async () => {
  stubAnimate();
  openSnippetEditor(1180);
  typeName("Typed");
  act(() => useMobileNavStore.getState().pop());
  fireEvent.click(more());
  expect(useMobileNavStore.getState().tab).toBe("more");
});

test("pop_then_push_over_unsaved_edits_opens_the_next_page", () => {
  openSnippetEditor(390);
  typeName("Typed");
  act(() => {
    useMobileNavStore.getState().pop();
    useMobileNavStore.getState().push({ kind: "snippet-edit", snippetId: "s2" });
  });
  expect(nameInput()!.value).toBe("Second");
});

test("navigation_during_a_slow_save_waits_for_it_and_the_last_one_wins", async () => {
  let finish!: () => void;
  const updateSnippet = vi.fn(() => new Promise<void>((r) => (finish = r)));
  openSnippetEditor(1180);
  useSnippetStore.setState({ updateSnippet } as never);
  typeName("Typed");
  act(() => useMobileNavStore.getState().push({ kind: "snippet-edit", snippetId: "s2" }));
  await answer("save");
  fireEvent.click(more());
  fireEvent.click(document.querySelector("[data-mobile-snippet-save]")!);
  expect(document.querySelector("[data-mobile-edit-discard]")).toBeNull();
  expect(useMobileNavStore.getState().tab).toBe("snippets");
  await act(async () => finish());
  expect(updateSnippet).toHaveBeenCalledTimes(1);
  expect(useMobileNavStore.getState()).toMatchObject({ tab: "more", stack: [] });
});

test("a_failed_save_keeps_the_page_and_says_so", async () => {
  openSnippetEditor(1180);
  useSnippetStore.setState({ updateSnippet: vi.fn(async () => { throw new Error("offline"); }) } as never);
  typeName("Typed");
  fireEvent.click(more());
  await answer("save");
  expect(nameInput()!.value).toBe("Typed");
  expect(useMobileNavStore.getState().tab).toBe("snippets");
  expect(JSON.stringify(useNotificationStore.getState())).toContain("offline");
  fireEvent.click(more());
  expect(document.querySelector("[data-mobile-edit-discard]")).not.toBeNull();
});
