import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { Modal } from "@/components/shared/Modal";
import { useConnectionStore } from "@/stores/connectionStore";
import { useIdentityStore } from "@/stores/identityStore";
import { useKeyStore } from "@/stores/keyStore";
import { applyDecision, type PendingChange } from "@/services/passwordManagers/check";
import type { PmLink } from "@/services/passwordManagers/links";
import { usePmChangesStore } from "./usePasswordManagerChecks";

const MANAGER_NAMES = { onepassword: "1Password", bitwarden: "Bitwarden" } as const;

function useObjectName(): (link: PmLink) => string {
  const connections = useConnectionStore((s) => s.connections);
  const identities = useIdentityStore((s) => s.identities);
  const keys = useKeyStore((s) => s.keys);
  return (link) => {
    const o = link.objects[0];
    if (!o) return link.itemId;
    const named =
      o.kind === "connection" ? connections.find((c) => c.id === o.id)
      : o.kind === "identity" ? identities.find((i) => i.id === o.id)
      : keys.find((k) => k.id === o.id);
    return named?.name || (named && "username" in named ? named.username : undefined) || link.itemId;
  };
}

const keyOf = (p: PendingChange, field: string) => `${p.link.manager}:${p.link.itemId}:${field}`;

/** Changes found in a password manager: each field is taken over only if ticked. */
export function PasswordManagerChanges({ pending, onDone, onLater }: { pending: PendingChange[]; onDone: () => void; onLater: () => void }) {
  const { t } = useTranslation();
  const nameOf = useObjectName();
  // A field edited in Voltius too, and a removed entry, start unticked: nothing is lost by default.
  const initial = useMemo(() => {
    const picks: Record<string, boolean> = {};
    for (const p of pending) for (const c of p.changes) picks[keyOf(p, c.field)] = c.there === "changed" && !c.hereChanged;
    return picks;
  }, [pending]);
  const [picks, setPicks] = useState(initial);
  const [busy, setBusy] = useState(false);
  // Entries whose decision failed stay listed; the others are done.
  const [left, setLeft] = useState(pending);
  const [failed, setFailed] = useState(0);

  const apply = async () => {
    setBusy(true);
    try {
      const failures: PendingChange[] = [];
      for (const p of left) {
        try {
          await applyDecision(p, Object.fromEntries(p.changes.map((c) => [c.field, !!picks[keyOf(p, c.field)]])));
        } catch {
          failures.push(p);
        }
      }
      if (failures.length === 0) return onDone();
      setLeft(failures);
      setFailed(failures.length);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4 w-[28rem] max-w-full p-5 rounded-xl bg-(--t-bg-elevated) border border-(--t-border)">
      <h2 className="text-sm font-semibold text-(--t-text-primary)">{t("settings.integrations.passwordManagers.changes.title")}</h2>
      <ul className="flex flex-col gap-3 max-h-[60vh] overflow-y-auto">
        {left.map((p) => (
          <li key={`${p.link.manager}:${p.link.itemId}`} className="flex flex-col gap-1.5">
            <p className="text-sm font-medium text-(--t-text-primary)">
              {nameOf(p.link)} <span className="text-xs text-(--t-text-dim)">· {MANAGER_NAMES[p.link.manager]}</span>
            </p>
            {p.changes.map((c) => {
              const k = keyOf(p, c.field);
              const label =
                c.there === "removed"
                  ? t("settings.integrations.passwordManagers.changes.removed", { manager: MANAGER_NAMES[p.link.manager] })
                  : t(`settings.integrations.passwordManagers.changes.fields.${c.field}`);
              return (
                <label key={k} className="flex items-center gap-2 text-xs text-(--t-text-secondary)">
                  <input
                    type="checkbox"
                    aria-label={label}
                    checked={!!picks[k]}
                    onChange={(e) => setPicks((prev) => ({ ...prev, [k]: e.target.checked }))}
                  />
                  <span className="flex-1">{label}</span>
                  {c.hereChanged && (
                    <span className="inline-flex items-center gap-1 text-(--t-status-warning)">
                      <Icon icon="lucide:git-compare" width={12} />
                      {t("settings.integrations.passwordManagers.changes.conflict")}
                    </span>
                  )}
                </label>
              );
            })}
          </li>
        ))}
      </ul>
      {failed > 0 && (
        <p className="text-xs text-(--t-status-error)" role="alert">
          {t("settings.integrations.passwordManagers.changes.applyFailed", { count: failed })}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onLater} className="px-3 py-1.5 text-sm rounded-lg text-(--t-text-secondary) hover:bg-(--t-bg-input)">
          {t("settings.integrations.passwordManagers.changes.later")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void apply()}
          className="px-3 py-1.5 text-sm rounded-lg bg-(--t-accent) text-(--t-on-accent) disabled:opacity-50"
        >
          {t("settings.integrations.passwordManagers.changes.apply")}
        </button>
      </div>
    </div>
  );
}

/** Mounted once in the desktop shell: shows the dialog when asked to. */
export function PasswordManagerChangesHost() {
  const { open, pending, close } = usePmChangesStore();
  if (!open || pending.length === 0) return null;
  const done = () => {
    usePmChangesStore.setState({ pending: [] });
    close();
  };
  return (
    <Modal onClose={close}>
      <PasswordManagerChanges pending={pending} onDone={done} onLater={close} />
    </Modal>
  );
}
