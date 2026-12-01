import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { hostKeyTypeLabel, isTlsPin } from "@/services/knownHosts";
import type { KnownHost } from "@/types";

const BADGE = "shrink-0 inline-flex items-center gap-0.5 px-1 py-px rounded text-[10px] font-semibold whitespace-nowrap";
const NEUTRAL = `${BADGE} bg-(--t-bg-elevated) text-(--t-text-dim)`;

export function KnownHostBadges({ host }: { host: KnownHost }) {
  const { t } = useTranslation();
  const keyType = hostKeyTypeLabel(host.key_type);
  return (
    <>
      {isTlsPin(host.fingerprint) && <span className={NEUTRAL} data-tls-badge>{t("knownHosts.tlsBadge")}</span>}
      {keyType && <span className={NEUTRAL} data-key-type-badge>{keyType}</span>}
      {host.learned && (
        <span
          className={BADGE}
          style={{ background: "color-mix(in srgb, var(--t-accent) 18%, transparent)", color: "var(--t-accent)" }}
          title={t("knownHosts.learnedHint")}
          data-learned-badge
        >
          <Icon icon="lucide:server" width={10} />
          {t("knownHosts.learnedBadge")}
        </span>
      )}
    </>
  );
}
