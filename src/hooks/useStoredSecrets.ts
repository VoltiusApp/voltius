import { useEffect, useRef, useState } from "react";
import { getSecret } from "@/services/vault";
import { usePermissions } from "@/hooks/usePermission";
import { useSecretsRevisionStore } from "@/stores/secretsRevisionStore";

/**
 * `ok`          — the fields hold whatever was stored.
 * `unavailable` — the vault could not be read; the fields are empty for a
 *                 reason that has nothing to do with what was saved.
 * `forbidden`   — the caller's role in this vault lacks VIEW_SECRETS, so the
 *                 plaintext is deliberately not loaded (issue #190). A
 *                 connect-only member still connects: the terminal reads the
 *                 keychain directly, never this form.
 */
export type StoredSecretsState = "ok" | "unavailable" | "forbidden";

/**
 * Load an object's stored secrets into a form, keeping "not stored" apart from
 * "the vault could not answer" and from "your role may not see these". Without
 * the distinction an empty field is indistinguishable from a credential that
 * was never saved — and typing a guess into one replaces the real secret.
 *
 * `keys` maps a form field to its secret key; a null key means the field has no
 * secret to load. `apply` receives only the fields that came back with a value, and
 * runs again when a sync changes them: "" then means another device removed the secret.
 */
export function useStoredSecrets<K extends string>(
  id: string | undefined,
  vaultId: string | undefined,
  keys: Partial<Record<K, string | null>>,
  apply: (values: Partial<Record<K, string>>) => void,
): StoredSecretsState {
  const can = usePermissions();
  const mayView = can("VIEW_SECRETS", vaultId || "personal", id);
  // An object created in this form only holds secrets its author just typed.
  const [createdHere] = useState(!id);
  const [unavailable, setUnavailable] = useState(false);
  const applyRef = useRef(apply);
  applyRef.current = apply;

  const spec = JSON.stringify(keys);
  const revision = useSecretsRevisionStore((s) => s.revision);
  const loadedRef = useRef<{ spec: string; values: Record<string, string> } | null>(null);

  useEffect(() => {
    if (!id || !mayView) return;
    let cancelled = false;

    void (async () => {
      const wanted = Object.entries(JSON.parse(spec) as Record<string, string | null>)
        .filter((entry): entry is [string, string] => !!entry[1]);

      const values: Record<string, string> = {};
      const loaded = loadedRef.current?.spec === spec ? loadedRef.current.values : null;
      let failed = false;
      for (const [field, key] of wanted) {
        try {
          const value = await getSecret(key);
          if (value) values[field] = value;
          else if (loaded?.[field]) values[field] = "";
        } catch {
          failed = true;
          if (loaded?.[field]) values[field] = loaded[field];
        }
      }

      if (cancelled) return;
      setUnavailable(failed);
      loadedRef.current = { spec, values };
      if (loaded && wanted.every(([field]) => (values[field] ?? "") === (loaded[field] ?? ""))) return;
      applyRef.current(values as Partial<Record<K, string>>);
    })();

    return () => {
      cancelled = true;
    };
  }, [id, spec, mayView, revision]);

  if (!mayView) return createdHere ? "ok" : "forbidden";
  return unavailable ? "unavailable" : "ok";
}
