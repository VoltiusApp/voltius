import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import type { DbValue } from "@/services/database";
import { cellText, type ColumnKind } from "@/lib/database/values";
import { matchRanges } from "@/lib/database/results";

const MATCH_STYLE = {
  backgroundColor: "color-mix(in srgb, var(--t-terminal-yellow) 20%, transparent)",
  outline: "1px solid var(--t-terminal-yellow)",
  borderRadius: 1,
  color: "inherit",
};

export function Highlight({ text, query }: { text: string; query: string }) {
  const ranges = matchRanges(text, query);
  if (ranges.length === 0) return <>{text}</>;
  let at = 0;
  return (
    <>
      {ranges.map(([from, to]) => {
        const before = text.slice(at, from);
        at = to;
        return (
          <Fragment key={from}>
            {before}
            <mark style={MATCH_STYLE}>{text.slice(from, to)}</mark>
          </Fragment>
        );
      })}
      {text.slice(at)}
    </>
  );
}

export const KIND_CLASS: Record<ColumnKind, string> = {
  number: "text-sm tabular-nums text-(--t-text-primary)",
  mono: "text-xs font-mono text-left",
  text: "text-sm text-(--t-text-primary)",
};

export function ResultCell({ value, kind, query, selected = false, alignNumbers = true, className = "" }: {
  value: DbValue; kind: ColumnKind; query: string; selected?: boolean; alignNumbers?: boolean; className?: string;
}) {
  const { t } = useTranslation();
  if (value.t === "null") {
    return <span className={`text-xs truncate italic min-w-0 text-(--t-text-muted) opacity-70 ${className}`}>{t("database.workspace.results.null")}</span>;
  }
  const text = cellText(value);
  return (
    <span
      className={`truncate min-w-0 ${KIND_CLASS[kind]} ${alignNumbers && kind === "number" ? "text-right" : ""} ${className}`}
      style={kind === "mono" ? { color: selected ? "var(--t-text-secondary)" : "var(--t-text-dim)" } : undefined}
      title={value.t === "bytes" ? t("database.workspace.results.bytes", { count: value.v.len }) : text.length > 40 ? text : undefined}
    >
      <Highlight text={text} query={query} />
    </span>
  );
}
