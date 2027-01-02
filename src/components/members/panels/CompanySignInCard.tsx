import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { CARD_BTN, CardTitle, SwitchRow } from "@/components/members/panels/SecurityCard";
import { SETTINGS_SURFACE } from "@/components/settings/sections/shared";
import { DialogActions, DialogButton } from "@/components/shared/AdaptiveDialog";
import { BusinessLockLine } from "@/components/shared/BusinessLockBanner";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { CopySecretField } from "@/components/shared/CopySecretField";
import { FormSelect } from "@/components/shared/FormSelect";
import { reasonTitle } from "@/components/shared/greyed";
import { Field, TextField } from "@/components/shared/TextField";
import { Toggle } from "@/components/shared/Toggle";
import { useBusinessLock } from "@/hooks/useBusinessLock";
import { useOwnershipContext } from "@/hooks/useOwnershipContext";
import { usePermissionSubjectId } from "@/hooks/usePermission";
import { companySignInApi, type CompanyDomain, type CompanyProviderForm, type CompanySettings, type CompanySetup } from "@/services/companySignIn";
import { whenWritable } from "@/services/previewGuard";
import { useServerCapability } from "@/services/serverCapabilities";
import { runTeamAction } from "@/services/teamActionFeedback";
import { useTeamStore } from "@/stores/teamStore";
import { formatList, formatNumber, formatRelative } from "@/utils/localeFormat";

const P = "members.companySignIn";
const MAX_AGE_DAYS = [1, 7];
// The server's limit.
const MAX_NAME_CHARS = 40;
const DIM = "text-xs text-(--t-text-dim)";

type Provider = NonNullable<CompanySetup["provider"]>;
type Asking = { kind: "require" } | { kind: "remove" } | { kind: "removeDomain"; domain: string } | { kind: "shorten"; maxAgeDays: number };
type Change = <T>(run: () => Promise<T>, warning?: (result: T) => string | null) => Promise<boolean>;

const days = (count: number) => formatNumber(count, { style: "unit", unit: "day", unitDisplay: "long" });

function hostOf(issuer: string): string {
  try {
    return new URL(issuer).host;
  } catch {
    return issuer;
  }
}

function useIsOwner(teamId: string): boolean {
  const me = usePermissionSubjectId();
  const member = useTeamStore((s) => s.membersByTeam[teamId]?.find((m) => m.user_id === me));
  const roles = useTeamStore((s) => s.rolesByTeam[teamId]);
  const { viewerIsOwner, viewerIsPrimary } = useOwnershipContext(teamId, member, roles ?? []);
  return viewerIsOwner || viewerIsPrimary;
}

export function CompanySignInCard({ teamId }: { teamId: string }) {
  const { t } = useTranslation();
  const supported = useServerCapability("companySignIn");
  const isOwner = useIsOwner(teamId);
  const { locked } = useBusinessLock(teamId);
  const standing = useTeamStore((s) => s.teams.find((x) => x.id === teamId)?.company_sign_in);
  const [setup, setSetup] = useState<CompanySetup | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const next = await companySignInApi.get(teamId);
      if (mine !== seq.current) return;
      setSetup(next);
      setLoadFailed(false);
    } catch {
      if (mine === seq.current) setLoadFailed(true);
    }
  }, [teamId]);

  useEffect(() => { if (supported && isOwner) void reload(); }, [supported, isOwner, reload]);

  const change: Change = async (run, warning) => {
    setBusy(true);
    try {
      await runTeamAction({ pending: t(`${P}.saving`), success: t(`${P}.saved`), warning, run });
      setAsking(null);
    } catch {
      // runTeamAction already reported the failure.
      return false;
    } finally {
      setBusy(false);
    }
    await Promise.all([reload(), useTeamStore.getState().loadTeams()]);
    return true;
  };

  const dialog = { busy, onCancel: () => setAsking(null) };
  const provider = setup?.provider ?? null;
  if (!supported || (locked && !provider && !standing)) return null;

  const frame = (desc: string, children?: ReactNode) => (
    <div data-company-sign-in className="space-y-3 pb-4 border-b border-(--t-border)">
      <div>
        <CardTitle icon="lucide:log-in" title={t(`${P}.title`)} />
        <p className={`${DIM} mt-0.5`}>{desc}</p>
      </div>
      {children}
    </div>
  );

  if (!isOwner || !setup) {
    const reason = !isOwner && t(`${P}.ownerOnly`);
    return frame(standing ? t(`${P}.throughName`, { name: standing.name }) : t(`${P}.intro`), loadFailed ? (
      <>
        <p className={DIM}>{t(`${P}.loadFailed`)}</p>
        <button type="button" className={CARD_BTN} onClick={() => void reload()}>
          <Icon icon="lucide:refresh-cw" width={13} />
          {t("common.action.retry")}
        </button>
      </>
    ) : (
      <button type="button" className={CARD_BTN} disabled {...reasonTitle(reason)}>
        <Icon icon={standing ? "lucide:pencil" : "lucide:plus"} width={13} />
        {t(standing ? "common.action.edit" : `${P}.setUp`)}
      </button>
    ));
  }

  if (editing) {
    return frame(t(`${P}.formIntro`), (
      <ProviderForm
        setup={setup}
        busy={busy}
        onCancel={() => setEditing(false)}
        onRemove={whenWritable(() => setAsking({ kind: "remove" }))}
        onSave={whenWritable(async (form) => {
          if (await change(() => companySignInApi.set(teamId, form))) setEditing(false);
        })}
      >
        {asking?.kind === "remove" && provider && (
          <ConfirmModal
            title={t(`${P}.removeTitle`)}
            message={t(`${P}.removeBody`, { name: provider.name })}
            confirmLabel={t("common.action.remove")}
            {...dialog}
            onConfirm={() => void change(() => companySignInApi.remove(teamId)).then((done) => done && setEditing(false))}
          />
        )}
      </ProviderForm>
    ));
  }

  if (!provider) {
    return frame(t(`${P}.intro`), (
      <button type="button" className={CARD_BTN} onClick={whenWritable(() => setEditing(true))}>
        <Icon icon="lucide:plus" width={13} />
        {t(`${P}.setUp`)}
      </button>
    ));
  }

  const verified = setup.domains.filter((d) => d.verified_at);
  const save = whenWritable((settings: Partial<CompanySettings>) => void change(() => companySignInApi.change(teamId, settings)));
  const name = provider.name;

  return frame(
    verified.length > 0 ? t(`${P}.active`, { domains: formatList(verified.map((d) => `@${d.domain}`)), name }) : t(`${P}.verifyIntro`),
    <>
      <div className={`${SETTINGS_SURFACE} flex items-center gap-3 px-3 py-2`}>
        <Icon icon="lucide:building-2" width={16} className="shrink-0 text-(--t-text-dim)" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm text-(--t-text-primary)">{name}</p>
          <p className={`${DIM} truncate`}>{hostOf(provider.issuer)}</p>
        </div>
        <button type="button" className={CARD_BTN} disabled={busy} onClick={whenWritable(() => setEditing(true))}>{t("common.action.edit")}</button>
      </div>
      <BusinessLockLine teamId={teamId} label={t(`${P}.lapsed`)} />
      <Domains
        domains={setup.domains}
        busy={busy}
        locked={locked}
        onAdd={(domain) => change(() => companySignInApi.addDomain(teamId, domain))}
        onCheck={(domain) => void change(
          () => companySignInApi.checkDomain(teamId, domain),
          (found) => (found.verified_at && !found.missing_since ? null : t(`${P}.recordNotFound`)),
        )}
        onRemove={(domain) => setAsking({ kind: "removeDomain", domain })}
      />
      {(verified.length > 0 || provider.required) && (
        <Settings provider={provider} disabled={busy || locked} canTurnOff={!busy} onSave={save} onRequire={() => void reload().then(() => setAsking({ kind: "require" }))}
          onShorten={(maxAgeDays) => setAsking({ kind: "shorten", maxAgeDays })} />
      )}
      {asking?.kind === "require" && (
        <ConfirmModal
          tone="warning"
          icon="lucide:lock"
          title={t(`${P}.requireTitle`)}
          message={setup.not_signed_in > 0
            ? t(`${P}.requireBody`, { count: setup.not_signed_in, members: setup.members, name })
            : t(`${P}.requireBodyAll`, { name })}
          confirmLabel={t(`${P}.requireConfirm`)}
          {...dialog}
          onConfirm={() => save({ required: true })}
        />
      )}
      {asking?.kind === "shorten" && (
        <ConfirmModal
          tone="warning"
          icon="lucide:clock"
          title={t(`${P}.shortenTitle`, { days: days(asking.maxAgeDays) })}
          message={t(`${P}.shortenBody`, { name })}
          confirmLabel={t("common.action.save")}
          {...dialog}
          onConfirm={() => save({ max_age_days: asking.maxAgeDays })}
        />
      )}
      {asking?.kind === "removeDomain" && (
        <ConfirmModal
          title={t(`${P}.removeDomainTitle`, { domain: asking.domain })}
          message={t(`${P}.removeDomainBody`, { domain: asking.domain, name })}
          confirmLabel={t("common.action.remove")}
          {...dialog}
          onConfirm={() => void change(() => companySignInApi.removeDomain(teamId, asking.domain))}
        />
      )}
    </>,
  );
}

function Settings({ provider, disabled, canTurnOff, onSave, onRequire, onShorten }: {
  provider: Provider;
  disabled: boolean;
  /** Stays true when the plan ended, so nobody is kept out by a setting that can't be changed back. */
  canTurnOff: boolean;
  onSave: (settings: Partial<CompanySettings>) => void;
  onRequire: () => void;
  onShorten: (maxAgeDays: number) => void;
}) {
  const { t } = useTranslation();
  const { name } = provider;
  return (
    <>
      <SwitchRow title={t(`${P}.autoJoin`)} desc={t(`${P}.autoJoinDesc`, { name })}>
        <Toggle checked={provider.auto_join} disabled={disabled} onChange={(on) => onSave({ auto_join: on })} aria-label={t(`${P}.autoJoin`)} />
      </SwitchRow>
      <SwitchRow title={t(`${P}.require`)} desc={t(`${P}.requireDesc`, { name })}>
        <Toggle
          checked={provider.required}
          disabled={provider.required ? !canTurnOff : disabled}
          onChange={whenWritable((on: boolean) => (on ? onRequire() : onSave({ required: false })))}
          aria-label={t(`${P}.require`)}
        />
      </SwitchRow>
      {provider.required && (
        <>
          <Field label={t(`${P}.askAgain`)}>
            <FormSelect
              value={String(provider.max_age_days)}
              options={MAX_AGE_DAYS.map((count) => ({ value: String(count), label: days(count) }))}
              ariaLabel={t(`${P}.askAgain`)}
              disabled={disabled}
              onChange={whenWritable((value: string) => {
                const next = Number(value);
                if (next < provider.max_age_days) onShorten(next);
                else if (next > provider.max_age_days) onSave({ max_age_days: next });
              })}
            />
          </Field>
          <p className={DIM}>{t(`${P}.ownerKeepsAccess`)}</p>
        </>
      )}
    </>
  );
}

function ProviderForm({ setup, busy, onCancel, onRemove, onSave, children }: {
  setup: CompanySetup;
  busy: boolean;
  onCancel: () => void;
  onRemove: () => void;
  onSave: (form: CompanyProviderForm) => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const { provider } = setup;
  const [issuer, setIssuer] = useState(provider?.issuer ?? "");
  const [clientId, setClientId] = useState(provider?.client_id ?? "");
  const [secret, setSecret] = useState("");
  const [name, setName] = useState(provider?.name ?? "");
  const complete = [issuer, clientId, name].every((value) => value.trim()) && (!!provider || !!secret.trim());

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!complete || busy) return;
    onSave({
      issuer: issuer.trim(), client_id: clientId.trim(), name: name.trim(), ...(secret.trim() && { client_secret: secret.trim() }),
    });
  };

  return (
    <form onSubmit={submit} className="space-y-3">
      <Field label={t(`${P}.redirectAddress`)}>
        <CopySecretField value={setup.redirect_url} mono ariaLabel={t(`${P}.redirectAddress`)} />
      </Field>
      <TextField label={t(`${P}.providerAddress`)} value={issuer} onChange={setIssuer} placeholder="https://" autoFocus />
      <TextField label={t(`${P}.clientId`)} value={clientId} onChange={setClientId} />
      <TextField label={t(`${P}.clientSecret`)} value={secret} onChange={setSecret} secret placeholder={provider ? t(`${P}.secretKept`) : undefined} />
      <TextField label={t(`${P}.buttonName`)} value={name} onChange={setName} maxLength={MAX_NAME_CHARS} />
      <DialogActions>
        {provider && (
          <button type="button" disabled={busy} onClick={onRemove} className="mr-auto text-xs px-2 py-1.5 text-(--t-status-error) disabled:opacity-40">
            {t("common.action.remove")}
          </button>
        )}
        <DialogButton tone="secondary" compact onClick={onCancel}>{t("common.action.cancel")}</DialogButton>
        <DialogButton tone="primary" compact type="submit" disabled={busy || !complete}>{t(`${P}.checkAndSave`)}</DialogButton>
      </DialogActions>
      {children}
    </form>
  );
}

function Domains({ domains, busy, locked, onAdd, onCheck, onRemove }: {
  domains: CompanyDomain[];
  busy: boolean;
  locked: boolean;
  onAdd: (domain: string) => Promise<boolean>;
  onCheck: (domain: string) => void;
  onRemove: (domain: string) => void;
}) {
  const { t } = useTranslation();
  const [adding, setAdding] = useState(false);
  const [value, setValue] = useState("");
  const asks = adding || domains.length === 0;

  const submit = whenWritable(async () => {
    if (!value.trim() || busy || locked || !(await onAdd(value.trim()))) return;
    setValue("");
    setAdding(false);
  });

  return (
    <div className="space-y-2">
      {domains.length > 0 && (
        <Field label={t(`${P}.emailDomain`)}>
          <div className="space-y-2">
            {domains.map((domain) => (
              <DomainRow key={domain.domain} domain={domain} busy={busy} locked={locked} onCheck={onCheck} onRemove={onRemove} />
            ))}
          </div>
        </Field>
      )}
      {asks ? (
        <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <div className="flex-1 min-w-0">
            <TextField label={t(domains.length > 0 ? `${P}.anotherDomain` : `${P}.emailDomain`)} value={value} onChange={setValue} placeholder="example.com" autoFocus={adding} />
          </div>
          <DialogButton tone="primary" type="submit" disabled={busy || locked || !value.trim()}>{t("common.action.add")}</DialogButton>
        </form>
      ) : (
        <button type="button" disabled={busy || locked} onClick={() => setAdding(true)}
          className="focus-ring text-xs text-(--t-accent) hover:underline disabled:opacity-50 disabled:no-underline">
          {t(`${P}.addDomain`)}
        </button>
      )}
    </div>
  );
}

function DomainRow({ domain, busy, locked, onCheck, onRemove }: {
  domain: CompanyDomain;
  busy: boolean;
  locked: boolean;
  onCheck: (domain: string) => void;
  onRemove: (domain: string) => void;
}) {
  const { t } = useTranslation();
  const missing = domain.verified_at && domain.missing_since;
  const settled = domain.verified_at && !missing;
  return (
    <div className={`${SETTINGS_SURFACE} space-y-2 px-3 py-2`}>
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-sm text-(--t-text-primary)">{domain.domain}</p>
        <span className={`inline-flex items-center gap-1 text-xs ${settled ? "text-(--t-status-connected)" : "text-(--t-status-warning)"}`}>
          <Icon icon={settled ? "lucide:circle-check" : "lucide:clock"} width={13} />
          {t(settled ? `${P}.verified` : missing ? `${P}.recordMissing` : `${P}.notVerified`)}
        </span>
        <button type="button" disabled={busy} title={t("common.action.remove")} aria-label={t("common.action.remove")}
          onClick={whenWritable(() => onRemove(domain.domain))}
          className="shrink-0 p-1 -mr-1 rounded-md text-(--t-text-dim) hover:text-(--t-status-error) disabled:opacity-40">
          <Icon icon="lucide:x" width={13} />
        </button>
      </div>
      {!settled && (
        <>
          <p className={DIM}>
            {missing ? t(`${P}.recordMissingBody`, { time: formatRelative(domain.missing_since!) }) : t(`${P}.addRecord`)}
          </p>
          <CopySecretField value={domain.record_name} mono ariaLabel={t(`${P}.recordName`)} />
          <CopySecretField value={domain.record_value} mono ariaLabel={t(`${P}.recordValue`)} />
          <button type="button" className={CARD_BTN} disabled={busy || locked} onClick={whenWritable(() => onCheck(domain.domain))}>
            <Icon icon="lucide:refresh-cw" width={13} className={busy ? "animate-spin" : ""} />
            {t(`${P}.checkAgain`)}
          </button>
        </>
      )}
    </div>
  );
}
