import { isTeamConnection } from "@/services/teamConnectionIds";
import { getToggle } from "./toggleSettingsStore";

/** What is typed into a host: kept in memory on team hosts, never written to disk. */
export interface TypedOnHost {
  team?: true;
}

export const historyEnabled = () => getToggle("command-history");

export const teamMark = (connectionId: string): TypedOnHost => (isTeamConnection(connectionId) ? { team: true } : {});

export const keptOnDisk = (item: TypedOnHost) => !item.team;
