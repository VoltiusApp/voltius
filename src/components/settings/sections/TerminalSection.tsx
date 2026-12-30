import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { useToggle } from "@/stores/toggleSettingsStore";
import { Setting } from "@/components/settings/Setting";
import { Icon } from "@iconify/react";
import { KeywordRulesEditor } from "./KeywordRulesEditor";
import { SettingRow } from "./shared";
import { useIsMobile } from "@/utils/platform";
import { useUIStore } from "@/stores/uiStore";
import { useExtraKeyName, useExtraKeysLayout } from "@/components/mobile/useExtraKeys";

const TERMINAL_ROWS = [
  "terminal.cursorStyle",
  "toggles.cursor-blink",
  "toggles.scroll-minimap",
  "toggles.select-to-copy",
  "toggles.drag-selects-text",
  "toggles.ignore-bracketed-paste",
  "toggles.paste-image-as-path",
  "toggles.ctrl-copy-paste-to-terminal",
  "toggles.command-history",
  "toggles.collapse-snippet-folders",
  "toggles.volume-down-ctrl",
  "toggles.keyword-highlight",
];

function ExtraKeysRow() {
  const { t } = useTranslation();
  const name = useExtraKeyName();
  const { layout, atDefault, reset } = useExtraKeysLayout();
  const openEditor = useUIStore((s) => s.setExtraKeysEditorOpen);
  return (
    <SettingRow
      title={t("settings.terminal.extraKeys.title")}
      desc={<span className="line-clamp-2">{layout.map((e) => name(e.key)).join(", ")}</span>}
      syncKey="appSettings.terminal.extraKeys"
      dirty={!atDefault}
      onReset={reset}
    >
      <button data-row-control data-extra-keys-open onClick={() => openEditor(true)} aria-label={t("settings.terminal.extraKeys.edit")}
        className="w-10 h-10 rounded-full flex items-center justify-center text-(--t-text-dim)">
        <Icon icon="lucide:chevron-right" width={20} />
      </button>
    </SettingRow>
  );
}

export default function TerminalSection() {
  const { t } = useTranslation();
  const [keywordHighlight] = useToggle("keyword-highlight");
  const isMobile = useIsMobile();

  return (
    <div className="p-6 space-y-6">
      <div>
        <h3 className="text-xs font-bold uppercase section-label tracking-widest mb-4 text-(--t-text-dim)">
          {t("settings.terminal.heading")}
        </h3>
        <Setting id="terminal.scrollbackLines" variant="card" />
        {TERMINAL_ROWS.map((id) => (
          <Fragment key={id}>
            {id === "toggles.keyword-highlight" && isMobile && <ExtraKeysRow />}
            <Setting id={id} variant="card" className="mt-4" />
          </Fragment>
        ))}
        {keywordHighlight && <KeywordRulesEditor />}
      </div>
    </div>
  );
}
