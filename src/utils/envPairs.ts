import type { Connection } from "@/types";

export const envPairs = (conn: Connection): [string, string][] => conn.env_vars?.map((e) => [e.key, e.value]) ?? [];
