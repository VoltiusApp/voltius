import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DATABASE_ENGINE } from "@/lib/database/engines";
import { endpointKey } from "@/lib/database/diffModel";
import type { DiffSideActions } from "@/stores/databaseDiffShared";
import { FormSelect } from "@/components/shared/FormSelect";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { SMALL_BUTTON, ToolNote, ToolSection } from "../shared/ToolFrame";
import type { DiffEnd, DiffSidesView } from "./useDiffSides";
import { reasonTitle } from "@/components/shared/greyed";

const DIVIDED = "border-t border-t-(--t-border)";

function SchemaSelect({ end, busy, onSchema }: { end: DiffEnd; busy: string | undefined; onSchema: (schema: string) => void }) {
  const { t } = useTranslation();
  if (!end.schema) return null;
  const { options, value } = end.schema;
  const label = t("database.diff.schema");
  return (
    <FormSelect
      className="w-full"
      title={label}
      ariaLabel={`${label} · ${end.name}`}
      disabled={!!busy}
      tooltip={busy}
      value={value}
      options={(options.includes(value) ? options : [value, ...options]).map((name) => ({ value: name, label: name }))}
      onChange={onSchema}
    />
  );
}

export function DiffSidesSection({ view, tabId, actions, swap = true, extra = {} }: {
  view: DiffSidesView;
  tabId: string;
  actions: DiffSideActions;
  swap?: boolean;
  extra?: Partial<Record<"source" | "target", ReactNode>>;
}) {
  const { t } = useTranslation();
  const { options, other, tabEnd, source, target, busy, texts } = view;
  const none = options.length === 0;
  const picker = (
    <FormSelect
      className="w-full"
      title={t(texts.pick)}
      ariaLabel={t(texts.pick)}
      disabled={!!busy || none}
      tooltip={busy ?? (none ? t(texts.noOthers) : undefined)}
      value={other ? endpointKey(other.endpoint) : ""}
      options={[
        { value: "", label: t("database.diff.chooseOther"), disabled: true },
        ...options.map((o) => ({ value: endpointKey(o.endpoint), label: o.name, sublabel: `${o.host} · ${DATABASE_ENGINE[o.engine].label}` })),
      ]}
      onChange={(value) => {
        const picked = options.find((o) => endpointKey(o.endpoint) === value);
        if (picked) actions.setOther(tabId, picked.endpoint);
      }}
    />
  );
  const row = (role: "source" | "target", end: DiffEnd | null) => (
    <div data-diff-side={role} className={`flex flex-col gap-1.5 px-3 py-2.5 ${role === "target" ? DIVIDED : ""}`}>
      <span className="text-xs text-(--t-text-secondary)">
        <span className="font-semibold">{t(`database.diff.${role}`)}</span>
        <span className="text-(--t-text-dim)"> · {t(role === "source" ? texts.sourceHint : texts.targetHint)}</span>
      </span>
      {end?.side === "tab"
        ? <span className="truncate text-sm font-medium text-(--t-text-primary)" title={tabEnd.name}>{tabEnd.name}</span>
        : picker}
      {end && <SchemaSelect end={end} busy={busy} onSchema={(schema) => actions.setSchema(tabId, end.side, schema)} />}
      {extra[role]}
    </div>
  );
  return (
    <ToolSection title={t(texts.title)}>
      {row("source", source)}
      {swap && (
        <div className={`flex items-center px-3 py-1.5 ${DIVIDED}`}>
          <ToolbarButton
            data-diff-swap
            icon="lucide:arrow-up-down"
            iconSize={14}
            className={SMALL_BUTTON}
            label={t("database.diff.swap")}
            aria-disabled={!!busy || undefined}
            {...reasonTitle(busy)}
            onClick={() => { if (!busy) actions.swap(tabId); }}
          />
        </div>
      )}
      {row("target", target)}
      {none && <ToolNote data-diff-note="no-others">{t(texts.noOthers)}</ToolNote>}
      {source && target && (
        <ToolNote data-diff-direction>{t(texts.direction, { source: source.name, target: target.name })}</ToolNote>
      )}
    </ToolSection>
  );
}
