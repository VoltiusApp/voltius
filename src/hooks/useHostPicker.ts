import { useCallback, useMemo, useState } from "react";
import { useAllConnections } from "@/hooks/useAllConnections";
import { useAllFolders } from "@/hooks/useAllFolders";
import { useVaultOptions } from "@/hooks/useVaultOptions";
import { matchesSearch, compareConnections } from "@/utils/connectionFilter";
import { isLocalProtocol, isShellHost, isRawTerminalProtocol, isSupportedConnectionType, opensOwnPane } from "@/utils/connectionType";
import { toggled } from "@/utils/toggled";
import { hostPickerRows, uniqueVaults, vaultIdOf } from "@/utils/hostPickerTree";
import { RECENT_HOSTS_CAP, recentlyUsed } from "@/utils/recentHosts";
import type { SortMode } from "@/components/shared/ToolbarViewControls";

const NONE: ReadonlySet<string> = new Set();
const ignore = () => {};

/** `collapse` hands the folder state to the caller; without it, it lives as long as the picker. */
export function useHostPicker({ query, sortMode, sshOnly, shellOnly, vaultId, excludeId, collapse }: {
  query: string;
  sortMode?: SortMode;
  sshOnly?: boolean;
  shellOnly?: boolean;
  vaultId?: string;
  excludeId?: string;
  collapse?: { folderIds: ReadonlySet<string>; toggle: (id: string) => void };
}) {
  const connections = useAllConnections();
  const folders = useAllFolders();
  const vaultOptions = useVaultOptions();
  const [vaultFilter, setVaultFilter] = useState<string | null>(null);
  const [ownCollapsed, setOwnCollapsed] = useState<ReadonlySet<string>>(NONE);
  const collapsed = collapse?.folderIds ?? ownCollapsed;

  const eligible = useMemo(
    () => connections.filter((c) =>
      (!vaultId || vaultIdOf(c) === vaultId)
      && (!sshOnly || (!isRawTerminalProtocol(c) && !isLocalProtocol(c) && !c.serial_port && !opensOwnPane(c) && isSupportedConnectionType(c)))
      && (!shellOnly || isShellHost(c))
      && c.id !== excludeId),
    [connections, vaultId, sshOnly, shellOnly, excludeId],
  );

  const vaults = useMemo(
    () => uniqueVaults(vaultOptions).filter((v) => eligible.some((c) => vaultIdOf(c) === v.id)),
    [vaultOptions, eligible],
  );
  const activeVault = vaultFilter && vaults.some((v) => v.id === vaultFilter) ? vaultFilter : null;
  const searching = query.trim() !== "";

  const inVault = useMemo(
    () => (activeVault ? eligible.filter((c) => vaultIdOf(c) === activeVault) : eligible),
    [eligible, activeVault],
  );

  const rows = useMemo(() => {
    const matched = inVault.filter((c) => matchesSearch(c, query));
    if (sortMode) matched.sort((a, b) => compareConnections(a, b, sortMode));
    return hostPickerRows(matched, folders, vaultOptions, searching ? NONE : collapsed);
  }, [inVault, query, sortMode, folders, vaultOptions, searching, collapsed]);

  const recent = useMemo(() => (searching ? [] : recentlyUsed(inVault, RECENT_HOSTS_CAP)), [inVault, searching]);

  const toggleOwn = useCallback((id: string) => setOwnCollapsed((prev) => toggled(prev, id)), []);

  return {
    rows,
    recent,
    vaults,
    vaultFilter: activeVault,
    setVaultFilter,
    // A search shows every folder open; a click would only surface once it is cleared.
    toggleFolder: searching ? ignore : (collapse?.toggle ?? toggleOwn),
    hasHosts: eligible.length > 0,
  };
}
