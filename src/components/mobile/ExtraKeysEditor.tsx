import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { useUIStore } from "@/stores/uiStore";
import { useOverlayTransition } from "@/hooks/pageTransition";
import { useBackInterceptor } from "@/hooks/useBackInterceptor";
import { useListReorder } from "@/hooks/useListReorder";
import { APPBAR_TONAL } from "./appBar";
import MobileExtraKeysRow from "./MobileExtraKeysRow";
import ExtraKeyPickerSheet from "./sheets/ExtraKeyPickerSheet";
import type { ExtraKeyEntry, KeyId } from "./extraKeysCore";
import { KEY_STYLE, PaletteKeyFace } from "./mobileKeys";
import { useExtraKeyName, useExtraKeysLayout } from "./useExtraKeys";

type Sheet = { mode: "add" } | { mode: "alt"; key: KeyId } | null;

const CAP = "w-[38px] h-[38px] shrink-0 rounded-[9px] text-sm flex items-center justify-center";
const ICON_BUTTON = "w-12 h-12 shrink-0 rounded-full flex items-center justify-center";

function FixedLine({ label }: { label: string }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-1 px-1 min-h-14 opacity-60">
      <span className="w-10 shrink-0" />
      <span className={`${CAP} font-semibold`} style={KEY_STYLE}>{label}</span>
      <div className="flex-1 min-w-0 pl-3">
        <div className="text-base text-(--t-text-primary)">{label}</div>
        <div className="text-sm text-(--t-text-dim)">{t("settings.terminal.extraKeys.alwaysFirst")}</div>
      </div>
    </div>
  );
}

/** Full-screen editor for the terminal extra-keys row, above Settings and the terminal. */
export default function ExtraKeysEditor() {
  const { t } = useTranslation();
  const name = useExtraKeyName();
  const open = useUIStore((s) => s.extraKeysEditorOpen);
  const setOpen = useUIStore((s) => s.setExtraKeysEditorOpen);
  const { layout, setLayout, atDefault, reset } = useExtraKeysLayout();
  const [sheet, setSheet] = useState<Sheet>(null);
  const { mounted, ref } = useOverlayTransition(open);
  useBackInterceptor(open, () => setOpen(false));

  const items = layout.map((e) => ({ ...e, id: e.key }));
  const dnd = useListReorder(items, (next) => setLayout(next.map(({ key, alt }) => (alt ? { key, alt } : { key }))));
  const update = (key: KeyId, change: (e: ExtraKeyEntry) => ExtraKeyEntry | null) =>
    setLayout(layout.flatMap((e) => (e.key === key ? (change(e) ?? []) : [e])));

  if (!mounted) return null;
  return (
    <div ref={ref} data-extra-keys-editor className="fixed inset-0 z-[51] flex flex-col surface-modal-solid group/appbar"
      style={{ paddingTop: "var(--vt-safe-top)", paddingBottom: "var(--vt-safe-bottom)", paddingLeft: "var(--vt-safe-left)", paddingRight: "var(--vt-safe-right)" }}>
      <header data-mobile-appbar className={`shrink-0 h-16 flex items-center gap-1 pl-1 pr-2 bg-(--t-bg-base) ${APPBAR_TONAL}`}>
        <button onClick={() => setOpen(false)} className={`${ICON_BUTTON} text-(--t-text-primary)`} aria-label={t("settings.chrome.back")}>
          <Icon icon="lucide:arrow-left" width={24} />
        </button>
        <span className="flex-1 min-w-0 truncate text-xl font-medium text-(--t-text-primary)">{t("settings.terminal.extraKeys.title")}</span>
        <button data-extra-keys-reset disabled={atDefault} onClick={reset}
          className={`h-10 px-3 rounded-full flex items-center gap-1.5 text-sm font-medium ${atDefault ? "text-(--t-text-dim) opacity-40" : "text-(--t-accent)"}`}>
          <Icon icon="lucide:rotate-ccw" width={16} />{t("settings.terminal.extraKeys.reset")}
        </button>
      </header>
      <div className="shrink-0 px-4 pb-3 bg-(--t-bg-base)">
        <div className="text-xs text-(--t-text-dim) mb-1.5">{t("settings.terminal.extraKeys.preview")}</div>
        <div data-extra-keys-preview aria-hidden className="pointer-events-none rounded-xl overflow-hidden border border-(--t-border)">
          <MobileExtraKeysRow keyboardOpen />
        </div>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto scrollbar-none bg-(--t-bg-base)" {...dnd.containerProps}>
        <FixedLine label="Ctrl" />
        <FixedLine label="Alt" />
        {layout.map((e) => (
          <div key={e.key} data-extra-keys-item={e.key} {...dnd.rowProps(e.key)} style={dnd.rowStyle(e.key)}
            className="flex items-center gap-1 px-1 min-h-14 border-y border-transparent">
            <span {...dnd.handleProps(e.key)} aria-label={t("settings.terminal.extraKeys.dragToReorder")}
              className="w-10 h-12 shrink-0 flex items-center justify-center text-(--t-text-dim) cursor-grab">
              <Icon icon="lucide:grip-vertical" width={20} />
            </span>
            <span className={`${CAP} font-medium`} style={KEY_STYLE}><PaletteKeyFace id={e.key} /></span>
            <button data-extra-keys-alt={e.key} onClick={() => setSheet({ mode: "alt", key: e.key })} className="flex-1 min-w-0 text-left pl-3 py-2">
              <div className="text-base text-(--t-text-primary) truncate">{name(e.key)}</div>
              <div className="text-sm text-(--t-text-dim) truncate">
                {t("settings.terminal.extraKeys.swipeUp", { key: e.alt ? name(e.alt) : t("settings.terminal.extraKeys.swipeUpNone") })}
              </div>
            </button>
            <button data-extra-keys-remove={e.key} disabled={layout.length === 1} onClick={() => update(e.key, () => null)}
              aria-label={t("settings.terminal.extraKeys.remove", { key: name(e.key) })}
              className={`${ICON_BUTTON} text-(--t-text-dim)${layout.length === 1 ? " opacity-40" : ""}`}>
              <Icon icon="lucide:x" width={20} />
            </button>
          </div>
        ))}
        <div className="px-4 py-3">
          <button data-extra-keys-add onClick={() => setSheet({ mode: "add" })}
            className="w-full h-12 rounded-xl flex items-center justify-center gap-2 text-base font-medium text-(--t-accent) border border-dashed"
            style={{ borderColor: "color-mix(in srgb, var(--t-accent) 45%, transparent)" }}>
            <Icon icon="lucide:plus" width={18} />{t("settings.terminal.extraKeys.addKey")}
          </button>
        </div>
        <p className="px-4 pb-5 text-sm text-(--t-text-dim)">{t("settings.terminal.extraKeys.hint")}</p>
      </div>
      {sheet && (
        <ExtraKeyPickerSheet
          mode={sheet.mode}
          self={sheet.mode === "alt" ? sheet.key : undefined}
          current={sheet.mode === "alt" ? layout.find((e) => e.key === sheet.key)?.alt : undefined}
          taken={new Set(layout.map((e) => e.key))}
          onClose={() => setSheet(null)}
          onPick={(id) => {
            if (sheet.mode === "add") { if (id) setLayout([...layout, { key: id }]); }
            else update(sheet.key, (e) => (id ? { key: e.key, alt: id } : { key: e.key }));
          }}
        />
      )}
    </div>
  );
}
