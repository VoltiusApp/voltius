import type { DbServerSession } from "@/services/database";

export const serverSession = (id: number, change: Partial<DbServerSession> = {}): DbServerSession => ({
  id, started: "2026-12-05T10:00:00Z", user: "app", database: "crm", client: "10.0.0.4", application: null,
  state: "active", stateDetail: null, runningMs: 1000, transactionMs: null, query: "SELECT 1", wait: null,
  blockedBy: [], current: false, own: null, ...change,
});
