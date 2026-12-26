import { useTranslation } from "react-i18next";
import { hostPresentation } from "@/components/filetransfer/hostPresentation";
import type { PairEntry } from "@/services/pairEntries";
import { PAIR_SIDES } from "@/services/sftpPairs";
import { AvatarTile } from "./AvatarTile";

/** Both hosts of a pair side by side, or one neutral tile when this device does not have them. */
export function PairAvatars({ hosts, size }: { hosts: PairEntry["hosts"]; size: number }) {
  const { t } = useTranslation();
  const tiles = typeof hosts === "string"
    ? [{ icon: "lucide:arrow-left-right", base: undefined }]
    : PAIR_SIDES.map((side) => hostPresentation(hosts[side], t));
  return (
    <span className="flex items-center gap-1 shrink-0">
      {tiles.map(({ icon, base }, i) => (
        <AvatarTile key={i} icon={icon} base={base} size={size} radius={Math.round(size * 0.2)} className="text-white" />
      ))}
    </span>
  );
}
