import { useMemo, useRef, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { Checkbox } from "@/components/shared/Checkbox";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { FormSelect } from "@/components/shared/FormSelect";
import { Modal, ModalCard } from "@/components/shared/Modal";
import { duplicateIds, type DiscoveredDatabase } from "@/lib/database/discovery";
import type { SavedConnection } from "@/lib/database/profiles";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { useVaultStore } from "@/stores/vaultStore";
import { FieldBlock, Hint, Notice } from "../form/fields";
import { useSshHosts } from "../form/RouteField";
import { folderNames } from "../libraryModel";
import { DiscoverTable } from "./DiscoverTable";
import {
  discoverDatabases,
  DockerDiscoveryError,
  hostUser,
  saveDiscovered,
  type DiscoveryChoice,
} from "./dockerDiscovery";

type Phase =
  | { kind: "idle" }
  | { kind: "running"; step: "ssh" | "docker" }
  | { kind: "error"; text: string; detail?: string }
  | { kind: "done" };

function initialChoices(found: DiscoveredDatabase[], duplicates: Set<string>): Record<string, DiscoveryChoice> {
  return Object.fromEntries(
    found
      .filter((f) => f.engine)
      .map((f) => [
        f.containerId,
        { selected: !!f.host && !duplicates.has(f.containerId), name: f.name, environment: f.environment, folder: f.folder },
      ]),
  );
}

export function DiscoverDialog({
  vault,
  saved,
  onClose,
  onSaved,
}: {
  vault: string;
  saved: SavedConnection[];
  onClose: () => void;
  onSaved: (rows: SavedConnection[]) => void;
}) {
  const { t } = useTranslation();
  const hosts = useSshHosts();
  const vaults = useVaultStore((s) => s.vaults);
  const scopes = (JSON.parse(vault) as string[]).map((id) => ({
    value: JSON.stringify([id]),
    label: vaults.find((v) => v.id === id)?.name ?? id,
  }));
  const [pickedHost, setHostId] = useState("");
  // Hosts may still be loading when the dialog opens: default to the first one.
  const hostId = hosts.some((h) => h.id === pickedHost) ? pickedHost : (hosts[0]?.id ?? "");
  const [scope, setScope] = useState(scopes[0]?.value ?? "");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [found, setFound] = useState<DiscoveredDatabase[]>([]);
  const [scannedHost, setScannedHost] = useState("");
  const [choices, setChoices] = useState<Record<string, DiscoveryChoice>>({});
  const [storePasswords, setStorePasswords] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const run = useRef(0);

  const endpoints = useMemo(
    () => saved.map((r) => ({ route: r.sshHost, host: r.profile.host, port: r.profile.port, database: r.profile.database, user: r.profile.user })),
    [saved],
  );
  const duplicates = useMemo(() => duplicateIds(found, scannedHost, endpoints), [found, scannedHost, endpoints]);
  const chosen = found.filter((f) => f.engine && choices[f.containerId]?.selected);
  const withPassword = chosen.filter((f) => f.password).length;
  const busy = phase.kind === "running" || saving;

  function failureText(e: unknown) {
    if (!(e instanceof DockerDiscoveryError)) return { text: e instanceof Error ? e.message : String(e) };
    const host = hosts.find((h) => h.id === hostId);
    return {
      text: t("database.connections.discover.failures." + e.failure, {
        host: host ? connectionDisplayName(host) : hostId,
        user: hostUser(hostId) || "$USER",
      }),
      detail: e.detail,
    };
  }

  async function scan() {
    const current = ++run.current;
    setFound([]);
    setChoices({});
    try {
      const rows = await discoverDatabases(hostId, (step) => current === run.current && setPhase({ kind: "running", step }));
      if (current !== run.current) return;
      setFound(rows);
      setScannedHost(hostId);
      setChoices(initialChoices(rows, duplicateIds(rows, hostId, endpoints)));
      setPhase({ kind: "done" });
    } catch (e) {
      if (current === run.current) setPhase({ kind: "error", ...failureText(e) });
    }
  }

  async function save() {
    setConfirming(false);
    setSaving(true);
    try {
      const items = chosen.map((f) => ({ found: f, choice: choices[f.containerId] }));
      const outcome = await saveDiscovered(items, scannedHost, scope, storePasswords);
      if (outcome.saved.length) onSaved(outcome.saved);
      if (outcome.failed.length === 0) return onClose();
      setPhase({
        kind: "error",
        text: t("database.connections.discover.saveFailed", { count: outcome.failed.length }),
        detail: outcome.failed.map((f) => `${f.name}: ${f.error}`).join("\n"),
      });
      const savedIds = new Set(outcome.savedIds);
      setChoices((prev) =>
        Object.fromEntries(Object.entries(prev).map(([id, c]) => [id, savedIds.has(id) ? { ...c, selected: false } : c])),
      );
    } finally {
      setSaving(false);
    }
  }

  const setChoice = (id: string, patch: Partial<DiscoveryChoice>) =>
    setChoices((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  const toggleAll = (selected: boolean) =>
    setChoices((prev) =>
      Object.fromEntries(
        Object.entries(prev).map(([id, c]) => [id, { ...c, selected: selected && !!found.find((f) => f.containerId === id)?.host }]),
      ),
    );

  return (
    <Modal onClose={() => !busy && !confirming && onClose()}>
      <ModalCard solid className="p-5 flex flex-col gap-4 w-[56rem] max-w-[calc(100vw-2rem)] max-h-[calc(100vh-4rem)] overflow-y-auto">
        <header className="flex items-start gap-3">
          <span className="flex items-center justify-center w-8 h-8 rounded-lg bg-(--t-bg-elevated) border border-(--t-border-hover)">
            <Icon icon="lucide:container" width={16} className="text-(--t-accent)" />
          </span>
          <div className="flex-1 min-w-0">
            <h2 className="text-sm font-semibold text-(--t-text-bright)">{t("database.connections.discover.title")}</h2>
            <p className="text-xs text-(--t-text-dim)">{t("database.connections.discover.subtitle")}</p>
          </div>
          <button
            type="button"
            aria-label={t("database.shared.close")}
            title={t("database.shared.close") + " (Esc)"}
            disabled={busy}
            onClick={onClose}
            className="p-1.5 rounded-lg text-(--t-text-dim) hover:bg-(--t-bg-elevated) hover:text-(--t-text-primary) disabled:opacity-40"
          >
            <Icon icon="lucide:x" width={15} />
          </button>
        </header>

        {hosts.length === 0 ? (
          <Notice tone="warning">{t("database.connections.discover.noHosts")}</Notice>
        ) : (
          <div className="grid gap-3 items-end" style={{ gridTemplateColumns: scopes.length > 1 ? "1fr 12rem auto" : "1fr auto" }}>
            <FieldBlock label={t("database.connections.discover.host")}>
              <FormSelect
                value={hostId}
                ariaLabel={t("database.connections.discover.host")}
                disabled={busy}
                options={hosts.map((h) => ({ value: h.id, label: connectionDisplayName(h) }))}
                onChange={setHostId}
              />
            </FieldBlock>
            {scopes.length > 1 && (
              <FieldBlock label={t("database.connections.form.vault")}>
                <FormSelect value={scope} ariaLabel={t("database.connections.form.vault")} options={scopes} disabled={busy} onChange={setScope} />
              </FieldBlock>
            )}
            <button
              type="button"
              disabled={busy || !hostId}
              onClick={() => void scan()}
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-semibold bg-(--t-accent) text-(--t-on-accent) hover:bg-(--t-accent-hover) disabled:opacity-50"
            >
              <Icon icon={phase.kind === "running" ? "lucide:loader-circle" : "lucide:radar"} width={14} className={phase.kind === "running" ? "animate-spin" : undefined} />
              {phase.kind === "done" ? t("database.connections.discover.rescan") : t("database.connections.discover.scan")}
            </button>
          </div>
        )}

        {phase.kind === "running" && (
          <Notice tone="connecting" role="status">
            {t("database.connections.discover.steps." + phase.step, {
              host: connectionDisplayName(hosts.find((h) => h.id === hostId) ?? { host: hostId }),
            })}
          </Notice>
        )}
        {phase.kind === "error" && (
          <Notice tone="error" role="alert">
            <p>{phase.text}</p>
            {phase.detail && <pre className="mt-1 whitespace-pre-wrap font-mono text-[11px] opacity-80">{phase.detail}</pre>}
          </Notice>
        )}
        {phase.kind === "done" && found.length === 0 && (
          <Notice tone="warning" role="status">{t("database.connections.discover.none")}</Notice>
        )}

        {found.length > 0 && (
          <>
            <DiscoverTable
              found={found}
              choices={choices}
              duplicates={duplicates}
              folders={folderNames(saved)}
              onChange={setChoice}
              onToggleAll={toggleAll}
            />
            <Hint>{t("database.connections.discover.tlsNote")}</Hint>
            <div className="flex items-center gap-3 flex-wrap">
              <Checkbox checked={storePasswords} onChange={setStorePasswords} label={t("database.connections.discover.storePasswords")} />
              <span className="flex-1" />
              <button type="button" disabled={busy} onClick={onClose} className="btn btn-secondary px-3 py-1.5 rounded-lg text-xs">
                {t("database.shared.cancel")}
              </button>
              <button
                type="button"
                disabled={busy || chosen.length === 0}
                onClick={() => setConfirming(true)}
                className="btn btn-primary px-3 py-1.5 rounded-lg text-xs inline-flex items-center gap-1.5"
              >
                {saving && <Icon icon="lucide:loader-circle" width={13} className="animate-spin" />}
                {t("database.connections.discover.save", { count: chosen.length })}
              </button>
            </div>
          </>
        )}
      </ModalCard>
      {confirming && (
        <ConfirmModal
          tone="primary"
          icon="lucide:shield-check"
          title={t("database.connections.discover.confirmTitle", { count: chosen.length })}
          message={
            storePasswords && withPassword > 0
              ? t("database.connections.discover.confirmWithPasswords", { count: withPassword, vault: scopes.find((s) => s.value === scope)?.label ?? "" })
              : t("database.connections.discover.confirmWithoutPasswords")
          }
          confirmLabel={t("database.connections.discover.confirm")}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void save()}
        />
      )}
    </Modal>
  );
}
