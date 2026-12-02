import { useId } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { CheckboxBox } from "@/components/shared/Checkbox";
import { formInputStyle } from "@/components/shared/Panel";
import type { DiscoveredDatabase } from "@/lib/database/discovery";
import type { Environment } from "@/lib/database/types";
import { EngineLogo } from "../badges";
import { ENVIRONMENT_COLORS, ENVIRONMENTS } from "../engines";
import type { DiscoveryChoice } from "./dockerDiscovery";

const cell = "px-2 py-1.5 align-middle";
const smallInput = "form-input w-full h-7 px-2 rounded-md text-xs focus:outline-hidden";

function Badge({ tone, children, title }: { tone: "warning" | "dim" | "accent"; children: string; title?: string }) {
  const color = tone === "warning" ? "var(--t-status-warning)" : tone === "accent" ? "var(--t-accent)" : "var(--t-text-dim)";
  return (
    <span
      title={title}
      className="inline-block px-1.5 py-px rounded-md text-[10px] font-semibold whitespace-nowrap"
      style={{ color, background: `color-mix(in srgb, ${color} 12%, transparent)` }}
    >
      {children}
    </span>
  );
}

function PasswordState({ found }: { found: DiscoveredDatabase }) {
  const { t } = useTranslation();
  if (found.password !== null)
    return (
      <span className="inline-flex items-center gap-1 text-xs text-(--t-status-connected)">
        <Icon icon="lucide:key-round" width={12} />
        {t("database.connections.discover.passwordFound")}
      </span>
    );
  const key = found.warnings.includes("password-file") ? "passwordFile" : "passwordMissing";
  return <Badge tone="warning" title={t("database.connections.discover." + key + "Hint")}>{t("database.connections.discover." + key)}</Badge>;
}

function EnvironmentSelect({ value, onChange, label }: { value: Environment; onChange: (env: Environment) => void; label: string }) {
  const { t } = useTranslation();
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value as Environment)}
      className={smallInput}
      style={{ ...formInputStyle, color: value ? ENVIRONMENT_COLORS[value] : "var(--t-text-secondary)" }}
    >
      {(["", ...ENVIRONMENTS] as Environment[]).map((env) => (
        <option key={env || "none"} value={env}>
          {t("database.shared.environments." + (env || "none"))}
        </option>
      ))}
    </select>
  );
}

function Row({
  found,
  choice,
  duplicate,
  folderList,
  onChange,
}: {
  found: DiscoveredDatabase;
  choice: DiscoveryChoice | undefined;
  duplicate: boolean;
  folderList: string;
  onChange: (patch: Partial<DiscoveryChoice>) => void;
}) {
  const { t } = useTranslation();
  if (!found.engine || !choice)
    return (
      <tr className="opacity-60">
        <td className={cell} />
        <td className={cell} colSpan={2}>
          <span className="text-xs text-(--t-text-secondary)">{found.containerName}</span>
          <span className="ml-2 font-mono text-[11px] text-(--t-text-dim)">{found.image}</span>
        </td>
        <td className={cell} colSpan={4}>
          <Badge tone="dim">{t("database.connections.discover.unsupported", { kind: found.unsupported ?? "" })}</Badge>
        </td>
      </tr>
    );
  const address = found.host ? `${found.host}:${found.port}` : t("database.connections.discover.noAddress");
  const via = t("database.connections.discover.via." + found.reachableVia, { network: found.networkName ?? "" });
  return (
    <tr className={choice.selected ? "" : "opacity-75"}>
      <td className={cell}>
        <button
          type="button"
          role="checkbox"
          aria-checked={choice.selected}
          aria-label={t("database.connections.discover.select", { name: found.containerName })}
          disabled={!found.host}
          onClick={() => onChange({ selected: !choice.selected })}
          className="flex items-center disabled:opacity-40"
        >
          <CheckboxBox checked={choice.selected} small />
        </button>
      </td>
      <td className={cell}>
        <div className="flex items-center gap-2 min-w-0">
          <EngineLogo engine={found.engine} size={22} />
          <input
            aria-label={t("database.connections.discover.nameOf", { name: found.containerName })}
            value={choice.name}
            maxLength={256}
            onChange={(e) => onChange({ name: e.target.value })}
            className={smallInput}
            style={formInputStyle}
          />
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-(--t-text-dim)">
          <span className="truncate" title={found.image}>{found.containerName}</span>
          {duplicate && <Badge tone="accent">{t("database.connections.discover.duplicate")}</Badge>}
          {found.coolify && <Badge tone="dim">Coolify</Badge>}
        </div>
      </td>
      <td className={cell}>
        <div className="font-mono text-xs text-(--t-text-secondary)">{address}</div>
        <div className="flex items-center gap-1.5 text-[11px] text-(--t-text-dim)">
          {via}
          {found.host && !found.trafficStaysOnHost && (
            <Badge tone="warning" title={t("database.connections.discover.tlsRequiredHint")}>
              {t("database.connections.discover.tlsRequired")}
            </Badge>
          )}
        </div>
      </td>
      <td className={cell}>
        <div className="text-xs text-(--t-text-secondary) truncate">{found.user}</div>
        <div className="text-[11px] text-(--t-text-dim) truncate">{found.database}</div>
      </td>
      <td className={cell}>
        <PasswordState found={found} />
      </td>
      <td className={cell}>
        <EnvironmentSelect
          value={choice.environment}
          label={t("database.connections.discover.environmentOf", { name: found.containerName })}
          onChange={(environment) => onChange({ environment })}
        />
      </td>
      <td className={cell}>
        <input
          aria-label={t("database.connections.discover.folderOf", { name: found.containerName })}
          value={choice.folder}
          list={folderList}
          maxLength={256}
          onChange={(e) => onChange({ folder: e.target.value })}
          className={smallInput}
          style={formInputStyle}
        />
      </td>
    </tr>
  );
}

export function DiscoverTable({
  found,
  choices,
  duplicates,
  folders,
  onChange,
  onToggleAll,
}: {
  found: DiscoveredDatabase[];
  choices: Record<string, DiscoveryChoice>;
  duplicates: Set<string>;
  folders: string[];
  onChange: (containerId: string, patch: Partial<DiscoveryChoice>) => void;
  onToggleAll: (selected: boolean) => void;
}) {
  const { t } = useTranslation();
  const folderList = useId();
  const selectable = found.filter((f) => f.engine && f.host);
  const selected = selectable.filter((f) => choices[f.containerId]?.selected).length;
  const all = selectable.length > 0 && selected === selectable.length;
  const head = "px-2 py-1.5 text-left text-[10px] font-bold uppercase tracking-wider text-(--t-text-dim)";
  return (
    <div className="overflow-auto max-h-[50vh] rounded-lg border border-(--t-border)">
      <table className="w-full border-collapse text-[13px]">
        <thead className="sticky top-0 bg-(--t-bg-toolbar) z-1">
          <tr>
            <th className={`${head} w-8`}>
              <button
                type="button"
                role="checkbox"
                aria-checked={all ? true : selected > 0 ? "mixed" : false}
                aria-label={t("database.connections.discover.selectAll")}
                disabled={selectable.length === 0}
                onClick={() => onToggleAll(!all)}
                className="flex items-center"
              >
                <CheckboxBox checked={all ? true : selected > 0 ? "mixed" : false} small />
              </button>
            </th>
            <th className={head}>{t("database.connections.discover.columns.name")}</th>
            <th className={head}>{t("database.connections.discover.columns.address")}</th>
            <th className={head}>{t("database.connections.discover.columns.login")}</th>
            <th className={head}>{t("database.connections.discover.columns.password")}</th>
            <th className={`${head} w-32`}>{t("database.connections.discover.columns.environment")}</th>
            <th className={`${head} w-36`}>{t("database.connections.discover.columns.folder")}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-(--t-border)">
          {found.map((item) => (
            <Row
              key={item.containerId}
              found={item}
              choice={choices[item.containerId]}
              duplicate={duplicates.has(item.containerId)}
              folderList={folderList}
              onChange={(patch) => onChange(item.containerId, patch)}
            />
          ))}
        </tbody>
      </table>
      <datalist id={folderList}>
        {folders.map((folder) => (
          <option key={folder} value={folder} />
        ))}
      </datalist>
    </div>
  );
}
