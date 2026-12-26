import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import i18n from "@/i18n";
import {
  listVersions,
  loadVersion,
  VaultHistoryPaymentRequired,
  VaultVersionExpired,
  type VaultVersion,
} from "@/services/vaultHistory/api";
import { diffVaultStates, type DiffOptions, type VaultChange } from "@/services/vaultHistory/diff";
import { applyRestore, restoreItems, restoreWholeVault, RestoreNotPushedError, SyncPausedError } from "@/services/vaultHistory/restore";
import { getExcludedObjectIds, isSyncPaused, readLocalState, type BlobPayload } from "@/services/sync";
import { personalVaults } from "@/services/vaultLookup";
import { appToast } from "@/services/appToast";
import { useHistoryStore } from "@/stores/historyStore";
import { useVaultStore } from "@/stores/vaultStore";
import { openVaultHistory } from "@/stores/vaultHistoryDialogStore";
import { countChanges, versionWhen, type ChangeCounts } from "./presentation";
import { versionCache, type LoadedVersion, type VersionCache } from "./versionCache";

type ReadableVersion = Extract<LoadedVersion, { payload: BlobPayload }>;

const T = "shared.vaultHistory";
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The default vault, the account's other personal vaults, and personal vaults deleted since (their rows
 * show as "Unknown vault"). Anything else is a team vault, which syncs on its own outside this history.
 */
export function isPersonalVaultId(id: string | undefined): boolean {
  if (!id) return true;
  const { vaults, deletedVaults } = useVaultStore.getState();
  return personalVaults(vaults).some((v) => v.id === id) || id in deletedVaults;
}

const sortedNewestFirst = (list: VaultVersion[]) => [...list].sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt));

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
  const request = useRef(0);
  const selected = useRef<string | null>(null);
  /** Versions never change: the selected one and a few others stay decrypted for the session. */
  const [loaded] = useState(() => versionCache(loadVersion));
  /** The vault as last read, which every count compares against. */
  const now = useRef<BlobPayload | null>(null);
  const counts = useVersionCounts(loaded, now);

  const fail = useCallback((e: unknown) => {
    if (e instanceof VaultHistoryPaymentRequired) setPaymentRequired(true);
    else if (e instanceof VaultVersionExpired) {
      setError(i18n.t(`${T}.expired`));
      listVersions().then((list) => setVersions(sortedNewestFirst(list))).catch(() => {});
    } else setError(i18n.t(`${T}.loadFailed`, { error: message(e) }));
  }, []);

  /** Null, with nothing set, when another version was selected since `mine` was taken. */
  const recompute = useCallback(async (v: ReadableVersion, mine: number) => {
    const state = await readLocalState();
    if (mine !== request.current) return null;
    const next = diffVaultStates(v.payload, state, diffOptions(v.capturedAt));
    now.current = state;
    counts.seed(selected.current!, next.length);
    setCurrent(state);
    setChanges(next);
    return next;
  }, [counts]);

  const select = useCallback(async (id: string | null) => {
    const mine = ++request.current;
    selected.current = id;
    loaded.select(id);
    setSelectedId(id);
    setVersion(null);
    setChanges(null);
    setError(null);
    setLoading(!!id);
    if (!id) return;
    try {
      const v = await loaded.get(id);
      if (mine !== request.current) return;
      setVersion(v);
      if (readable(v)) await recompute(v, mine);
    } catch (e) {
      if (mine === request.current) fail(e);
    } finally {
      if (mine === request.current) setLoading(false);
    }
  }, [fail, recompute, loaded]);

  useEffect(() => {
    listVersions()
      .then((list) => {
        const sorted = sortedNewestFirst(list);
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
      await applyRestore(next, i18n.t(`${T}.undoLabel`, { name: change.name }));
      // Every count compared against the vault before this change.
      const refresh = async () => {
        counts.invalidate();
        await recompute(version, mine);
      };
      const undo = async () => {
        await useHistoryStore.getState().undo();
        await refresh().catch(() => {});
      };
      appToast("success", i18n.t(`${T}.recovered`, { name: change.name }), { action: { label: i18n.t(`${T}.undo`), onClick: undo } });
      await refresh();
      return true;
    } catch (e) {
      appToast("error", i18n.t(`${T}.recoverFailed`, { name: change.name, error: message(e) }));
      return false;
    } finally {
      setBusy(false);
    }
  }, [version, recompute, counts]);

  /** Counts against the vault as it is now: another device may have changed it since the list was shown. */
  const prepareRestoreAll = useCallback(async (): Promise<ChangeCounts | null> => {
    if (!readable(version)) return null;
    if (isSyncPaused()) {
      appToast("error", i18n.t(`${T}.syncPaused`));
      return null;
    }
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
      await restoreWholeVault(version.payload, diffOptions(version.capturedAt));
      appToast("success", label, { action: { label: i18n.t(`${T}.openHistory`), onClick: openVaultHistory } });
      return true;
    } catch (e) {
      if (e instanceof RestoreNotPushedError) {
        appToast("warning", i18n.t(`${T}.restoredNotPushed`));
        return true;
      }
      if (e instanceof SyncPausedError) appToast("error", e.message);
      else appToast("error", i18n.t(`${T}.restoreFailed`, { error: message(e) }));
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
    /** Changes since a version: a number, null when it can't be counted, undefined until counted. */
    countOf: counts.countOf,
    requestCount: counts.request,
    cancelCount: counts.cancel,
    select,
    recover,
    prepareRestoreAll,
    restoreEverything,
  };
}

export type VaultHistoryState = ReturnType<typeof useVaultHistory>;

/**
 * "N changes since" per version, counted on request (rows on screen), one at a time, from the
 * session's version cache. `seed` records a diff already made; `invalidate` drops every count.
 */
function useVersionCounts(loaded: VersionCache, now: RefObject<BlobPayload | null>) {
  const [, rerender] = useState(0);
  const cache = useRef(new Map<string, number | null>());
  const queue = useRef<string[]>([]);
  const pumping = useRef(false);
  const generation = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const set = (id: string, count: number | null) => {
    cache.current.set(id, count);
    rerender((n) => n + 1);
  };

  const pump = async () => {
    if (pumping.current) return;
    pumping.current = true;
    try {
      while (alive.current && queue.current.length) {
        const id = queue.current[0];
        const gen = generation.current;
        let count: number | null = null;
        try {
          const v = await loaded.get(id);
          if (readable(v)) {
            now.current ??= await readLocalState();
            count = diffVaultStates(v.payload, now.current, diffOptions(v.capturedAt)).length;
          }
        } catch {
          // This version shows no count; the others carry on.
        }
        if (gen !== generation.current) continue; // counted against a vault that has changed since: again
        queue.current = queue.current.filter((q) => q !== id);
        if (!cache.current.has(id)) set(id, count);
      }
    } finally {
      pumping.current = false;
    }
  };

  const api = useRef({
    countOf: (id: string) => cache.current.get(id),
    request: (id: string) => {
      if (cache.current.has(id) || queue.current.includes(id)) return;
      queue.current.push(id);
      void pump();
    },
    cancel: (id: string) => {
      queue.current = queue.current.filter((q) => q !== id);
    },
    seed: (id: string, count: number) => set(id, count),
    invalidate: () => {
      generation.current++;
      now.current = null;
      cache.current.clear();
      rerender((n) => n + 1);
    },
  });
  return api.current;
}
