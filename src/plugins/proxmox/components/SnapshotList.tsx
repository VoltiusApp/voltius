import { useState } from "react";
import { Icon } from "@iconify/react";
import { reasonTitle } from "@/components/shared/greyed";
import { getProxmoxApi, useProxmoxT } from "../runtime";
import { SnapshotConfirm, type SnapshotAction } from "./SnapshotConfirm";
import type { LxcSnapshot } from "../types";

interface Props {
  vmid: number;
  vmName: string;
  snapshots: LxcSnapshot[];
  snapshotInput: string;
  snapshotInputDesc: string;
  onSnapshotInputChange: (v: string) => void;
  onSnapshotDescChange: (v: string) => void;
  onCreate: (vmid: number, name: string, desc: string) => Promise<void>;
  onRollback: (vmid: number, name: string) => Promise<void>;
  onDelete: (vmid: number, name: string) => Promise<void>;
  onBack: () => void;
}

export function SnapshotList({
  vmid,
  vmName,
  snapshots,
  snapshotInput,
  snapshotInputDesc,
  onSnapshotInputChange,
  onSnapshotDescChange,
  onCreate,
  onRollback,
  onDelete,
  onBack,
}: Props) {
  const t = useProxmoxT();
  const [creating, setCreating] = useState(false);
  const [busySnap, setBusySnap] = useState<string | null>(null);
  const [asking, setAsking] = useState<SnapshotAction | null>(null);

  const create = async () => {
    const name = snapshotInput.trim();
    if (!name) return;
    setCreating(true);
    try {
      await onCreate(vmid, name, snapshotInputDesc.trim());
    } catch (e) {
      getProxmoxApi()?.notifications.toast(t("snapshotFailed", { error: String(e) }), { severity: "error" });
    } finally {
      setCreating(false);
    }
  };

  const run = async ({ mode, snap }: SnapshotAction) => {
    setAsking(null);
    setBusySnap(snap);
    try {
      await (mode === "rollback" ? onRollback : onDelete)(vmid, snap);
    } catch (e) {
      const failed = mode === "rollback" ? "rollbackFailed" : "deleteFailed";
      getProxmoxApi()?.notifications.toast(t(failed, { error: String(e) }), { severity: "error" });
    } finally {
      setBusySnap(null);
    }
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-(--t-border) shrink-0">
        <button
          onClick={onBack}
          className="p-1 text-(--t-text-muted) hover:text-(--t-text-primary) rounded-sm hover:bg-(--t-bg-card-hover)"
        >
          <Icon icon="lucide:arrow-left" width={12} />
        </button>
        <span className="text-2xs font-medium text-(--t-text-primary) truncate">
          {t("sheetTitleWithId", { name: vmName, vmid })}
        </span>
      </div>

      {/* Create form */}
      <div className="flex flex-col gap-1 px-3 py-2 border-b border-(--t-border) shrink-0">
        <div className="flex gap-1">
          <input
            type="text"
            value={snapshotInput}
            onChange={(e) => onSnapshotInputChange(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && create()}
            placeholder={t("newSnapshotPlaceholder")}
            className="flex-1 min-w-0 bg-(--t-bg-input) border border-(--t-border) rounded-sm px-2 py-0.5 text-3xs text-(--t-text-primary) placeholder:text-(--t-text-muted) outline-hidden focus:border-(--t-accent)"
          />
          <button
            onClick={create}
            disabled={creating || !snapshotInput.trim()}
            {...reasonTitle(!snapshotInput.trim() && t("snapshotNameRequired"), t("createSnapshot"))}
            className="px-2 py-0.5 rounded-sm border border-(--t-border) text-3xs text-(--t-text-muted) hover:bg-(--t-bg-card-hover) hover:text-(--t-text-primary) disabled:opacity-40"
          >
            {creating ? <Icon icon="lucide:loader-circle" width={11} className="animate-spin" /> : "+"}
          </button>
        </div>
        <input
          type="text"
          value={snapshotInputDesc}
          onChange={(e) => onSnapshotDescChange(e.target.value)}
          placeholder={t("descriptionPlaceholder")}
          className="bg-(--t-bg-input) border border-(--t-border) rounded-sm px-2 py-0.5 text-3xs text-(--t-text-primary) placeholder:text-(--t-text-muted) outline-hidden focus:border-(--t-accent)"
        />
      </div>

      {/* Snapshot list */}
      <div className="flex-1 overflow-y-auto">
        {snapshots.length === 0 ? (
          <div className="flex items-center justify-center h-16 opacity-40">
            <p className="text-2xs text-(--t-text-muted)">{t("noSnapshots")}</p>
          </div>
        ) : (
          snapshots.map((snap) => (
            <div
              key={snap.name}
              className="flex items-center gap-2 px-3 py-1.5 border-b border-(--t-border) last:border-0"
            >
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5">
                  <span
                    className={`text-2xs truncate ${snap.is_current ? "font-semibold text-(--t-text-primary)" : "text-(--t-text-primary)"}`}
                  >
                    {snap.name}
                  </span>
                  {snap.is_current && (
                    <span className="text-3xs px-1 rounded-sm bg-(--t-accent) text-(--t-on-accent) shrink-0">{t("hereBadge")}</span>
                  )}
                </div>
                {snap.timestamp && (
                  <p className="text-3xs text-(--t-text-muted) truncate">{snap.timestamp}</p>
                )}
                {snap.description && (
                  <p className="text-3xs text-(--t-text-muted) truncate">{snap.description}</p>
                )}
              </div>
              {!snap.is_current && (
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    onClick={() => setAsking({ mode: "rollback", snap: snap.name })}
                    disabled={busySnap !== null}
                    title={t("rollbackToSnapshot")}
                    className="p-1 rounded-sm hover:bg-(--t-bg-card-hover) text-(--t-text-muted) hover:text-(--t-text-primary) disabled:opacity-40"
                  >
                    <Icon icon="lucide:history" width={11} />
                  </button>
                  <button
                    onClick={() => setAsking({ mode: "delete", snap: snap.name })}
                    disabled={busySnap !== null}
                    title={t("deleteSnapshot")}
                    className="p-1 rounded-sm hover:bg-(--t-bg-card-hover) text-(--t-status-error) opacity-60 hover:opacity-100 disabled:opacity-40"
                  >
                    <Icon icon="lucide:trash-2" width={11} />
                  </button>
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {asking && (
        <SnapshotConfirm t={t} vmName={vmName} action={asking} onConfirm={() => void run(asking)} onCancel={() => setAsking(null)} />
      )}
    </div>
  );
}
