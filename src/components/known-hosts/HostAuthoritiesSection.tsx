import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { SectionHeader } from "@/components/shared/SectionHeader";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { formInputClass, formInputStyle, formLabelClass, formLabelStyle } from "@/components/shared/Panel";
import { describeError } from "@/services/backendErrors";
import {
  addHostAuthority,
  deleteHostAuthority,
  importHostAuthorities,
  listHostAuthorities,
  parseAuthorityPort,
  type HostAuthority,
} from "@/services/hostAuthorities";
import { isMobileShell } from "@/utils/platform";

interface Props {
  /** Authorities are device-local, so vault permissions don't apply; false only for read-only views. */
  canEdit: boolean;
  /** Narrows the list, e.g. to the page's search. */
  filter?: (authority: HostAuthority) => boolean;
  className?: string;
}

/** Certificate authorities trusted to vouch for host keys, like OpenSSH's `@cert-authority`. */
export function HostAuthoritiesSection({ canEdit, filter, className }: Props) {
  const { t } = useTranslation();
  const [authorities, setAuthorities] = useState<HostAuthority[]>([]);
  const [adding, setAdding] = useState(false);
  const [patterns, setPatterns] = useState("");
  const [port, setPort] = useState("");
  const [publicKey, setPublicKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<HostAuthority | null>(null);

  const visible = filter ? authorities.filter(filter) : authorities;

  const reload = useCallback(async () => {
    try {
      setAuthorities(await listHostAuthorities());
    } catch (e) {
      setNotice(describeError(e, t));
    }
  }, [t]);
  useEffect(() => { void reload(); }, [reload]);

  const reset = () => {
    setAdding(false);
    setPatterns("");
    setPort("");
    setPublicKey("");
    setError(null);
  };

  const submit = async () => {
    const parsedPort = parseAuthorityPort(port);
    if (parsedPort === null) {
      setError(t("knownHosts.authorities.form.invalidPort"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const added = await addHostAuthority({ patterns, port: parsedPort, publicKey });
      setNotice(added ? null : t("knownHosts.authorities.alreadyTrusted"));
      await reload();
      reset();
    } catch (e) {
      setError(describeError(e, t));
    } finally {
      setBusy(false);
    }
  };

  const runImport = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const outcome = await importHostAuthorities();
      setNotice(t("knownHosts.authorities.imported", {
        added: outcome.added.length,
        existing: outcome.existing,
        skipped: outcome.skipped,
      }));
      await reload();
    } catch (e) {
      setNotice(describeError(e, t));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!confirmDelete) return;
    try {
      await deleteHostAuthority(confirmDelete.id);
      await reload();
    } catch (e) {
      setNotice(describeError(e, t));
    }
    setConfirmDelete(null);
  };

  return (
    <section className={className} data-host-authorities>
      <SectionHeader
        label={t("knownHosts.authorities.title")}
        count={visible.length}
        aside={canEdit && !adding && (
          <span className="flex items-center gap-2">
            {!isMobileShell() && (
              <ToolbarButton
                icon="lucide:file-down"
                iconSize={14}
                label={t("knownHosts.authorities.import")}
                disabled={busy}
                onClick={() => void runImport()}
              />
            )}
            <ToolbarButton
              icon="lucide:plus"
              iconSize={14}
              label={t("knownHosts.authorities.add")}
              onClick={() => { setNotice(null); setAdding(true); }}
            />
          </span>
        )}
      />
      <p className="text-xs text-(--t-text-dim) mb-3">{t("knownHosts.authorities.hint")}</p>
      {notice && <p className="text-xs text-(--t-text-dim) mb-3" role="status">{notice}</p>}

      {adding && (
        <form
          className="flex flex-col gap-3 mb-4 p-4 rounded-xl bg-(--t-bg-card)"
          onSubmit={(e) => { e.preventDefault(); void submit(); }}
        >
          <div className="flex gap-3">
            <label className="flex-1 min-w-0">
              <span className={formLabelClass} style={formLabelStyle}>{t("knownHosts.authorities.form.patterns")}</span>
              <input
                className={`${formInputClass} font-mono`}
                style={formInputStyle}
                value={patterns}
                onChange={(e) => setPatterns(e.target.value)}
                placeholder="*.example.com"
                autoFocus
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
              />
            </label>
            <label className="w-28 shrink-0">
              <span className={formLabelClass} style={formLabelStyle}>{t("knownHosts.authorities.form.port")}</span>
              <input
                className={formInputClass}
                style={formInputStyle}
                value={port}
                onChange={(e) => setPort(e.target.value)}
                placeholder={t("knownHosts.authorities.form.anyPort")}
                inputMode="numeric"
              />
            </label>
          </div>
          <label>
            <span className={formLabelClass} style={formLabelStyle}>{t("knownHosts.authorities.form.publicKey")}</span>
            <textarea
              className={`${formInputClass} font-mono text-xs`}
              style={formInputStyle}
              rows={3}
              value={publicKey}
              onChange={(e) => setPublicKey(e.target.value)}
              placeholder="ssh-ed25519 AAAA… ca@example.com"
              spellCheck={false}
            />
          </label>
          {error && <p className="text-xs text-(--t-status-error)" role="alert">{error}</p>}
          <div className="flex justify-end gap-2">
            <ToolbarButton icon="lucide:x" iconSize={14} label={t("common.action.cancel")} onClick={reset} />
            <ToolbarButton
              type="submit"
              variant="accent"
              icon="lucide:shield-check"
              iconSize={14}
              label={t("knownHosts.authorities.form.trust")}
              disabled={busy || !patterns.trim() || !publicKey.trim()}
            />
          </div>
        </form>
      )}

      {visible.length === 0 ? (
        !adding && authorities.length === 0 && <p className="text-xs text-(--t-text-dim)">{t("knownHosts.authorities.empty")}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {visible.map((a) => (
            <li key={a.id} className="flex items-center gap-3 px-3 py-2 rounded-lg bg-(--t-bg-card)" data-host-authority>
              <Icon icon="lucide:shield-check" width={16} className="text-(--t-text-dim) shrink-0" />
              <span className="flex flex-col min-w-0 flex-1">
                <span className="text-sm font-medium text-(--t-text-primary) truncate font-mono">
                  {a.patterns}
                  <span className="text-(--t-text-dim) font-sans font-normal">
                    {" · "}
                    {a.port === 0 ? t("knownHosts.authorities.everyPort") : t("knownHosts.authorities.onPort", { port: a.port })}
                  </span>
                </span>
                <span className="text-xs text-(--t-text-dim) font-mono truncate" title={a.public_key}>
                  {a.fingerprint}
                  {a.comment && <span className="font-sans">{" · "}{a.comment}</span>}
                </span>
              </span>
              {canEdit && (
                <button
                  type="button"
                  className="p-1.5 rounded-md text-(--t-text-dim) hover:text-(--t-status-error) hover:bg-(--t-bg-elevated)"
                  title={t("common.action.delete")}
                  aria-label={t("common.action.delete")}
                  onClick={() => setConfirmDelete(a)}
                >
                  <Icon icon="lucide:trash-2" width={14} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {confirmDelete && (
        <ConfirmModal
          title={t("knownHosts.authorities.confirmDelete.title")}
          message={t("knownHosts.authorities.confirmDelete.message", { patterns: confirmDelete.patterns })}
          confirmLabel={t("common.action.delete")}
          onConfirm={() => void remove()}
          onCancel={() => setConfirmDelete(null)}
        />
      )}
    </section>
  );
}
