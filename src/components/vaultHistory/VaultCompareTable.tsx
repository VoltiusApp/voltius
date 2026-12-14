import { useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { VaultChange } from "@/services/vaultHistory/diff";
import { tint } from "@/components/shared/selectableChip";
import { compareRows } from "./presentation";

export const SECRET_MASK = "••••••••••";

/** Field / value then / value now; differing values highlighted, secrets masked until the eye is pressed. */
export function VaultCompareTable({ change, thenLabel, thenSecrets, nowSecrets }: {
  change: VaultChange;
  thenLabel: string;
  thenSecrets: Record<string, string>;
  nowSecrets: Record<string, string>;
}) {
  const { t } = useTranslation();
  const [reveal, setReveal] = useState(false);
  const rows = compareRows(t, change, thenSecrets, nowSecrets);
  const cell = (secret: boolean, v: string) => (secret && !reveal ? SECRET_MASK : v);

  return (
    <div className="mt-2 rounded-lg border border-(--t-border) overflow-hidden">
      <div className="grid grid-cols-[110px_1fr_1fr] gap-x-4 text-[11px] text-(--t-text-dim) bg-(--t-bg-elevated) px-3 py-1.5">
        <span />
        <span>{thenLabel}</span>
        <span>{t("shared.vaultHistory.today")}</span>
      </div>
      {rows.map((r) => (
        <div key={r.key} className="grid grid-cols-[110px_1fr_1fr] gap-x-4 items-center text-xs px-3 py-1.5 border-t border-(--t-border)">
          <span className="text-(--t-text-dim) truncate">{r.label}</span>
          <span className="min-w-0 flex items-center">
            <span
              className={`font-mono break-all whitespace-pre-wrap ${r.differs ? "text-(--t-text-bright)" : "text-(--t-text-muted)"}`}
              style={r.differs ? { background: tint("var(--t-status-warning)", 12), borderRadius: 4, padding: "0 4px" } : undefined}
            >
              {cell(r.secret, r.then)}
            </span>
            {r.secret && (
              <button
                onClick={() => setReveal(!reveal)}
                aria-label={t(reveal ? "shared.vaultHistory.hideSecrets" : "shared.vaultHistory.showSecrets")}
                className="ml-2 shrink-0 text-(--t-text-dim) hover:text-(--t-text-primary)"
              >
                <Icon icon={reveal ? "lucide:eye-off" : "lucide:eye"} width={12} />
              </button>
            )}
          </span>
          <span className={`font-mono break-all whitespace-pre-wrap ${r.differs ? "text-(--t-text-secondary)" : "text-(--t-text-muted)"}`}>
            {cell(r.secret, r.now)}
          </span>
        </div>
      ))}
    </div>
  );
}
