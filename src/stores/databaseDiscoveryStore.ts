import { create } from "zustand";

interface DatabaseDiscoveryState {
  sourceId: string | null;
  onImported?: () => void;
}

export const useDatabaseDiscoveryStore = create<DatabaseDiscoveryState>(() => ({ sourceId: null }));

export const openDatabaseDiscovery = (sourceId: string, onImported?: () => void) =>
  useDatabaseDiscoveryStore.setState({ sourceId, onImported });
export const closeDatabaseDiscovery = () => useDatabaseDiscoveryStore.setState({ sourceId: null, onImported: undefined });
