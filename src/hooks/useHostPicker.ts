import { useCallback, useMemo, useState } from "react";
import { useAllConnections } from "@/hooks/useAllConnections";
import { useAllFolders } from "@/hooks/useAllFolders";
import { useVaultOptions } from "@/hooks/useVaultOptions";
import { matchesSearch, compareConnections } from "@/utils/connectionFilter";
import { isLocalProtocol, isRawTerminalProtocol, isSupportedConnectionType, opensOwnPane } from "@/utils/connectionType";
import { toggled } from "@/utils/toggled";
import { hostPickerRows, uniqueVaults, vaultIdOf } from "@/utils/hostPickerTree";
import { RECENT_HOSTS_CAP, recentlyUsed } from "@/utils/recentHosts";
import type { SortMode } from "@/components/shared/ToolbarViewControls";

const NONE: ReadonlySet<string> = new Set();

export function useHostPicker({ query, sortMode, sshOnly, vaultId, excludeId }: {
  query: string;
  sortMode?: SortMode;
  sshOnly?: boolean;
  vaultId?: string;
  excludeId?: string;
}) {
  const connections = useAllConnections();
  const folders = useAllFolders();
  const vaultOptions = useVaultOptions();
  const [vaultFilter, setVaultFilter] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(NONE);

  const eligible = useMemo(
    () => connections.filter((c) =>
      (!vaultId || vaultIdOf(c) === vaultId)
      && (!sshOnly || (!isRawTerminalProtocol(c) && !isLocalProtocol(c) && !c.serial_port && !opensOwnPane(c) && isSupportedConnectionType(c)))
      && c.id !== excludeId),
    [connections, vaultId, sshOnly, excludeId],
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

  const toggleFolder = useCallback((id: string) => setCollapsed((prev) => toggled(prev, id)), []);

  return {
    rows,
    recent,
    vaults,
    vaultFilter: activeVault,
    setVaultFilter,
    toggleFolder,
    hasHosts: eligible.length > 0,
  };
}
