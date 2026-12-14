import { useCallback, useEffect, useRef, useState } from "react";
import i18n from "@/i18n";
import { listVersions, loadVersion, VaultHistoryPaymentRequired, type VaultVersion } from "@/services/vaultHistory/api";
import { diffVaultStates, type DiffOptions, type VaultChange } from "@/services/vaultHistory/diff";
import { applyRestore, restoreAll, restoreItems, RestoreNotPushedError } from "@/services/vaultHistory/restore";
import { getExcludedObjectIds, readLocalState, type BlobPayload } from "@/services/sync";
import { isTeamVaultId } from "@/services/vaultObjectStores";
import { appToast } from "@/services/appToast";
import { useVaultStore } from "@/stores/vaultStore";
import { openVaultHistory } from "@/stores/vaultHistoryDialogStore";
import { countChanges, versionWhen, type ChangeCounts } from "./presentation";

type ReadableVersion = { payload: BlobPayload; capturedAt: string };
export type LoadedVersion = ReadableVersion | { unreadable: true; capturedAt: string };

const T = "shared.vaultHistory";
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Team vaults sync on their own and are never part of the personal history. */
export function isPersonalVaultId(id: string | undefined): boolean {
  if (!id) return true;
  return !(isTeamVaultId(id) || useVaultStore.getState().vaults.some((v) => v.teamId === id));
}

function diffOptions(capturedAt: string): DiffOptions {
  return { capturedAt, excludedIds: new Set(getExcludedObjectIds()), isPersonalVault: isPersonalVaultId };
}

const readable = (v: LoadedVersion | null): v is ReadableVersion => !!v && "payload" in v;

/** Versions, the selected one, and its changes against this device's vault. UI-agnostic: desktop and mobile share it. */
export function useVaultHistory() {
  const [versions, setVersions] = useState<VaultVersion[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [version, setVersion] = useState<LoadedVersion | null>(null);
  const [current, setCurrent] = useState<BlobPayload | null>(null);
  const [changes, setChanges] = useState<VaultChange[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paymentRequired, setPaymentRequired] = useState(false);
  /** Bumped by each applied recover: the vault every version is compared with has changed. */
  const [revision, setRevision] = useState(0);
  const request = useRef(0);

  const fail = useCallback((e: unknown) => {
    if (e instanceof VaultHistoryPaymentRequired) setPaymentRequired(true);
    else setError(i18n.t(`${T}.loadFailed`, { error: message(e) }));
  }, []);

  /** Null, with nothing set, when another version was selected since `mine` was taken. */
  const recompute = useCallback(async (v: ReadableVersion, mine: number) => {
    const now = await readLocalState();
    if (mine !== request.current) return null;
    const next = diffVaultStates(v.payload, now, diffOptions(v.capturedAt));
    setCurrent(now);
    setChanges(next);
    return next;
  }, []);

  const select = useCallback(async (id: string | null) => {
    const mine = ++request.current;
    setSelectedId(id);
    setVersion(null);
    setChanges(null);
    setError(null);
    setLoading(!!id);
    if (!id) return;
    try {
      const loaded = await loadVersion(id);
      if (mine !== request.current) return;
      setVersion(loaded);
      if (readable(loaded)) await recompute(loaded, mine);
    } catch (e) {
      if (mine === request.current) fail(e);
    } finally {
      if (mine === request.current) setLoading(false);
    }
  }, [fail, recompute]);

  useEffect(() => {
    listVersions()
      .then((list) => {
        const sorted = [...list].sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt));
        setVersions(sorted);
        return select(sorted[0]?.id ?? null);
      })
      .catch((e) => {
        fail(e);
        setLoading(false);
      });
  }, [fail, select]);

  /** True once the item is restored on this device. */
  const recover = useCallback(async (change: VaultChange): Promise<boolean> => {
    if (!readable(version)) return false;
    const mine = request.current;
    setBusy(true);
    try {
      const next = restoreItems(version.payload, await readLocalState(), [change], new Date().toISOString());
      await applyRestore(next, { whole: false, label: i18n.t(`${T}.undoLabel`, { name: change.name }) });
      appToast("success", i18n.t(`${T}.recovered`, { name: change.name }));
      setRevision((r) => r + 1);
      await recompute(version, mine);
      return true;
    } catch (e) {
      appToast("error", i18n.t(`${T}.recoverFailed`, { name: change.name, error: message(e) }));
      return false;
    } finally {
      setBusy(false);
    }
  }, [version, recompute]);

  /** Counts against the vault as it is now: another device may have changed it since the list was shown. */
  const prepareRestoreAll = useCallback(async (): Promise<ChangeCounts | null> => {
    if (!readable(version)) return null;
    try {
      const changes = await recompute(version, request.current);
      return changes && countChanges(changes);
    } catch (e) {
      appToast("error", i18n.t(`${T}.restoreFailed`, { error: message(e) }));
      return null;
    }
  }, [version, recompute]);

  /** True once the restore is applied on this device. */
  const restoreEverything = useCallback(async (): Promise<boolean> => {
    if (!readable(version)) return false;
    setBusy(true);
    const label = i18n.t(`${T}.restored`, versionWhen(version.capturedAt));
    try {
      const next = restoreAll(version.payload, await readLocalState(), diffOptions(version.capturedAt), new Date().toISOString());
      await applyRestore(next, { whole: true, label });
      appToast("success", label, { action: { label: i18n.t(`${T}.openHistory`), onClick: openVaultHistory } });
      return true;
    } catch (e) {
      if (e instanceof RestoreNotPushedError) {
        appToast("warning", i18n.t(`${T}.restoredNotPushed`));
        return true;
      }
      appToast("error", i18n.t(`${T}.restoreFailed`, { error: message(e) }));
      return false;
    } finally {
      setBusy(false);
    }
  }, [version]);

  return {
    versions,
    selectedId,
    version,
    unreadable: !!version && !readable(version),
    current,
    changes,
    loading,
    busy,
    error,
    paymentRequired,
    revision,
    select,
    recover,
    prepareRestoreAll,
    restoreEverything,
  };
}

export type VaultHistoryState = ReturnType<typeof useVaultHistory>;

/**
 * How many changes separate each version from the vault now, newest first, one download at a
 * time. Recounted after a recover; a version that can't be read or fetched gets no count.
 */
export function useChangeCounts(versions: VaultVersion[] | null, revision: number): Record<string, number> {
  const [counts, setCounts] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!versions?.length) return;
    let live = true;
    void (async () => {
      try {
        const now = await readLocalState();
        for (const v of versions) {
          if (!live) return;
          const loaded = await loadVersion(v.id);
          if (!live) return;
          if (!readable(loaded)) continue;
          const count = diffVaultStates(loaded.payload, now, diffOptions(loaded.capturedAt)).length;
          setCounts((c) => ({ ...c, [v.id]: count }));
        }
      } catch {
        // The list works without its counts.
      }
    })();
    return () => {
      live = false;
    };
  }, [versions, revision]);
  return counts;
}
