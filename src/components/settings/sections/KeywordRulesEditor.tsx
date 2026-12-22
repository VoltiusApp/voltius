import { useRef, useState, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { ChipInput } from "@/components/shared/ChipInput";
import { PickerSurface } from "@/components/shared/PickerSurface";
import { Toggle } from "@/components/shared/Toggle";
import { useTerminalSettingsStore } from "@/stores/terminalSettingsStore";
import { useThemeStore } from "@/stores/themeStore";
import { ANSI_SLOTS, MAX_KEYWORD_RULES, sanitizeKeywordRules, type AnsiSlot, type KeywordRule } from "@/utils/keywordMatcher";
import { compilePattern } from "@/utils/keywordPatterns";
import { useSlowPatterns } from "@/services/patterns/patternRunner";
import { ManagedNote } from "@/components/shared/ManagedNote";
import { usePolicyLock } from "@/stores/policyStore";
import { SETTINGS_SURFACE } from "./shared";

const K = "settings.terminal.keywordHighlight";
const NEW_RULE_COLORS: AnsiSlot[] = ["red", "yellow", "green", "blue", "magenta", "cyan"];

const useSlotColor = (slot: AnsiSlot) => useThemeStore((s) => s.getActiveTheme().terminal[slot]);

function Swatch({ slot, className }: { slot: AnsiSlot; className: string }) {
  return <span className={className} style={{ background: useSlotColor(slot) }} />;
}

/** The i18n key of what keeps a pattern from being used. */
function usePatternProblem(rule: KeywordRule, word: string): string | null {
  const slow = useSlowPatterns((s) => s.slow.has(word));
  if (!rule.regex) return null;
  if (!compilePattern(word)) return "invalidPattern";
  return slow ? "slowPattern" : null;
}

function WordChip({ rule, word, children }: { rule: KeywordRule; word: string; children: ReactNode }) {
  const { t } = useTranslation();
  const problem = usePatternProblem(rule, word);
  return (
    <span
      title={problem ? t(`${K}.${problem}`) : undefined}
      className={`flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium border bg-(--t-bg-terminal) ${problem ? "border-(--t-status-error) line-through" : "border-(--t-border)"}${rule.regex ? " font-mono break-all" : ""}`}
      style={{ color: useSlotColor(rule.color) }}
    >
      {children}
    </span>
  );
}

function RuleRow({ rule, onChange, onDelete }: {
  rule: KeywordRule;
  onChange: (next: KeywordRule) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const [input, setInput] = useState("");
  const [picking, setPicking] = useState(false);
  const swatchRef = useRef<HTMLButtonElement>(null);
  const patterns = useRef<string[]>([]);

  // Plain keywords are stored in lower case, which would turn \S into \s: a pattern switched back gets its own case.
  const toggleRegex = () => {
    if (rule.regex) patterns.current = rule.words;
    const original = (word: string) => patterns.current.find((pattern) => pattern.toLowerCase() === word) ?? word;
    onChange({ ...rule, regex: !rule.regex, words: rule.regex ? rule.words : rule.words.map(original) });
  };

  const placeholder = t(`${K}.${rule.regex ? "patternsPlaceholder" : "wordsPlaceholder"}`);

  return (
    <div data-testid="keyword-rule" className="flex items-start gap-2">
      <button
        ref={swatchRef}
        type="button"
        aria-label={`${t(`${K}.color`)}: ${t(`themeCreator.fields.${rule.color}`)}`}
        aria-haspopup="listbox"
        aria-expanded={picking}
        onClick={() => setPicking((open) => !open)}
        className="mt-1.5 shrink-0 rounded-md p-1 border border-(--t-border) hover-edge transition-colors"
      >
        <RuleSwatch slot={rule.color} />
      </button>
      <PickerSurface open={picking} onClose={() => setPicking(false)} anchorRef={swatchRef} title={t(`${K}.color`)} width="content">
        <div role="listbox" aria-label={t(`${K}.color`)} className="grid grid-cols-8 gap-1.5 p-2">
          {ANSI_SLOTS.map((slot) => (
            <button
              key={slot}
              type="button"
              role="option"
              aria-selected={slot === rule.color}
              aria-label={t(`themeCreator.fields.${slot}`)}
              onClick={() => {
                onChange({ ...rule, color: slot });
                setPicking(false);
              }}
              className={`rounded-md p-1 border transition-colors ${slot === rule.color ? "border-(--t-accent)" : "border-transparent hover-edge"}`}
            >
              <Swatch slot={slot} className="block w-5 h-5 rounded-sm" />
            </button>
          ))}
        </div>
      </PickerSurface>
      <div className="flex-1 min-w-0">
        <ChipInput
          value={rule.words}
          input={input}
          onInputChange={setInput}
          onAdd={(word) => {
            onChange({ ...rule, words: [...rule.words, word] });
            setInput("");
          }}
          onRemove={(word) => onChange({ ...rule, words: rule.words.filter((w) => w !== word) })}
          renderChip={(word, children) => <WordChip key={word} rule={rule} word={word}>{children}</WordChip>}
          addOnComma={!rule.regex}
          removeLabel={(word) => t(`${K}.removeWord`, { word })}
          placeholder={placeholder}
          ariaLabel={placeholder}
        />
      </div>
      <div className="flex items-center gap-2 shrink-0 mt-2">
        <button
          type="button"
          onClick={toggleRegex}
          aria-pressed={!!rule.regex}
          aria-label={t(`${K}.regex`)}
          title={t(`${K}.regex`)}
          className={`p-1 rounded-md border transition-colors ${rule.regex ? "border-(--t-accent) text-(--t-accent)" : "border-transparent text-(--t-text-dim) hover:text-(--t-text-primary)"}`}
        >
          <Icon icon="lucide:regex" width={14} />
        </button>
        <Toggle checked={rule.enabled} onChange={(enabled) => onChange({ ...rule, enabled })} aria-label={t(`${K}.ruleEnabled`)} />
        <button
          type="button"
          onClick={onDelete}
          aria-label={t(`${K}.deleteRule`)}
          className="p-1 rounded-md text-(--t-text-dim) hover:text-(--t-status-error) transition-colors"
        >
          <Icon icon="lucide:trash-2" width={14} />
        </button>
      </div>
    </div>
  );
}

function RuleSwatch({ slot }: { slot: AnsiSlot }) {
  return <Swatch slot={slot} className="block w-4 h-4 rounded-sm" />;
}

function AdminRuleRow({ rule }: { rule: KeywordRule }) {
  return (
    <div data-testid="keyword-rule-admin" className={`flex items-start gap-2${rule.enabled ? "" : " opacity-45"}`}>
      <span className="mt-1.5 shrink-0 rounded-md p-1 border border-(--t-border)">
        <RuleSwatch slot={rule.color} />
      </span>
      <div className="flex-1 min-w-0 flex flex-wrap items-center gap-1.5 px-2.5 py-2 rounded-lg min-h-[38px] border border-(--t-border) bg-(--t-bg-base)">
        {rule.words.map((word) => <WordChip key={word} rule={rule} word={word}>{word}</WordChip>)}
      </div>
    </div>
  );
}

function useAdminRules(): { rules: KeywordRule[]; teams: string[] } {
  const lock = usePolicyLock("appSettings.terminal.keywordRules");
  return lock.locked ? { rules: sanitizeKeywordRules(lock.value), teams: lock.teams } : { rules: [], teams: [] };
}

export function KeywordRulesEditor() {
  const { t } = useTranslation();
  const { rules: adminRules, teams: adminTeams } = useAdminRules();
  const rules = useTerminalSettingsStore((s) => s.keywordRules);
  const setRules = useTerminalSettingsStore((s) => s.setKeywordRules);

  const addRule = () => {
    const color = NEW_RULE_COLORS.find((slot) => !rules.some((rule) => rule.color === slot)) ?? "blue";
    setRules([...rules, { id: crypto.randomUUID(), color, words: [], enabled: true }]);
  };

  return (
    <div className={`mt-2 ${SETTINGS_SURFACE} p-4 space-y-3`}>
      {adminRules.length > 0 && (
        <div className="space-y-3 pb-3 border-b border-(--t-border)">
          <ManagedNote teams={adminTeams} />
          {adminRules.map((rule) => <AdminRuleRow key={`admin-${rule.id}`} rule={rule} />)}
        </div>
      )}
      {rules.map((rule) => (
        <RuleRow
          key={`user-${rule.id}`}
          rule={rule}
          onChange={(next) => setRules(rules.map((r) => (r.id === next.id ? next : r)))}
          onDelete={() => setRules(rules.filter((r) => r.id !== rule.id))}
        />
      ))}
      <button
        type="button"
        disabled={rules.length >= MAX_KEYWORD_RULES}
        onClick={addRule}
        className="flex items-center gap-1.5 text-xs text-(--t-text-secondary) hover:text-(--t-text-primary) transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
      >
        <Icon icon="lucide:plus" width={12} />
        {t(`${K}.addRule`)}
      </button>
    </div>
  );
}
