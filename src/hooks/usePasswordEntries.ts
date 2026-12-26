import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAllIdentities } from "@/hooks/useAllIdentities";
import { listPasswords, type PasswordEntry } from "@/services/passwordPicker";
import { searchMatcher } from "@/utils/search";

export interface PasswordRow {
  entry: PasswordEntry;
  key: string;
  icon: string;
  title: string;
  detail: string;
}

const ICONS = { sudo: "lucide:shield", login: "lucide:key-round", identity: "lucide:user" } as const;

/** The rows of the password picker, grouped, plus the line to show when there are none. */
export function usePasswordEntries(sessionId: string, query = "") {
  const { t } = useTranslation();
  const identities = useAllIdentities();
  const [entries, setEntries] = useState<PasswordEntry[] | "failed" | null>(null);

  useEffect(() => {
    let cancelled = false;
    listPasswords(sessionId, identities)
      .then((found) => { if (!cancelled) setEntries(found); })
      .catch(() => { if (!cancelled) setEntries("failed"); });
    return () => { cancelled = true; };
  }, [sessionId, identities]);

  return useMemo(() => {
    const found = Array.isArray(entries) ? entries : [];
    const matches = searchMatcher(query);
    const rows = found.map((entry): PasswordRow => {
      const { ref, name, username } = entry;
      const saved = ref.kind === "identity";
      return {
        entry,
        key: saved ? ref.id : ref.kind,
        icon: ICONS[ref.kind],
        title: saved ? name : t(`terminal.passwordPicker.${ref.kind}`),
        detail: ref.kind === "login" ? t("terminal.passwordPicker.loginDetail", { user: username, host: name }) : saved ? username : name,
      };
    }).filter((row) => matches(row.title, row.detail));
    const groups = [
      { title: t("terminal.passwordPicker.thisHost"), rows: rows.filter((r) => r.entry.ref.kind !== "identity") },
      { title: t("omni.sections.keychain"), rows: rows.filter((r) => r.entry.ref.kind === "identity") },
    ].filter((g) => g.rows.length > 0);
    const emptyText = entries === null ? "" : entries === "failed" ? t("terminal.passwordPicker.unavailable")
      : found.length > 0 ? t("omni.emptyState.noResultsFor", { query }) : t("terminal.passwordPicker.empty");
    const showVault = new Set(found.map((e) => e.vaultId ?? "personal")).size > 1;
    return { groups, rows, emptyText, showVault };
  }, [entries, query, t]);
}
