import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { WakeOnLanSettings } from "@/types";
import { DEFAULT_WAKE_PORT, MAX_WAKE_WAIT_SECS, isIpv4, isMacAddress, normalizeWakeOnLan, sendWakePacket, wakeBlockedOn } from "@/services/wakeOnLan";
import { usePlatform } from "@/utils/platform";
import { SlideOverHeader } from "@/components/shared/slideOver";
import { Toggle } from "@/components/shared/Toggle";
import { formInputClass, formInputStyle, formLabelClass, formLabelStyle } from "@/components/shared/Panel";
import { FormHint, SettingRow } from "./formShared";

const digits = (raw: string) => raw.replace(/\D/g, "");

export default function WakeOnLanPanel({ settings, viaJumpHosts, onChange, onBack }: {
  settings: WakeOnLanSettings | undefined;
  viaJumpHosts: boolean;
  onChange: (next: WakeOnLanSettings | undefined) => void;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const [sent, setSent] = useState<"sending" | "sent" | { error: string } | null>(null);
  // Turning it off and on again in one edit brings back what was typed.
  const lastOn = useRef<WakeOnLanSettings>(settings ?? { mac: "" });
  if (settings) lastOn.current = settings;
  const patch = (fields: Partial<WakeOnLanSettings>) => {
    setSent(null);
    onChange({ mac: "", ...settings, ...fields });
  };
  const blocked = wakeBlockedOn(usePlatform());
  const onConnectBlocked = blocked || viaJumpHosts;
  const invalid = {
    mac: !!settings && settings.mac.trim() !== "" && !isMacAddress(settings.mac),
    broadcast: !!settings?.broadcast?.trim() && !isIpv4(settings.broadcast),
  };
  const ready = settings ? normalizeWakeOnLan(settings) : undefined;

  const send = async () => {
    if (!ready) return;
    setSent("sending");
    try {
      await sendWakePacket(ready);
      setSent("sent");
    } catch (e) {
      setSent({ error: e instanceof Error ? e.message : String(e) });
    }
  };

  const field = (key: "mac" | "broadcast", placeholder: string) => (
    <div>
      <label htmlFor={`wol-${key}`} className={formLabelClass} style={formLabelStyle}>{t(`connections.wakeOnLan.${key}`)}</label>
      <input
        id={`wol-${key}`}
        className={`${formInputClass} font-mono`}
        style={formInputStyle}
        value={settings?.[key] ?? ""}
        placeholder={placeholder}
        aria-invalid={invalid[key]}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        onChange={(e) => patch({ [key]: e.target.value })}
      />
      {invalid[key] && <p role="alert" className="mt-1 text-xs text-(--t-status-error)">{t(`connections.wakeOnLan.${key}Invalid`)}</p>}
    </div>
  );

  return (
    <div className="flex flex-col h-full overflow-hidden bg-(--t-bg-card)">
      <SlideOverHeader icon="lucide:sunrise" title={t("connections.wakeOnLan.title")} onBack={onBack} />
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-2">
        <SettingRow icon="lucide:power" label={t("connections.wakeOnLan.enable")}>
          <Toggle checked={!!settings} onChange={(on) => { setSent(null); onChange(on ? lastOn.current : undefined); }} />
        </SettingRow>
        <FormHint>{t("connections.wakeOnLan.hint")}</FormHint>
        {blocked && <FormHint>{t("connections.wakeOnLan.iosNote")}</FormHint>}
        {settings && (
          <div className="flex flex-col gap-2.5 pt-1">
            {field("mac", "00:1a:2b:3c:4d:5e")}
            <div className="flex gap-2.5">
              <div className="flex-1 min-w-0">{field("broadcast", "255.255.255.255")}</div>
              <div className="w-20 shrink-0">
                <label htmlFor="wol-port" className={formLabelClass} style={formLabelStyle}>{t("connections.wakeOnLan.port")}</label>
                <input
                  id="wol-port"
                  inputMode="numeric"
                  maxLength={5}
                  className={formInputClass}
                  style={formInputStyle}
                  value={settings.port ? String(settings.port) : ""}
                  placeholder={String(DEFAULT_WAKE_PORT)}
                  onChange={(e) => {
                    const n = Number(digits(e.target.value));
                    patch({ port: n >= 1 && n <= 65535 ? n : undefined });
                  }}
                />
              </div>
            </div>
            <SettingRow
              icon="lucide:plug-zap"
              label={t("connections.wakeOnLan.onConnect")}
              hint={viaJumpHosts && !blocked ? t("connections.wakeOnLan.jumpHostsNote") : undefined}
            >
              <Toggle checked={!!settings.on_connect} disabled={onConnectBlocked} onChange={(on) => patch({ on_connect: on })} />
            </SettingRow>
            {settings.on_connect && (
              <SettingRow icon="lucide:hourglass" label={t("connections.wakeOnLan.wait")} hint={t("connections.wakeOnLan.waitNote", { max: MAX_WAKE_WAIT_SECS })}>
                <input
                  aria-label={t("connections.wakeOnLan.wait")}
                  inputMode="numeric"
                  maxLength={3}
                  className={`${formInputClass} text-right`}
                  style={{ ...formInputStyle, width: "4.5rem" }}
                  value={settings.wait_secs ? String(settings.wait_secs) : ""}
                  placeholder="0"
                  disabled={onConnectBlocked}
                  onChange={(e) => patch({ wait_secs: Math.min(Number(digits(e.target.value)) || 0, MAX_WAKE_WAIT_SECS) || undefined })}
                />
              </SettingRow>
            )}
            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                disabled={!ready || sent === "sending" || blocked}
                onClick={() => void send()}
                className="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-md text-xs font-medium disabled:opacity-40"
                style={{ background: "var(--t-accent)", color: "var(--t-on-accent)" }}
              >
                {t("connections.wakeOnLan.sendNow")}
              </button>
              {sent === "sent" && <span role="status" className="text-xs text-(--t-text-secondary)">{t("connections.wakeOnLan.sent")}</span>}
            </div>
            {sent && typeof sent === "object" && <p role="alert" className="text-xs text-(--t-status-error) wrap-break-word">{sent.error}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
