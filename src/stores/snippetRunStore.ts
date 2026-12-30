import { create } from "zustand";
import type { Connection } from "@/types";

const OUTPUT_KEPT = 1_000_000;

export interface HostRun {
  id: string;
  connection: Connection;
  status: "running" | "done" | "failed" | "stopped";
  output: string;
  /** The start of the output was dropped. */
  cut: boolean;
  error?: string;
}

export interface SnippetRun {
  snippetId: string;
  name: string;
  hosts: HostRun[];
}

interface SnippetRunState {
  /** The last background run of each snippet, for as long as the app is open. */
  runs: Record<string, SnippetRun>;
  shownId: string | null;
  begin: (run: SnippetRun) => void;
  show: (snippetId: string | null) => void;
  patchHost: (snippetId: string, hostRunId: string, patch: (host: HostRun) => Partial<HostRun>) => void;
}

export const useSnippetRunStore = create<SnippetRunState>((set) => ({
  runs: {},
  shownId: null,
  begin: (run) => set((s) => ({ runs: { ...s.runs, [run.snippetId]: run }, shownId: run.snippetId })),
  show: (shownId) => set({ shownId }),
  patchHost: (snippetId, hostRunId, patch) => set((s) => {
    const run = s.runs[snippetId];
    if (!run) return s;
    const hosts = run.hosts.map((host) => (host.id === hostRunId ? { ...host, ...patch(host) } : host));
    return { runs: { ...s.runs, [snippetId]: { ...run, hosts } } };
  }),
}));

export const appendOutput = (text: string) => ({ output, cut }: HostRun): Partial<HostRun> => {
  const all = output + text;
  return { output: all.slice(-OUTPUT_KEPT), cut: cut || all.length > OUTPUT_KEPT };
};

export const isRunning = (run: SnippetRun | undefined): boolean => !!run?.hosts.some((h) => h.status === "running");
