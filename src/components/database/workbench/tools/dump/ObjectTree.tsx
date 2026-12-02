// Checkbox tree of schemas → tables and views for choosing what to dump.
import { useEffect, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { useSchemas } from "@/stores/databaseCatalogStore";
import type { ObjectRef } from "@/lib/database/types";
import type { WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { CheckOption } from "../controls";
import { useSchemaTables } from "../SessionPicker";
import { groupState, refKey } from "./dumpModel";

interface TreeProps {
  session: WorkbenchSession;
  selection: ReadonlyMap<string, ObjectRef>;
  onToggle: (refs: ObjectRef[], on: boolean) => void;
  /** Schemas to expand and select entirely when they load. */
  preselect: string | null;
}

export function ObjectTree({ session, selection, onToggle, preselect }: TreeProps) {
  const { t } = useTranslation();
  const schemas = useSchemas(session);
  if (schemas.status === "loading" && !schemas.data)
    return <p className="px-3 py-2 text-xs text-(--t-text-dim)">{t("database.shared.loading")}</p>;
  return (
    <ul role="tree" aria-label={t("database.tools.dump.objects")} aria-multiselectable className="py-1">
      {(schemas.data ?? []).map((s) => (
        <SchemaNode
          key={s.name}
          session={session}
          schema={s.name}
          selection={selection}
          onToggle={onToggle}
          initiallyOpen={s.name === preselect || (!preselect && s.isDefault)}
          selectAllOnLoad={s.name === preselect}
        />
      ))}
    </ul>
  );
}

function SchemaNode({
  session, schema, selection, onToggle, initiallyOpen, selectAllOnLoad,
}: Omit<TreeProps, "preselect"> & { schema: string; initiallyOpen: boolean; selectAllOnLoad: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(initiallyOpen);
  const [pendingAll, setPendingAll] = useState<boolean | null>(selectAllOnLoad ? true : null);
  const { objects, status } = useSchemaTables(session, open || pendingAll !== null ? schema : null, true);
  const refs: ObjectRef[] = objects.map((o) => ({ schema: o.schema, name: o.name, kind: o.kind }));
  const state = groupState(selection, refs);

  // A schema checkbox clicked before its objects loaded applies once they arrive.
  useEffect(() => {
    if (pendingAll === null || status !== "ready") return;
    onToggle(refs, pendingAll);
    setPendingAll(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingAll, status]);

  const toggleSchema = (on: boolean) => {
    if (status === "ready") onToggle(refs, on);
    else {
      setPendingAll(on);
      setOpen(true);
    }
  };

  return (
    <li role="treeitem" aria-expanded={open} aria-selected={state === true}>
      <div className="flex items-center gap-1 px-2 h-[1.867rem] hover:bg-(--t-bg-card-hover)">
        <button
          type="button"
          aria-label={open ? t("database.tools.dump.collapse") : t("database.tools.dump.expand")}
          onClick={() => setOpen((o) => !o)}
          className="w-5 h-5 inline-flex items-center justify-center text-(--t-text-dim)"
        >
          <Icon icon="lucide:chevron-right" width={13} className={`transition-transform ${open ? "rotate-90" : ""}`} />
        </button>
        <CheckOption
          checked={pendingAll ?? state}
          onChange={toggleSchema}
          label={
            <span className="inline-flex items-center gap-1.5">
              <Icon icon="lucide:folder" width={13} className="text-(--t-text-dim)" />
              <span className="font-medium">{schema}</span>
              {status === "ready" && <span className="text-xs text-(--t-text-dim)">{objects.length}</span>}
            </span>
          }
        />
      </div>
      {open && (
        <ul role="group">
          {status === "loading" && <li className="pl-12 py-1 text-xs text-(--t-text-dim)">{t("database.shared.loading")}</li>}
          {refs.map((ref) => (
            <li key={refKey(ref)} role="treeitem" aria-selected={selection.has(refKey(ref))} className="pl-9 pr-2 hover:bg-(--t-bg-card-hover)">
              <CheckOption
                checked={selection.has(refKey(ref))}
                onChange={(on) => onToggle([ref], on)}
                label={
                  <span className="inline-flex items-center gap-1.5">
                    <Icon icon={ref.kind === "table" ? "lucide:table" : "lucide:eye"} width={13} className="text-(--t-text-dim)" />
                    {ref.name}
                  </span>
                }
              />
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
