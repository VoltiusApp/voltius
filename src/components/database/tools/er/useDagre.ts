import { useCallback, useEffect, useState } from "react";
import { loadDagre } from "@/lib/database/loadDagre";
import { toError } from "@/stores/databaseStore";

type Dagre = Awaited<ReturnType<typeof loadDagre>>;

/** The layout library, loaded on first use; `retry` loads it again after a failure. */
export function useDagre() {
  const [loaded, setLoaded] = useState<{ dagre: Dagre | null; error: Error | null }>({ dagre: null, error: null });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    loadDagre().then(
      (dagre) => { if (live) setLoaded({ dagre, error: null }); },
      (e: unknown) => { if (live) setLoaded({ dagre: null, error: toError(e) }); },
    );
    return () => { live = false; };
  }, [attempt]);
  const retry = useCallback(() => {
    setLoaded({ dagre: null, error: null });
    setAttempt((n) => n + 1);
  }, []);
  return { ...loaded, retry };
}
