import type { Connection } from "@/types";
import { getConnectionIcon, getConnectionIconColor } from "@/utils/icons";
import { connectionIconKey } from "@/utils/iconOptions";
import { AvatarTile } from "@/components/shared/AvatarTile";

interface Props {
  connection: Pick<Connection, "connection_type" | "serial_port" | "icon" | "distro" | "database">;
  size: number;
}

export function avatarIconName(iconKey: string, serial: boolean): string {
  if (serial) return "lucide:ethernet-port";
  return iconKey ? getConnectionIcon(iconKey) : "lucide:server";
}

export function ConnectionAvatar({ connection, size }: Props) {
  const isSerial = connection.connection_type === "serial" || !!connection.serial_port;
  const displayIcon = !isSerial ? connectionIconKey(connection) : null;
  const iconBg = displayIcon ? getConnectionIconColor(displayIcon) : null;

  const base = isSerial ? "var(--t-accent-muted, var(--t-bg-card-avatar))" : (iconBg ?? "var(--t-bg-card-avatar)");

  return (
    <AvatarTile
      base={base}
      icon={avatarIconName(displayIcon ?? "", isSerial)}
      size={size}
      radius={Math.round(size * 0.2)}
      className="text-white"
    />
  );
}
