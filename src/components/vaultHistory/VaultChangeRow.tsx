import type { ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { VaultChange } from "@/services/vaultHistory/diff";
import { DialogButton } from "@/components/shared/AdaptiveDialog";
import { TintBadge } from "@/components/shared/ProBadge";
import { KIND_STYLE, TYPE_ICON } from "./presentation";

export function TypeTile({ change, size = 32 }: { change: VaultChange; size?: number }) {
  const kind = KIND_STYLE[change.kind];
  return (
    <span className="relative shrink-0 rounded-lg flex items-center justify-center bg-(--t-bg-card-avatar)" style={{ width: size, height: size }}>
      <Icon icon={TYPE_ICON[change.type]} width={size / 2} className="text-(--t-text-secondary)" />
      <span className="absolute -bottom-1 -right-1 w-4 h-4 rounded-full flex items-center justify-center ring-2 ring-(--t-bg-modal)" style={{ background: kind.color }}>
        <Icon icon={kind.icon} width={10} style={{ color: "var(--t-bg-base)" }} />
      </span>
    </span>
  );
}

export function KindBadge({ kind }: { kind: VaultChange["kind"] }) {
  const { t } = useTranslation();
  return <TintBadge color={KIND_STYLE[kind].color}>{t(`shared.vaultHistory.kind.${kind}`)}</TintBadge>;
}

export function ChangeRowFrame({ change, detail, badge, note, actions, children }: {
  change: VaultChange;
  detail: string;
  badge?: ReactNode;
  note?: ReactNode;
  actions: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="rounded-lg px-3 py-2 bg-(--t-bg-card) border border-(--t-border)">
      <div className="flex items-center gap-3">
        <TypeTile change={change} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm text-(--t-text-primary) truncate">{change.name}</span>
            {badge}
          </div>
          <p className="text-[11px] text-(--t-text-dim) truncate">{detail}</p>
          {note}
        </div>
        {actions}
      </div>
      {children}
    </div>
  );
}

export function VaultChangeRow({ change, detail, expanded, busy, onToggleCompare, onRestore, children }: {
  change: VaultChange;
  detail: string;
  expanded: boolean;
  busy: boolean;
  onToggleCompare: () => void;
  onRestore: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <ChangeRowFrame
      change={change}
      detail={detail}
      badge={<KindBadge kind={change.kind} />}
      actions={(
        <>
          {change.kind === "modified" && (
            <DialogButton tone="ghost" compact onClick={onToggleCompare}>
              {t(expanded ? "shared.vaultHistory.hide" : "shared.vaultHistory.compare")}
            </DialogButton>
          )}
          {change.kind === "added" ? (
            <span className="text-[11px] text-(--t-text-dim)">{t("shared.vaultHistory.createdSince")}</span>
          ) : (
            <DialogButton tone="secondary" compact disabled={busy} onClick={onRestore}>
              <Icon icon="lucide:undo-2" width={12} className="inline mr-1 -mt-0.5" />
              {t(change.kind === "removed" ? "shared.vaultHistory.recover" : "shared.vaultHistory.revert")}
            </DialogButton>
          )}
        </>
      )}
    >
      {expanded && children}
    </ChangeRowFrame>
  );
}
