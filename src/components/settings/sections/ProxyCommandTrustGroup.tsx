import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useIsMobile } from "@/utils/platform";
import { describeError } from "@/services/backendErrors";
import { revokeProxyCommand, trustedProxyCommands } from "@/services/proxyCommandTrust";
import { localHostDetails, revokeLocalHost, trustedLocalHosts } from "@/services/localHostTrust";
import { SETTINGS_ROW_BUTTON, SettingRow, SettingsGroup } from "./shared";
import { reasonTitle } from "@/components/shared/greyed";

function TrustGroup<T>({
  prefix,
  load,
  revoke,
  keyOf,
  render,
}: {
  /** Translation prefix with title/desc/empty/revoke/revokeOne/revokeFailed/desktopOnly keys. */
  prefix: string;
  load: () => Promise<T[]>;
  revoke: (key: string) => Promise<void>;
  keyOf: (item: T) => string;
  render: (item: T) => ReactNode;
}) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const [items, setItems] = useState<T[]>([]);
  const [revoking, setRevoking] = useState<string>();
  const [failed, setFailed] = useState<{ key: string; message: string }>();

  useEffect(() => {
    if (isMobile) return;
    let cancelled = false;
    load()
      .then((list) => { if (!cancelled) setItems(list); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [isMobile, load]);

  const revokeItem = async (key: string) => {
    setRevoking(key);
    setFailed(undefined);
    try {
      await revoke(key);
      setItems((list) => list.filter((item) => keyOf(item) !== key));
    } catch (e) {
      setFailed({ key, message: t(`${prefix}.revokeFailed`, { error: describeError(e, t) }) });
    } finally {
      setRevoking(undefined);
    }
  };

  return (
    <SettingsGroup title={t(`${prefix}.title`)} divided>
      {isMobile ? (
        <SettingRow title={t(`${prefix}.revokeOne`)} desc={t(`${prefix}.desktopOnly`)}>
          <button type="button" className={SETTINGS_ROW_BUTTON} disabled {...reasonTitle(t(`${prefix}.desktopOnly`))}>
            {t(`${prefix}.revoke`)}
          </button>
        </SettingRow>
      ) : items.length === 0 ? (
        <p className="px-4 py-3 text-xs text-(--t-text-dim)">{t(`${prefix}.empty`)}</p>
      ) : (
        items.map((item) => {
          const key = keyOf(item);
          return (
            <SettingRow
              key={key}
              title={render(item)}
              desc={failed?.key === key
                ? <span role="alert" className="text-(--t-status-error)">{failed.message}</span>
                : t(`${prefix}.desc`)}
            >
              <button
                type="button"
                className={SETTINGS_ROW_BUTTON}
                disabled={revoking !== undefined}
                onClick={() => void revokeItem(key)}
              >
                {t(`${prefix}.revoke`)}
              </button>
            </SettingRow>
          );
        })
      )}
    </SettingsGroup>
  );
}

/** The proxy commands this device allowed, each revocable. */
export function ProxyCommandTrustGroup() {
  return (
    <TrustGroup
      prefix="settings.hosts.proxyCommands"
      load={trustedProxyCommands}
      revoke={revokeProxyCommand}
      keyOf={(command) => command}
      render={(command) => <code className="font-mono text-xs break-all">{command}</code>}
    />
  );
}

/** The saved local host settings this device allowed, each revocable. */
export function LocalHostTrustGroup() {
  const { t } = useTranslation();
  return (
    <TrustGroup
      prefix="settings.hosts.localHosts"
      load={trustedLocalHosts}
      revoke={revokeLocalHost}
      keyOf={(command) => command}
      render={(command) => <code className="font-mono text-xs break-all whitespace-pre-wrap">{localHostDetails(command, t)}</code>}
    />
  );
}
