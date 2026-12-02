import { memo, type KeyboardEvent } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { BaseCard } from "@/components/shared/BaseCard";
import { CardActionButton, CardMenuButton } from "@/components/shared/CardActionButton";
import type { ContextMenuItem } from "@/components/shared/ContextMenu";
import { OverflowTagList } from "@/components/shared/OverflowTagList";
import { AccentBar, EngineLogo, EnvironmentBadge, ReadOnlyLock } from "./badges";
import { environmentColor } from "./engines";
import type { LibraryEntry } from "./libraryModel";

export interface CardActions {
  connect: (entry: LibraryEntry, readOnly?: boolean) => void;
  edit: (entry: LibraryEntry) => void;
  duplicate: (entry: LibraryEntry) => void;
  copyUrl: (entry: LibraryEntry) => void;
  remove: (entry: LibraryEntry) => void;
}

interface Props {
  entry: LibraryEntry;
  isList: boolean;
  connected: boolean;
  opening: boolean;
  disabled: boolean;
  editing: boolean;
  focused: boolean;
  actions: CardActions;
  onFocusChange: (key: string | null) => void;
}

function useMenuItems(entry: LibraryEntry, actions: CardActions, disabled: boolean): ContextMenuItem[] {
  const { t } = useTranslation();
  const blocked = disabled ? t("database.connections.card.busy") : undefined;
  const server = entry.row.profile.engine !== "sqlite";
  return [
    { label: t("database.connections.menu.connect"), icon: "lucide:plug", shortcut: "↩", onClick: () => actions.connect(entry), disabledReason: blocked },
    ...(!entry.meta.readOnly
      ? [{ label: t("database.connections.menu.connectReadOnly"), icon: "lucide:lock", shortcut: "⇧↩", onClick: () => actions.connect(entry, true), disabledReason: blocked }]
      : []),
    { label: t("database.connections.menu.edit"), icon: "lucide:pencil", shortcut: "E", onClick: () => actions.edit(entry), divider: true },
    { label: t("database.connections.menu.duplicate"), icon: "lucide:copy", shortcut: "D", onClick: () => actions.duplicate(entry) },
    {
      label: server ? t("database.connections.menu.copyUrl") : t("database.connections.menu.copyPath"),
      icon: "lucide:link",
      onClick: () => actions.copyUrl(entry),
    },
    { label: t("database.connections.menu.delete"), icon: "lucide:trash-2", shortcut: "Del", danger: true, divider: true, onClick: () => actions.remove(entry) },
  ];
}

function handleKey(e: KeyboardEvent<HTMLDivElement>, entry: LibraryEntry, actions: CardActions, disabled: boolean) {
  if (e.target !== e.currentTarget) return;
  const run = (action: () => void) => {
    e.preventDefault();
    action();
  };
  if (e.key === "Enter" && !disabled) run(() => actions.connect(entry, e.shiftKey));
  else if (e.key === "e" || e.key === "E") run(() => actions.edit(entry));
  else if (e.key === "d" || e.key === "D") run(() => actions.duplicate(entry));
  else if (e.key === "Delete") run(() => actions.remove(entry));
}

function CardDetails({ entry, isList }: { entry: LibraryEntry; isList: boolean }) {
  const p = entry.row.profile;
  const secondary =
    p.engine === "sqlite"
      ? entry.scopeName
      : [p.database, entry.scopeName].filter(Boolean).join(" · ");
  return (
    <div className={isList ? "min-w-0 flex-1 flex items-baseline gap-2" : "min-w-0"}>
      <p title={entry.endpoint} className="truncate text-xs text-(--t-text-secondary)">
        {entry.endpoint}
      </p>
      <p title={secondary} className="truncate text-xs text-(--t-text-dim)">
        {secondary}
      </p>
    </div>
  );
}

function ConnectButton({ entry, actions, opening, disabled }: { entry: LibraryEntry; actions: CardActions; opening: boolean; disabled: boolean }) {
  const { t } = useTranslation();
  const label = t("database.connections.card.connectTo", { name: entry.row.name });
  return (
    <button
      type="button"
      data-db-open={entry.key}
      aria-label={label}
      title={label + " (↩)"}
      disabled={disabled}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        actions.connect(entry);
      }}
      className="flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-xs font-semibold text-(--t-accent) hover:bg-[color-mix(in_srgb,var(--t-accent)_14%,transparent)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
    >
      <Icon icon={opening ? "lucide:loader-circle" : "lucide:plug"} width={14} className={opening ? "animate-spin" : undefined} />
      {t("database.connections.card.connect")}
    </button>
  );
}

export const ConnectionCard = memo(function ConnectionCard({
  entry, isList, connected, opening, disabled, editing, focused, actions, onFocusChange,
}: Props) {
  const { t } = useTranslation();
  const items = useMenuItems(entry, actions, disabled);
  const accent = environmentColor(entry.meta.environment, entry.meta.color);
  const title = (
    <div className="flex items-center gap-1.5 min-w-0">
      <p title={entry.row.name} className="truncate text-sm font-bold text-(--t-text-bright)">
        {entry.row.name}
      </p>
      <EnvironmentBadge environment={entry.meta.environment} color={entry.meta.color} compact={isList} />
      {entry.meta.readOnly && <ReadOnlyLock />}
    </div>
  );
  const editButton = (
    <CardActionButton
      icon="lucide:pencil"
      title={t("database.connections.card.edit", { name: entry.row.name }) + " (E)"}
      reveal={isList}
      onClick={() => actions.edit(entry)}
    />
  );
  return (
    <div
      role="listitem"
      tabIndex={0}
      aria-label={entry.row.name}
      data-db-card={entry.key}
      onFocus={(e) => e.target === e.currentTarget && onFocusChange(entry.key)}
      onBlur={(e) => e.target === e.currentTarget && onFocusChange(null)}
      onKeyDown={(e) => handleKey(e, entry, actions, disabled)}
      className="rounded-2xl outline-hidden"
    >
      <BaseCard
        isList={isList}
        glass={!isList}
        isEditing={editing}
        isFocused={focused}
        onDoubleClick={() => !disabled && actions.connect(entry)}
        contextMenuItems={items}
      >
        <AccentBar color={accent} />
        <EngineLogo
          engine={entry.row.profile.engine}
          size={isList ? 28 : 34}
          connected={connected}
          className={isList ? "" : "self-start"}
        />
        {isList ? (
          <>
            <div className="w-56 shrink-0 min-w-0">{title}</div>
            <CardDetails entry={entry} isList />
            {entry.meta.tags.length > 0 && <OverflowTagList tags={entry.meta.tags} className="max-w-40 shrink" />}
            <div className="flex items-center gap-1 shrink-0">
              {editButton}
              <ConnectButton entry={entry} actions={actions} opening={opening} disabled={disabled} />
              <CardMenuButton />
            </div>
          </>
        ) : (
          <div className="flex-1 min-w-0 flex flex-col gap-1.5">
            {title}
            <CardDetails entry={entry} isList={false} />
            <div className="min-h-[20px]">
              {entry.meta.tags.length > 0 && (
                <OverflowTagList tags={entry.meta.tags} className="w-full" badgeClassName="py-0 text-[11px]" />
              )}
            </div>
            <div className="flex items-center gap-1 -mb-1">
              {editButton}
              <CardMenuButton />
              <span className="ml-auto">
                <ConnectButton entry={entry} actions={actions} opening={opening} disabled={disabled} />
              </span>
            </div>
          </div>
        )}
      </BaseCard>
    </div>
  );
});
