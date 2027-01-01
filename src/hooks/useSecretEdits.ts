import { useRef, useState } from "react";
import { useSecretsRevisionStore } from "@/stores/secretsRevisionStore";

export interface SecretEdits<K extends string> {
  /** The secrets changed in this form since they were last saved. */
  pending: ReadonlyMap<K, number>;
  /** Goes up with each edit, and not when a sync fills a field. */
  changes: number;
  edited: (key: K) => boolean;
  /** What a save sends for `key`: null leaves the stored value alone. */
  toSave: (key: K, value: string) => string | null;
  mark: (...keys: K[]) => void;
  /** Forgets an edit without saving it. */
  discard: (key: K) => void;
  /** Follows the save of `keys`. Once it went through, a sync may replace those edits, and the form stops sending them. */
  trackSave: (keys: K[], result: void | Promise<void>) => Promise<void>;
}

/** Tracks which secrets of an open form still have to be saved. Without this a form would send a secret
 *  again with every later save, over whatever another device has stored since. */
export function useSecretEdits<K extends string>(): SecretEdits<K> {
  // Each edit's number tells it from a later one to the same secret, typed while it was being saved.
  const count = useRef(0);
  const [changes, setChanges] = useState(0);
  const [pending, setPending] = useState<ReadonlyMap<K, number>>(new Map());

  return {
    pending,
    changes,
    edited: (key) => pending.has(key),
    toSave: (key, value) => (pending.has(key) ? value : null),
    mark: (...keys) => {
      const change = ++count.current;
      setChanges(change);
      setPending((prev) => new Map([...prev, ...keys.map((key) => [key, change] as const)]));
    },
    discard: (key) => setPending((prev) => new Map([...prev].filter(([k]) => k !== key))),
    trackSave: async (keys, result) => {
      await result;
      const saved = new Map([...pending].filter(([key]) => keys.includes(key)));
      if (!saved.size) return;
      setPending((prev) => new Map([...prev].filter(([key, change]) => change > (saved.get(key) ?? 0))));
      // Has the form read what it saved, so that it notices any later change, even one back to the value it opened with.
      useSecretsRevisionStore.getState().bump();
    },
  };
}

/** The secrets a submit carries; null is one it leaves alone. */
export const submittedSecrets = <K extends string>(secrets: Record<K, string | null | undefined>): K[] =>
  (Object.keys(secrets) as K[]).filter((key) => typeof secrets[key] === "string");
