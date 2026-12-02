import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { FormSelect } from "@/components/shared/FormSelect";
import { StatusDot } from "@/components/shared/StatusDot";
import { useAllConnections } from "@/hooks/useAllConnections";
import { useSessionStore } from "@/stores/sessionStore";
import type { Connection } from "@/types";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { ensureSshSession } from "../openConnection";
import { FieldBlock, Hint, Notice, SmallButton } from "./fields";

/** Every saved SSH host (personal and team), sorted by name. */
export function useSshHosts(): Connection[] {
  const all = useAllConnections();
  return useMemo(
    () =>
      all
        .filter((c) => (c.connection_type ?? "ssh") === "ssh" && !c.deleted_at)
        .sort((a, b) => connectionDisplayName(a).localeCompare(connectionDisplayName(b))),
    [all],
  );
}

type RouteState = "connected" | "connecting" | "error" | "idle";

function useRouteState(route: string): RouteState {
  return useSessionStore((s) => {
    const sessions = s.sessions.filter((x) => x.type === "ssh" && x.connectionId === route);
    if (sessions.some((x) => x.status === "connected")) return "connected";
    if (sessions.some((x) => x.status === "connecting")) return "connecting";
    if (sessions.some((x) => x.status === "error")) return "error";
    return "idle";
  });
}

const TONES = { connected: "connected", connecting: "connecting", error: "error", idle: "idle" } as const;

export function RouteField({ route, onChange }: { route: string; onChange: (route: string) => void }) {
  const { t } = useTranslation();
  const hosts = useSshHosts();
  const state = useRouteState(route);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState("");
  const known = !route || hosts.some((h) => h.id === route);
  const options = [
    { value: "", label: t("database.connections.route.direct") },
    ...(!known ? [{ value: route, label: t("database.connections.route.unknown") }] : []),
    ...hosts.map((h) => ({ value: h.id, label: "SSH · " + connectionDisplayName(h) })),
  ];

  async function connectNow() {
    setConnecting(true);
    setError("");
    try {
      await ensureSshSession(route);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setConnecting(false);
    }
  }

  return (
    <FieldBlock label={t("database.connections.route.label")}>
      <FormSelect
        value={route}
        options={options}
        ariaLabel={t("database.connections.route.label")}
        onChange={(value) => {
          setError("");
          onChange(value);
        }}
      />
      {route && (
        <div className="mt-1.5 flex flex-col gap-1.5">
          <div className="flex items-center gap-2 min-h-7">
            <StatusDot tone={TONES[state]} size="sm" motion={state === "connecting" ? "pulse" : undefined} />
            <span className="flex-1 text-[11px] text-(--t-text-dim)">
              {known ? t("database.connections.route.state." + state) : t("database.connections.route.unknownHint")}
            </span>
            {known && state !== "connected" && (
              <SmallButton
                icon={connecting ? "lucide:loader-circle" : "lucide:plug"}
                label={t("database.connections.route.connectNow")}
                disabled={connecting || state === "connecting"}
                onClick={() => void connectNow()}
              />
            )}
          </div>
          {error && <Notice tone="error" role="alert">{error}</Notice>}
          <Hint>{t("database.connections.route.addressHint")}</Hint>
        </div>
      )}
    </FieldBlock>
  );
}
