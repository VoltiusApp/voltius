import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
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
  const request = useRef(0);
  const selected = useRef<string | null>(null);
  /** Versions never change: each is downloaded and decrypted once per session (in-flight loads shared). */
  const loaded = useRef(new Map<string, Promise<LoadedVersion>>());
  /** The vault as last read, which every count compares against. */
  const now = useRef<BlobPayload | null>(null);
  const counts = useVersionCounts(loaded, now);

  const fetchVersion = useCallback((id: string) => fetchCached(loaded.current, id), []);

  const fail = useCallback((e: unknown) => {
    if (e instanceof VaultHistoryPaymentRequired) setPaymentRequired(true);
    else setError(i18n.t(`${T}.loadFailed`, { error: message(e) }));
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
    setSelectedId(id);
    setVersion(null);
    setChanges(null);
    setError(null);
    setLoading(!!id);
    if (!id) return;
    try {
      const v = await fetchVersion(id);
      if (mine !== request.current) return;
      setVersion(v);
      if (readable(v)) await recompute(v, mine);
    } catch (e) {
      if (mine === request.current) fail(e);
    } finally {
      if (mine === request.current) setLoading(false);
    }
  }, [fail, recompute, fetchVersion]);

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
      // Every count compared against the vault before this recover.
      counts.invalidate();
      await recompute(version, mine);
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

function fetchCached(cache: Map<string, Promise<LoadedVersion>>, id: string): Promise<LoadedVersion> {
  let p = cache.get(id);
  if (!p) {
    p = loadVersion(id);
    cache.set(id, p);
    // A failed download is retried next time, not remembered.
    p.catch(() => cache.delete(id));
  }
  return p;
}

/**
 * "N changes since" per version, counted on request (rows on screen), one at a time, from the
 * session's version cache. `seed` records a diff already made; `invalidate` drops every count.
 */
function useVersionCounts(
  loaded: RefObject<Map<string, Promise<LoadedVersion>>>,
  now: RefObject<BlobPayload | null>,
) {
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
          const v = await fetchCached(loaded.current, id);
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
