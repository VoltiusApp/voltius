import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Toggle } from "@/components/shared/Toggle";
import { useToggle } from "@/stores/toggleSettingsStore";
import { RowControl, useRowManaged } from "@/components/settings/sections/shared";
import { isMobileShell } from "@/utils/platform";
import { pmStatus, type PmState } from "@/services/passwordManagers/api";
import { PM_MANAGERS, PM_NAMES as NAMES, unlocksHere, type PmManager } from "@/services/passwordManagers/managers";
import { checkManager, loadLinkDoc, unlinkManager } from "@/services/passwordManagers/check";
import { reportChanges, usePmChangesStore } from "./usePasswordManagerChecks";
import { PasswordManagerUnlock } from "./PasswordManagerUnlock";
const k = (key: string) => `settings.integrations.passwordManagers.${key}`;

interface Row {
  state: PmState | null;
  linked: number;
  lastChecked: string | null;
}

/** Password managers in Settings › Integrations: the change notices, and "Check now" for each. */
export function PasswordManagerSettings() {
  const { t } = useTranslation();
  const [notify, setNotify] = useToggle("password-manager-changes");
  const managed = useRowManaged("appSettings.toggles.password-manager-changes");
  // Phones have none of these CLIs: the section shows, greyed out, with the reason.
  const desktop = !isMobileShell();
  const [rows, setRows] = useState<Record<PmManager, Row>>(() =>
    Object.fromEntries(PM_MANAGERS.map((m) => [m, { state: null, linked: 0, lastChecked: null }])) as Record<PmManager, Row>,
  );
  const [busy, setBusy] = useState<PmManager | null>(null);
  const [opening, setOpening] = useState<PmManager | null>(null);
  const [unlinking, setUnlinking] = useState<PmManager | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const doc = await loadLinkDoc();
    const next = {} as Record<PmManager, Row>;
    for (const m of PM_MANAGERS) {
      const links = doc.links.filter((l) => l.manager === m);
      const lastChecked = links.map((l) => l.lastChecked ?? "").sort().pop() || null;
      const state = await pmStatus(m, true).then((s) => s.state).catch(() => null);
      next[m] = { state, linked: links.length, lastChecked };
    }
    setRows(next);
  }, []);

  useEffect(() => {
    if (desktop) void refresh();
  }, [desktop, refresh]);

  const checkNow = async (m: PmManager) => {
    setBusy(m);
    setNotice(null);
    try {
      const { state, pending } = await checkManager(m, false);
      if (state !== "unlocked") setNotice(t(k(`state.${state}`)));
      else if (pending.length === 0) setNotice(t(k("noChanges"), { manager: NAMES[m] }));
      else {
        reportChanges(pending);
        usePmChangesStore.getState().show(pending);
      }
      await refresh();
    } catch (e) {
      setNotice(String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div data-pm-settings>
      <h3 className="text-xs font-bold uppercase section-label tracking-widest mb-3 text-(--t-text-dim)">{t(k("title"))}</h3>
      {!desktop && <p className="mb-2 text-xs text-(--t-text-dim)">{t(k("desktopOnly"))}</p>}
      <div className="rounded-xl border border-(--t-border) divide-y divide-(--t-border)">
        <div className="flex items-start justify-between gap-4 px-4 py-3">
          <div className="min-w-0">
            <p className="text-sm text-(--t-text-primary)">{t("settings.toggleDefs.passwordManagerChanges.label")}</p>
            <p className="text-xs text-(--t-text-dim)">{t(k("hint"))}</p>
          </div>
          <RowControl managed={managed}>
            <Toggle checked={notify} onChange={setNotify} disabled={!desktop} aria-label={t("settings.toggleDefs.passwordManagerChanges.label")} />
          </RowControl>
        </div>
        {PM_MANAGERS.map((m) => {
          const row = rows[m];
          return (
            <div key={m} className="px-4 py-3" data-pm-row={m}>
              <div className="flex items-center gap-3">
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-(--t-text-primary)">{NAMES[m]}</p>
                  <p className="text-xs text-(--t-text-dim)">
                    {[
                      row.state ? t(k(`state.${row.state}`)) : null,
                      row.linked === 0 ? t(k("noLinks")) : t(k("linked"), { count: row.linked }),
                      row.lastChecked ? t(k("lastChecked"), { when: new Date(row.lastChecked).toLocaleString() }) : t(k("never")),
                    ].filter(Boolean).join(" · ")}
                  </p>
                </div>
                {row.state === "locked" && unlocksHere(m) && opening !== m && (
                  <button
                    type="button"
                    data-pm-open
                    onClick={() => setOpening(m)}
                    className="px-2.5 py-1.5 text-xs rounded-lg bg-(--t-bg-input) text-(--t-text-primary)"
                  >
                    {t("importExport.passwordManagers.unlock")}
                  </button>
                )}
                <button
                  type="button"
                  disabled={!desktop || busy !== null}
                  onClick={() => void checkNow(m)}
                  className="px-2.5 py-1.5 text-xs rounded-lg bg-(--t-bg-input) text-(--t-text-primary) disabled:opacity-50"
                >
                  {t(k("checkNow"))}
                </button>
                <button
                  type="button"
                  disabled={!desktop || row.linked === 0 || unlinking === m}
                  onClick={() => setUnlinking(m)}
                  className="px-2.5 py-1.5 text-xs rounded-lg text-(--t-text-dim) enabled:hover:text-(--t-status-error) disabled:opacity-50"
                >
                  {t(k("unlink"))}
                </button>
              </div>
              {unlinking === m && (
                <div className="mt-3 flex items-center gap-2" role="alertdialog" aria-label={t(k("unlink"))}>
                  <p className="flex-1 text-xs text-(--t-text-secondary)">{t(k("unlinkConfirm"), { count: row.linked, manager: NAMES[m] })}</p>
                  <button
                    type="button"
                    data-pm-unlink-confirm
                    onClick={() => void unlinkManager(m).then(refresh).finally(() => setUnlinking(null))}
                    className="px-2.5 py-1.5 text-xs rounded-lg bg-(--t-status-error) text-white"
                  >
                    {t(k("unlink"))}
                  </button>
                  <button type="button" onClick={() => setUnlinking(null)} className="px-2.5 py-1.5 text-xs rounded-lg text-(--t-text-dim)">
                    {t("common.action.cancel")}
                  </button>
                </div>
              )}
              {opening === m && unlocksHere(m) && (
                <div className="mt-3">
                  <PasswordManagerUnlock manager={m} onUnlocked={() => { setOpening(null); void refresh(); }} />
                </div>
              )}
            </div>
          );
        })}
      </div>
      {notice && <p className="mt-2 text-xs text-(--t-text-dim)" role="status">{notice}</p>}
    </div>
  );
}
