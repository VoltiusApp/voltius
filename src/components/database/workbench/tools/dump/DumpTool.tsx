// SQL dump: choose objects and options, pick a file, stream dumpScript chunks
// (in dependency order) into it with progress and cancel.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FormSelect } from "@/components/shared/FormSelect";
import { dumpScript, type DumpOptions } from "@/lib/database/transfer";
import type { ObjectRef } from "@/lib/database/types";
import { saveSystemDialog } from "@/services/systemDialog";
import { track } from "../../sessionActions";
import { Badge, CheckOption, Field, InlineNotice, Section } from "../controls";
import { ToolButton } from "../../results/ToolButton";
import { handleKeys, modKey } from "../keys";
import { ProgressBar } from "../ProgressBar";
import { ToolFrame } from "../ToolFrame";
import { createChunkWriter } from "@/lib/database/files";
import { directContext, fileStamp, notify, safeFileName } from "../toolActions";
import { paramObjects, paramSchema, type ToolProps } from "../toolParams";
import { useToolTask } from "../useToolTask";
import {
  createChunkSink, DEFAULT_DUMP_OPTIONS, DUMP_BATCH_SIZES, formatBytes, optionsValid,
  orderedSelection, refKey, setSelected,
} from "./dumpModel";
import { ObjectTree } from "./ObjectTree";

interface DumpResult {
  path: string;
  bytes: number;
  objects: number;
  elapsedMs: number;
  cancelled: boolean;
}

export function DumpTool({ session, tab }: ToolProps) {
  const { t } = useTranslation();
  const [selection, setSelection] = useState<Map<string, ObjectRef>>(
    () => new Map(paramObjects(tab.params).map((ref) => [refKey(ref), ref])),
  );
  const [options, setOptions] = useState<DumpOptions>(DEFAULT_DUMP_OPTIONS);
  const task = useToolTask<DumpResult>([session.id]);
  const preselect = paramObjects(tab.params).length ? null : paramSchema(tab.params);
  const objects = orderedSelection(selection);
  // Guards the save dialog: a second Ctrl+S while it is open must not start a second dump.
  const [starting, setStarting] = useState(false);
  const ready = objects.length > 0 && optionsValid(options) && !task.running && !starting;
  const set = (patch: Partial<DumpOptions>) => setOptions((current) => ({ ...current, ...patch }));

  const start = async () => {
    if (!ready) return;
    const schemas = [...new Set(objects.map((o) => o.schema))];
    setStarting(true);
    let path: string | null;
    try {
      path = await saveSystemDialog({
        defaultPath: `${safeFileName([session.database, ...schemas.slice(0, 1)].join("-"))}-${fileStamp()}.sql`,
        filters: [{ name: "SQL", extensions: ["sql"] }],
      });
    } finally {
      setStarting(false);
    }
    if (!path) return;
    void task.run(async ({ signal, report }) => {
      const started = performance.now();
      // Streams to disk in ~1 MiB appends; the file is truncated by the first one.
      const writer = createChunkWriter(path);
      const sink = createChunkSink((content) => writer.write(content));
      let finished = 0;
      await track(session, t("database.tools.dump.title"), async () => {
        const chunks = dumpScript(directContext(session), objects, options, (p) => {
          if (p.done) finished += 1;
          report({
            value: finished / objects.length,
            label: p.done ? t("database.tools.dump.tableDone", { table: p.table }) : t("database.tools.dump.tableRows", { table: p.table }),
            detail: t("database.tools.dump.progressDetail", { done: finished, total: objects.length, rows: p.rows.toLocaleString(), size: formatBytes(sink.bytes()) }),
          });
        });
        let failure: unknown = null;
        try {
          for await (const chunk of chunks) {
            if (signal.aborted) break;
            await sink.push(chunk);
          }
        } catch (e) {
          // Cancel interrupts the running SELECT; that error is the cancel itself.
          if (!signal.aborted) failure = e;
        }
        // Also after a cancel: what was read so far reaches the file, marked incomplete in the summary.
        try {
          await sink.flush();
          await writer.finish();
        } catch (e) {
          failure ??= e;
        }
        if (failure) throw failure;
      }, undefined, { signal });
      const elapsedMs = Math.round(performance.now() - started);
      const result = { path, bytes: sink.bytes(), elapsedMs };
      if (signal.aborted) return { ...result, objects: finished, cancelled: true };
      void notify(t("database.tools.dump.done", { size: formatBytes(sink.bytes()) }));
      return { ...result, objects: objects.length, cancelled: false };
    });
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) =>
    handleKeys(e, [
      { spec: { key: "s", mod: true }, when: ready, run: () => void start() },
      { spec: { key: "Enter", mod: true }, when: ready, run: () => void start() },
      { spec: { key: "Escape" }, when: task.running, run: task.cancel },
    ]);

  const result = task.result;
  return (
    <ToolFrame
      icon="lucide:hard-drive-download"
      title={t("database.tools.dump.title")}
      subtitle={session.name}
      error={task.error}
      onDismissError={() => task.setError(null)}
      onKeyDown={onKeyDown}
      scroll={false}
      actions={<ToolButton icon="lucide:save" tone="accent" label={t("database.tools.dump.start")} text={t("database.tools.dump.start")} shortcut={modKey("S")} onClick={() => void start()} disabled={!ready} />}
    >
      <div className="flex-1 min-h-0 grid grid-cols-[minmax(16rem,22rem)_1fr] gap-3 p-3">
        <Section
          title={t("database.tools.dump.objectsCount", { n: objects.length })}
          actions={<ToolButton icon="lucide:eraser" label={t("database.tools.dump.clear")} text={t("database.tools.dump.clear")} onClick={() => setSelection(new Map())} disabled={!objects.length || task.running} />}
        >
          <div className="flex-1 min-h-0 overflow-auto">
            <ObjectTree session={session} selection={selection} preselect={preselect} onToggle={(refs, on) => setSelection((s) => setSelected(s, refs, on))} />
          </div>
        </Section>
        <div className="flex flex-col gap-3 min-h-0 overflow-auto">
          <Section title={t("database.tools.dump.options")}>
            <div className="flex flex-col gap-1 p-3">
              <CheckOption checked={options.structure} onChange={(structure) => set({ structure })} label={t("database.tools.dump.structure")} />
              <CheckOption checked={options.data} onChange={(data) => set({ data })} label={t("database.tools.dump.data")} />
              <CheckOption checked={options.dropExisting} disabled={!options.structure} onChange={(dropExisting) => set({ dropExisting })} label={t("database.tools.dump.dropExisting")} />
              <div className="w-48 mt-2">
                <Field label={t("database.tools.dump.batchSize")}>
                  <FormSelect
                    value={String(options.batchSize)}
                    options={DUMP_BATCH_SIZES.map((n) => ({ value: String(n), label: t("database.tools.dump.rowsPerInsert", { n }) }))}
                    onChange={(v) => set({ batchSize: Number(v) })}
                    ariaLabel={t("database.tools.dump.batchSize")}
                  />
                </Field>
              </div>
              {!options.structure && !options.data && <InlineNotice tone="error">{t("database.tools.dump.nothingSelected")}</InlineNotice>}
              <p className="text-xs text-(--t-text-dim) mt-2">{t("database.tools.dump.streamHint")}</p>
            </div>
          </Section>
          {task.running && (
            <Section title={t("database.tools.dump.running")}>
              <div className="p-3">
                <ProgressBar value={task.progress.value} label={task.progress.label} detail={task.progress.detail} onCancel={task.cancel} cancelling={task.cancelling} />
              </div>
            </Section>
          )}
          {result && !task.running && (
            <Section title={result.cancelled ? t("database.tools.common.cancelled") : t("database.tools.dump.finished")}>
              <div className="flex flex-col gap-2 p-3">
                <p className="text-xs font-mono break-all text-(--t-text-secondary)">{result.path}</p>
                <div className="flex flex-wrap gap-2">
                  <Badge tone={result.cancelled ? "warning" : "ok"}>{formatBytes(result.bytes)}</Badge>
                  <Badge>{t("database.tools.dump.objectsCount", { n: result.objects })}</Badge>
                  <Badge>{t("database.tools.common.elapsed", { seconds: (result.elapsedMs / 1000).toFixed(1) })}</Badge>
                </div>
                {result.cancelled && <p className="text-xs text-(--t-text-dim)">{t("database.tools.dump.cancelledHint")}</p>}
              </div>
            </Section>
          )}
        </div>
      </div>
    </ToolFrame>
  );
}
