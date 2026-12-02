// ER diagram of one schema: snapshot (with progress) → layoutEr → canvas.
// Clicking a table opens it; the diagram exports as a standalone SVG.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { EmptyState } from "@/components/shared/EmptyState";
import { layoutEr, snapshotSchema, type ErNode } from "@/lib/database/schemaDiff";
import type { SchemaSnapshot } from "@/lib/database/types";
import { useDatabaseWorkbench } from "@/stores/databaseWorkbenchStore";
import { TextInput } from "../controls";
import { ToolButton, tooltipWithShortcut } from "../../results/ToolButton";
import { handleKeys, modKey } from "../keys";
import { ProgressBar } from "../ProgressBar";
import { SchemaSelect } from "../SessionPicker";
import { ToolFrame } from "../ToolFrame";
import { errorMessage, fileStamp, notify, safeFileName, saveTextFile, trackedRead } from "../toolActions";
import { paramSchema, type ToolProps } from "../toolParams";
import { useToolTask } from "../useToolTask";
import { ErCanvas, type ErCanvasHandle, type ErLayout } from "./ErCanvas";
import { findNode, ZOOM_STEP } from "./erView";

export function ErDiagram({ session, tab }: ToolProps) {
  const { t } = useTranslation();
  const [schema, setSchema] = useState(paramSchema(tab.params) ?? session.explorer.schema ?? "");
  const [zoom, setZoom] = useState(1);
  const [find, setFind] = useState("");
  const canvas = useRef<ErCanvasHandle>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const task = useToolTask<SchemaSnapshot>([session.id]);
  const { run } = task;

  const load = useCallback(
    (name: string) =>
      run(({ report, signal }) =>
        trackedRead(
          session,
          t("database.tools.er.title"),
          (ctx) =>
            snapshotSchema(ctx, name, (done, total) =>
              report({
                value: total ? done / total : null,
                label: t("database.tools.er.reading"),
                detail: t("database.tools.er.tablesProgress", { done, total }),
              }),
            ),
          signal,
        ),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session.id, run, t],
  );

  useEffect(() => {
    if (schema) void load(schema);
  }, [schema, load]);

  const { layout, layoutError } = useMemo<{ layout: ErLayout | null; layoutError: string | null }>(() => {
    if (!task.result) return { layout: null, layoutError: null };
    try {
      return { layout: layoutEr(task.result.tables), layoutError: null };
    } catch (e) {
      return { layout: null, layoutError: errorMessage(e) };
    }
  }, [task.result]);

  const open = (node: ErNode) =>
    useDatabaseWorkbench.getState().openTab(session.id, {
      kind: "table",
      title: node.table.ref.name,
      object: { ...node.table.ref, kind: "table" },
      view: "data",
    });

  const exportSvg = async () => {
    const markup = canvas.current?.exportSvg();
    if (!markup) return;
    try {
      const path = await saveTextFile(markup, `${safeFileName(`${session.database}-${schema}-er`)}-${fileStamp()}.svg`, { name: "SVG", extensions: ["svg"] });
      if (path) void notify(t("database.tools.er.exported"));
    } catch (e) {
      task.setError(errorMessage(e));
    }
  };

  const locate = () => {
    const node = layout ? findNode(layout.nodes, find) : null;
    if (node) canvas.current?.focusNode(node);
    else if (find) void notify(t("database.tools.er.notFound", { name: find }), "error");
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) =>
    handleKeys(e, [
      { spec: { key: "F5" }, run: () => schema && void load(schema) },
      { spec: { key: "f", mod: true }, run: () => findRef.current?.focus() },
      { spec: { key: "s", mod: true }, when: !!layout, run: () => void exportSvg() },
    ]);

  const empty = task.status === "done" && layout && layout.nodes.length === 0;
  return (
    <ToolFrame
      icon="lucide:network"
      title={t("database.tools.er.title")}
      subtitle={layout ? t("database.tools.er.summary", { tables: layout.nodes.length, relations: layout.edges.length }) : undefined}
      error={task.error ?? layoutError}
      onDismissError={() => task.setError(null)}
      onKeyDown={onKeyDown}
      scroll={false}
      actions={
        <>
          <ToolButton icon="lucide:zoom-out" label={t("database.tools.er.zoomOut")} shortcut="-" onClick={() => canvas.current?.zoom(1 / ZOOM_STEP)} disabled={!layout} />
          <button
            type="button"
            className="w-12 text-xs tabular-nums text-(--t-text-secondary) hover:text-(--t-text-primary)"
            title={t("database.tools.er.actualSize")}
            onClick={() => canvas.current?.actualSize()}
            disabled={!layout}
          >
            {Math.round(zoom * 100)}%
          </button>
          <ToolButton icon="lucide:zoom-in" label={t("database.tools.er.zoomIn")} shortcut="+" onClick={() => canvas.current?.zoom(ZOOM_STEP)} disabled={!layout} />
          <ToolButton icon="lucide:maximize" label={t("database.tools.er.fit")} shortcut="0" onClick={() => canvas.current?.fit()} disabled={!layout} />
          <ToolButton icon="lucide:image-down" label={t("database.tools.er.export")} shortcut={modKey("S")} onClick={() => void exportSvg()} disabled={!layout} />
          <ToolButton icon="lucide:refresh-cw" label={t("database.shared.refresh")} shortcut="F5" onClick={() => schema && void load(schema)} disabled={task.running} />
        </>
      }
      toolbar={
        <>
          <SchemaSelect session={session} value={schema} onChange={setSchema} ariaLabel={t("database.tools.common.schema")} />
          <TextInput
            ref={findRef}
            icon="lucide:search"
            className="w-56"
            value={find}
            onChange={(e) => setFind(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                locate();
              }
            }}
            placeholder={t("database.tools.er.find")}
            aria-label={t("database.tools.er.find")}
            title={tooltipWithShortcut(t("database.tools.er.find"), modKey("F"))}
          />
          <span className="text-xs text-(--t-text-dim)">{t("database.tools.er.hint")}</span>
        </>
      }
    >
      {task.running && (
        <div className="px-4 py-3 border-b border-(--t-border)">
          <ProgressBar value={task.progress.value} label={task.progress.label ?? t("database.tools.er.reading")} detail={task.progress.detail} onCancel={task.cancel} cancelling={task.cancelling} />
        </div>
      )}
      {empty ? (
        <EmptyState icon="lucide:network" title={t("database.tools.er.emptyTitle")} body={t("database.tools.er.emptyBody", { schema })} />
      ) : layout ? (
        <ErCanvas ref={canvas} layout={layout} onOpen={open} onZoomChange={setZoom} />
      ) : (
        !task.running && <EmptyState icon="lucide:network" title={t("database.tools.er.pickSchema")} />
      )}
    </ToolFrame>
  );
}
