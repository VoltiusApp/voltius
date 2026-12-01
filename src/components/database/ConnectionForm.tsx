import { useEffect, useState, type FormEvent } from "react";
import { getLocalSecret, storeLocalSecret } from "@/services/vault";
import { useSessionStore } from "@/stores/sessionStore";
import type { Profile } from "@/lib/database/client";
import type { DatabaseEngine } from "@/lib/database/gridEdits";

const ports = {
  postgresql: 5432,
  sqlserver: 1433,
  mysql: 3306,
  mariadb: 3306,
  sqlite: 0,
};
export const engines = {
  postgresql: "PostgreSQL",
  sqlserver: "SQL Server",
  mysql: "MySQL",
  mariadb: "MariaDB",
  sqlite: "SQLite",
};
const initial: Profile = {
  engine: "sqlserver",
  host: "",
  port: 1433,
  database: "",
  user: "",
};
type Saved = { name: string; profile: Profile; sshHost: string };

export function ConnectionForm({
  vault,
  busy,
  onOpen,
  onError,
}: {
  vault: string;
  busy: boolean;
  onOpen: (
    profile: Profile,
    password: string,
    ssh: string,
    writable: boolean,
  ) => Promise<void>;
  onError: (message: string) => void;
}) {
  const [profile, setProfile] = useState(initial),
    [password, setPassword] = useState("");
  const [ssh, setSsh] = useState(""),
    [writable, setWritable] = useState(false);
  const [saved, setSaved] = useState<Saved[]>([]),
    [name, setName] = useState("");
  const sessions = useSessionStore((s) => s.sessions).filter(
    (s) => s.type === "ssh" && s.status === "connected",
  );
  const routeUnavailable = !!ssh && !sessions.some((s) => s.id === ssh);
  const key = "database-profiles:" + vault;
  useEffect(() => {
    let active = true;
    void getLocalSecret(key)
      .then((s) => {
        if (active && s) setSaved(JSON.parse(s));
      })
      .catch((e) => {
        if (active) onError(String(e));
      });
    return () => {
      active = false;
    };
  }, [key, onError]);
  function loadSaved(value: string) {
    const input = saved.find((s) => s.name === value);
    if (!input) return;
    setProfile(input.profile);
    setName(input.name);
    setPassword("");
    setSsh(sessions.find((s) => s.connectionId === input.sshHost)?.id ?? "");
    if (
      input.sshHost &&
      !sessions.some((s) => s.connectionId === input.sshHost)
    ) {
      setSsh("missing");
      onError("Open the saved SSH host in a terminal to use its tunnel.");
    }
  }
  async function save() {
    const label = name.trim();
    if (!label || !profile.host.trim() || !profile.database.trim()) return;
    const list = [
      ...saved.filter((s) => s.name !== label),
      {
        name: label,
        profile,
        sshHost: sessions.find((s) => s.id === ssh)?.connectionId ?? "",
      },
    ];
    try {
      await storeLocalSecret(key, JSON.stringify(list));
      setSaved(list);
    } catch (e) {
      onError(String(e));
    }
  }
  async function remove() {
    const list = saved.filter((s) => s.name !== name);
    try {
      await storeLocalSecret(key, JSON.stringify(list));
      setSaved(list);
      setName("");
    } catch (e) {
      onError(String(e));
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (profile.engine !== "sqlite" && routeUnavailable) {
      onError("Reconnect the SSH host or choose a route.");
      return;
    }
    const secret = password;
    setPassword("");
    void onOpen(profile, secret, ssh, writable);
  }
  return (
    <form className="db-connect" onSubmit={submit}>
      {saved.length > 0 && (
        <label>
          Saved connection
          <select value="" onChange={(e) => loadSaved(e.target.value)}>
            <option value="">Choose a profile…</option>
            {saved.map((s) => (
              <option key={s.name}>{s.name}</option>
            ))}
          </select>
        </label>
      )}
      <label>
        Database system
        <select
          value={profile.engine}
          onChange={(e) => {
            const engine = e.target.value as DatabaseEngine;
            setProfile({ ...profile, engine, port: ports[engine] });
            setPassword("");
          }}
        >
          {Object.entries(engines).map(([v, n]) => (
            <option key={v} value={v}>
              {n}
            </option>
          ))}
        </select>
      </label>
      {profile.engine === "sqlite" ? (
        <label className="db-inline">
          <input
            type="checkbox"
            checked={writable}
            onChange={(e) => setWritable(e.target.checked)}
          />
          Allow changes to the selected file
        </label>
      ) : (
        <>
          <div className="db-pair">
            <label>
              Server
              <input
                required
                value={profile.host}
                placeholder="db.example.com"
                onChange={(e) =>
                  setProfile({ ...profile, host: e.target.value })
                }
              />
            </label>
            <label>
              Port
              <input
                type="number"
                min="1"
                max="65535"
                required
                value={profile.port || ""}
                onChange={(e) =>
                  setProfile({ ...profile, port: Number(e.target.value) })
                }
              />
            </label>
          </div>
          <label>
            Database
            <input
              required
              value={profile.database}
              onChange={(e) =>
                setProfile({ ...profile, database: e.target.value })
              }
            />
          </label>
          <label>
            User
            <input
              required
              value={profile.user}
              autoComplete="off"
              onChange={(e) => setProfile({ ...profile, user: e.target.value })}
            />
          </label>
          <label>
            Password
            <input
              type="password"
              autoComplete="off"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <label>
            Trusted CA or server certificate (optional PEM)
            <input
              type="file"
              accept=".pem,.crt,.cer"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                try {
                  if (f.size > 128 * 1024)
                    throw Error("Certificate file exceeds 128 KiB");
                  const pem = await f.text();
                  if (
                    !pem.includes("-----BEGIN CERTIFICATE-----") ||
                    pem.includes("PRIVATE KEY")
                  )
                    throw Error("Choose a public PEM certificate");
                  setProfile((p) => ({ ...p, caPem: pem }));
                } catch (err) {
                  onError(String(err));
                }
              }}
            />
          </label>
          {profile.caPem && (
            <button
              type="button"
              onClick={() => setProfile({ ...profile, caPem: undefined })}
            >
              Remove custom trust certificate
            </button>
          )}
          <label>
            Connection route
            <select value={ssh} onChange={(e) => setSsh(e.target.value)}>
              <option value="">Direct · verified TLS</option>
              {ssh === "missing" && (
                <option value="missing">Saved SSH host is disconnected</option>
              )}
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  SSH · {s.connectionName}
                </option>
              ))}
            </select>
          </label>
          <label>
            Profile name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Optional"
            />
          </label>
          <button
            type="button"
            disabled={!name.trim() || routeUnavailable || busy}
            onClick={() => void save()}
          >
            Save profile without password
          </button>
          {saved.some((s) => s.name === name) && (
            <button type="button" disabled={busy} onClick={() => void remove()}>
              Remove saved profile
            </button>
          )}
        </>
      )}
      <button
        className="db-primary"
        disabled={busy || (profile.engine !== "sqlite" && routeUnavailable)}
      >
        {busy
          ? "Connecting…"
          : profile.engine === "sqlite"
            ? "Choose SQLite file…"
            : "Connect"}
      </button>
    </form>
  );
}
