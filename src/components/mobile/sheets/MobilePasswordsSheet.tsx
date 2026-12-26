import { useTranslation } from "react-i18next";
import BottomSheet from "./BottomSheet";
import MobileListRow from "../MobileListRow";
import { OmniTile } from "@/components/omni/OmniRow";
import { VaultBadge } from "@/components/shared/VaultBadge";
import { usePasswordEntries } from "@/hooks/usePasswordEntries";
import { insertPassword } from "@/services/passwordPicker";
import { useMobileNavStore } from "@/stores/mobileNavStore";

export default function MobilePasswordsSheet({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const closeSheet = useMobileNavStore((s) => s.closeSheet);
  const { groups, rows, emptyText, showVault } = usePasswordEntries(sessionId);
  return (
    <BottomSheet title={t("terminal.passwordPicker.title")} onClose={closeSheet}>
      {groups.map((g) => (
        <div key={g.title}>
          <p className="px-4 pt-3 text-xs font-bold uppercase section-label tracking-widest text-(--t-text-dim)">{g.title}</p>
          {g.rows.map((row) => (
            <MobileListRow
              key={row.key}
              attr="mobile-password"
              id={row.key}
              leading={<OmniTile icon={row.icon} />}
              title={row.title}
              subtitle={row.detail}
              trailing={showVault && <VaultBadge vaultId={row.entry.vaultId} />}
              disabled={row.entry.denied}
              disabledReason={t("terminal.passwordPicker.denied")}
              onTap={() => {
                closeSheet();
                void insertPassword(sessionId, row.entry.ref, true);
              }}
            />
          ))}
        </div>
      ))}
      {rows.length === 0 && <p className="px-4 py-8 text-base text-center text-(--t-text-dim)">{emptyText}</p>}
    </BottomSheet>
  );
}
