import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import TerminalSection from "./TerminalSection";
import { useTerminalSettingsStore } from "@/stores/terminalSettingsStore";
import { useToggleSettingsStore } from "@/stores/toggleSettingsStore";
import { DEFAULT_KEYWORD_RULES, MAX_KEYWORD_RULES } from "@/utils/keywordMatcher";
import { useSlowPatterns } from "@/services/patterns/patternRunner";
import { usePolicyStore } from "@/stores/policyStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params?.word ? `${key}:${params.word}` : key),
  }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

const K = "settings.terminal.keywordHighlight";
const rules = () => useTerminalSettingsStore.getState().keywordRules;
const rows = () => screen.getAllByTestId("keyword-rule");
const card = () => screen.getByText(`${K}.title`).closest("[class*='rounded-lg']") as HTMLElement;
const cardSwitch = () => card().querySelector("[role='switch']") as HTMLElement;

beforeEach(() => {
  useToggleSettingsStore.setState({ values: {} });
  useTerminalSettingsStore.setState({ keywordRules: DEFAULT_KEYWORD_RULES });
});
afterEach(cleanup);

describe("keyword highlighting settings", () => {
  it("is on by default and lists the default rules", () => {
    render(<TerminalSection />);
    expect(cardSwitch().getAttribute("aria-checked")).toBe("true");
    expect(rows()).toHaveLength(3);
    expect(within(rows()[0]).getByText("fatal")).toBeTruthy();
  });

  it("hides the rules when switched off", () => {
    render(<TerminalSection />);
    fireEvent.click(cardSwitch());
    expect(useToggleSettingsStore.getState().values["keyword-highlight"]).toBe(false);
    expect(screen.queryAllByTestId("keyword-rule")).toHaveLength(0);
  });

  it("adds a word, lowercased, and removes one", () => {
    render(<TerminalSection />);
    const input = within(rows()[1]).getByRole("textbox");
    fireEvent.change(input, { target: { value: "Slow" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(rules()[1].words).toContain("slow");
    fireEvent.click(within(rows()[1]).getByLabelText(`${K}.removeWord:slow`));
    expect(rules()[1].words).not.toContain("slow");
  });

  it("switches one rule off without touching the others", () => {
    render(<TerminalSection />);
    fireEvent.click(within(rows()[2]).getByRole("switch"));
    expect(rules().map((r) => r.enabled)).toEqual([true, true, false]);
  });

  it("takes patterns with their case and commas once a rule uses regex", () => {
    render(<TerminalSection />);
    fireEvent.click(screen.getByText(`${K}.addRule`));
    fireEvent.click(within(rows()[3]).getByLabelText(`${K}.regex`));
    expect(rules()[3].regex).toBe(true);
    const input = within(rows()[3]).getByRole("textbox");
    fireEvent.change(input, { target: { value: "\\D{2," } });
    expect(rules()[3].words).toEqual([]);
    fireEvent.change(input, { target: { value: "\\D{2,4}" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(rules()[3].words).toEqual(["\\D{2,4}"]);
  });

  it("gives patterns back unharmed when regex is switched off and, after a visit elsewhere, on again", () => {
    const words = ["\\S+", "\\s+", "\\D".repeat(60)];
    useTerminalSettingsStore.getState().setKeywordRules([{ id: "r", color: "red", words, enabled: true, regex: true }]);
    render(<TerminalSection />);
    fireEvent.click(within(rows()[0]).getByLabelText(`${K}.regex`));
    expect(rules()[0].words).toEqual(["\\s+", "\\d".repeat(32)]);
    cleanup();
    render(<TerminalSection />);
    fireEvent.click(within(rows()[0]).getByLabelText(`${K}.regex`));
    expect(rules()[0]).toEqual({ id: "r", color: "red", words, enabled: true, regex: true });
  });

  it("says which pattern is broken and which proved too slow", () => {
    useTerminalSettingsStore.getState().setKeywordRules([{ id: "r", color: "red", words: ["(", "(a+)+$", "ok"], enabled: true, regex: true }]);
    useSlowPatterns.setState({ slow: new Set(["(a+)+$"]) });
    render(<TerminalSection />);
    expect(screen.getAllByRole("alert").map((line) => line.textContent)).toEqual([`(: ${K}.invalidPattern`, `(a+)+$: ${K}.slowPattern`]);
  });

  it("changes a rule's colour", async () => {
    render(<TerminalSection />);
    fireEvent.click(within(rows()[0]).getByLabelText(new RegExp(`^${K}.color`)));
    fireEvent.click(await screen.findByRole("option", { name: "themeCreator.fields.magenta" }));
    expect(rules()[0].color).toBe("magenta");
  });

  it("deletes a rule", () => {
    render(<TerminalSection />);
    fireEvent.click(within(rows()[0]).getByLabelText(`${K}.deleteRule`));
    expect(rules().map((r) => r.id)).toEqual(["warning", "success"]);
  });

  it("adds an empty rule in a colour no rule uses yet", () => {
    render(<TerminalSection />);
    fireEvent.click(screen.getByText(`${K}.addRule`));
    expect(rules()).toHaveLength(4);
    expect(rules()[3]).toMatchObject({ color: "blue", words: [], enabled: true });
  });

  it("stops adding rules at the limit", () => {
    useTerminalSettingsStore.getState().setKeywordRules(
      Array.from({ length: MAX_KEYWORD_RULES }, (_, i) => ({ id: `r${i}`, color: "red" as const, words: [], enabled: true })),
    );
    render(<TerminalSection />);
    expect((screen.getByText(`${K}.addRule`).closest("button") as HTMLButtonElement).disabled).toBe(true);
  });

  it("offers no switch to a kind of rule that is full", () => {
    useTerminalSettingsStore.getState().setKeywordRules([
      ...Array.from({ length: MAX_KEYWORD_RULES }, (_, i) => ({ id: `r${i}`, color: "red" as const, words: [], enabled: true })),
      { id: "regex", color: "blue", words: ["x"], enabled: true, regex: true },
    ]);
    render(<TerminalSection />);
    const switches = screen.getAllByLabelText(`${K}.regex`) as HTMLButtonElement[];
    expect(switches.map((button) => button.disabled)).toEqual([...Array(MAX_KEYWORD_RULES).fill(false), true]);
  });

  it("resets the switch and the rules together", () => {
    useTerminalSettingsStore.getState().setKeywordRules([]);
    render(<TerminalSection />);
    fireEvent.click(within(card()).getByRole("button", { name: /reset/i }));
    expect(rules()).toEqual(DEFAULT_KEYWORD_RULES);
    expect(within(card()).queryByRole("button", { name: /reset/i })).toBeNull();
  });

  it("does not show the defaults as modified once they went through the store", () => {
    useTerminalSettingsStore.getState().setKeywordRules(DEFAULT_KEYWORD_RULES);
    render(<TerminalSection />);
    expect(within(card()).queryByRole("button", { name: /reset/i })).toBeNull();
  });
});

describe("keyword rules under an admin policy", () => {
  const NONE = { policy: {}, defaults: {} };
  afterEach(() => usePolicyStore.setState({ machine: NONE, server: NONE }));

  it("admin keyword rules are read-only and listed first", () => {
    usePolicyStore.setState({
      machine: {
        policy: { "appSettings.terminal.keywordRules": [{ id: "warning", color: "red", enabled: true, words: ["corp"] }] },
        defaults: {},
      },
    });
    render(<TerminalSection />);
    const admin = screen.getAllByTestId("keyword-rule-admin");
    expect(admin).toHaveLength(1);
    expect(within(admin[0]).getByText("corp")).toBeTruthy();
    expect(within(admin[0]).queryByRole("textbox")).toBeNull();
    expect(within(admin[0]).queryByLabelText(`${K}.deleteRule`)).toBeNull();
    expect(within(admin[0]).queryByRole("switch")).toBeNull();
    expect(admin[0].compareDocumentPosition(rows()[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByText("common.policy.managed").length).toBeGreaterThan(0);

    expect(rows()).toHaveLength(3);
    fireEvent.click(within(rows()[1]).getByLabelText(`${K}.deleteRule`));
    expect(rules().map((r) => r.id)).toEqual(["error", "success"]);
  });
});
