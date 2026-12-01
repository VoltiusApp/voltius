import { useEffect, useRef, useState, type FormEvent } from "react";
import { useSessionStore } from "@/stores/sessionStore";
import { useVaultStore } from "@/stores/vaultStore";
import {
  useDatabaseIdentities,
  identityPassword,
} from "@/lib/database/identities";
import {
  listConnections,
  removeConnection,
  saveConnection,
  type SavedConnection,
  type ConnectionDetails,
  type PasswordChange,
} from "@/lib/database/profiles";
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

interface Props {
  vault: string;
  busy: boolean;
  onError: (message: string) => void;
  onOpen: (
    profile: Profile,
    password: string,
    ssh: string,
    writable: boolean,
    saved?: SavedConnection,
  ) => Promise<void>;
}
export function ConnectionForm({ vault, busy, onOpen, onError }: Props) {
  const selectedVaults: string[] = JSON.parse(vault);
  const defaultScope = JSON.stringify([selectedVaults[0]]);
  const vaults = useVaultStore((s) => s.vaults);
  const [scope, setScope] = useState(defaultScope),
    [list, setList] = useState<SavedConnection[]>([]),
    [editing, setEditing] = useState<SavedConnection | null>(null);
  const [profile, setProfile] = useState<Profile>(initial),
    [name, setName] = useState(""),
    [password, setPassword] = useState("");
  const [remember, setRemember] = useState(false),
    [identity, setIdentity] = useState(""),
    [route, setRoute] = useState("");
  const [writable, setWritable] = useState(false),
    [pickFile, setPickFile] = useState(false),
    [confirmDelete, setConfirmDelete] = useState(false);
  const [working, setWorking] = useState(false),
    [notice, setNotice] = useState("");
  const passwordField = useRef<HTMLInputElement>(null),
    alive = useRef(false),
    running = useRef(false);
  const sessions = useSessionStore((s) => s.sessions).filter(
    (s) => s.type === "ssh" && s.status === "connected",
  );
  const identities = useDatabaseIdentities(scope, onError);
  const sqlite = profile.engine === "sqlite";
  const routeUnavailable =
    !!route && !sessions.some((s) => s.connectionId === route);
  const disabled = busy || working;
  useEffect(() => {
    let active = true;
    alive.current = true;
    void listConnections(vault)
      .then((items) => {
        if (active) setList(items);
      })
      .catch((e) => {
        if (active) onError(String(e));
      });
    return () => {
      active = false;
      alive.current = false;
    };
  }, [vault, onError]);
  function edit(row: SavedConnection | null) {
    setEditing(row);
    setScope(row?.scope ?? defaultScope);
    setProfile(row?.profile ?? initial);
    setName(row?.name ?? "");
    setRemember(row?.hasPassword ?? false);
    setPassword("");
    setIdentity(row?.identityId ?? "");
    setRoute(row?.sshHost ?? "");
    setWritable(false);
    setPickFile(false);
    setConfirmDelete(false);
    setNotice("");
    onError("");
  }
  function label(value: string) {
    return (JSON.parse(value) as string[])
      .map((id) => vaults.find((v) => v.id === id)?.name ?? id)
      .join(", ");
  }
  async function run(action: () => Promise<void>) {
    if (disabled || running.current) return;
    running.current = true;
    setWorking(true);
    onError("");
    setNotice("");
    try {
      await action();
    } catch (e) {
      if (alive.current) onError(String(e));
    } finally {
      running.current = false;
      if (alive.current) setWorking(false);
    }
  }
  function sshSession(host: string) {
    if (!host) return "";
    const session = sessions.find((s) => s.connectionId === host);
    if (!session)
      throw Error("Open the saved SSH host in a terminal to use its tunnel.");
    return session.id;
  }
  async function openSaved(
    row: SavedConnection,
    entered: string,
    allowWrites: boolean,
  ) {
    const ssh = sshSession(row.sshHost);
    const secret = row.identityId
      ? await identityPassword(row.scope, row.identityId)
      : row.hasPassword
        ? ""
        : entered;
    if (alive.current) await onOpen(row.profile, secret, ssh, allowWrites, row);
  }
  function quickOpen(row: SavedConnection) {
    edit(row);
    if (
      row.profile.engine !== "sqlite" &&
      !row.identityId &&
      !row.hasPassword
    ) {
      setNotice("Enter the database password to connect.");
      requestAnimationFrame(() => passwordField.current?.focus());
      return;
    }
    void run(() => openSaved(row, "", false));
  }
  function details(): ConnectionDetails {
    return {
      id: editing?.id ?? "",
      revision: editing?.revision ?? 0,
      name:
        name.trim() ||
        (sqlite ? "SQLite" : profile.database + " @ " + profile.host),
      profile,
      sshHost: sqlite ? "" : route,
      identityId: sqlite ? null : identity || null,
      sqliteFile: editing?.sqliteFile ?? null,
    };
  }
  const dirty =
    editing &&
    (name.trim() !== editing.name ||
      JSON.stringify(profile) !== JSON.stringify(editing.profile) ||
      route !== editing.sshHost ||
      identity !== (editing.identityId ?? "") ||
      remember !== editing.hasPassword ||
      (remember && !!password) ||
      pickFile);
  const saveOnConnect = !!dirty || (!editing && (!!name.trim() || remember));
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const saveOnly =
      ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)
        ?.value === "save";
    void run(async () => {
      let row = editing;
      if (!saveOnly && !sqlite) sshSession(route);
      if (saveOnly || saveOnConnect) {
        if (!name.trim() && sqlite)
          throw Error("Give this SQLite connection a name.");
        const action: PasswordChange =
          sqlite || identity || !remember
            ? { mode: "forget" }
            : password
              ? { mode: "set", value: password }
              : { mode: "keep" };
        row = await saveConnection(
          scope,
          details(),
          action,
          sqlite && (pickFile || !editing?.sqliteFile),
        );
        if (!row || !alive.current) return;
        const item = row;
        setList((prev) =>
          [
            ...prev.filter((r) => r.scope !== item.scope || r.id !== item.id),
            item,
          ].sort((a, b) => a.name.localeCompare(b.name)),
        );
        setEditing(item);
        setName(item.name);
        setPickFile(false);
        if (remember) setPassword("");
        if (saveOnly) {
          setNotice("Connection saved.");
          return;
        }
      }
      const entered = password;
      setPassword("");
      if (row) await openSaved(row, entered, writable);
      else {
        const secret =
          identity && !sqlite
            ? await identityPassword(scope, identity)
            : entered;
        if (alive.current)
          await onOpen(
            profile,
            secret,
            sqlite ? "" : sshSession(route),
            writable,
          );
      }
    });
  }
  return (
    <div className="db-connections">
      <aside aria-label="Saved database connections" className="db-library">
        <div className="db-bar">
          <strong>Saved connections</strong>
          <button disabled={disabled} onClick={() => edit(null)}>
            New profile
          </button>
        </div>
        {list.map((row) => (
          <article key={JSON.stringify([row.scope, row.id])}>
            <strong>{row.name}</strong>
            <small>
              {engines[row.profile.engine]} ·{" "}
              {row.sqliteFile || row.profile.host} · {label(row.scope)}
            </small>
            <div className="db-bar">
              <button
                disabled={disabled}
                aria-label={"Open " + row.name}
                onClick={() => quickOpen(row)}
              >
                Open
              </button>
              <button
                disabled={disabled}
                aria-label={"Edit " + row.name}
                onClick={() => edit(row)}
              >
                Edit
              </button>
            </div>
          </article>
        ))}
      </aside>
      <form className="db-connect" onSubmit={submit}>
        <fieldset disabled={disabled}>
          <label>
            Profile name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Reporting"
            />
          </label>
          {selectedVaults.length > 1 && (
            <label>
              Vault
              <select
                value={scope}
                disabled={!!editing}
                onChange={(e) => {
                  setScope(e.target.value);
                  setIdentity("");
                }}
              >
                {selectedVaults.map((id) => (
                  <option value={JSON.stringify([id])} key={id}>
                    {label(JSON.stringify([id]))}
                  </option>
                ))}
                {editing && scope === vault && (
                  <option value={vault}>{label(vault)}</option>
                )}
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
                setRemember(false);
                setIdentity("");
              }}
            >
              {Object.entries(engines).map(([v, n]) => (
                <option value={v} key={v}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          {sqlite ? (
            <>
              {editing?.sqliteFile && (
                <>
                  <small>{editing.sqliteFile}</small>
                  <label className="db-inline">
                    <input
                      type="checkbox"
                      checked={pickFile}
                      onChange={(e) => setPickFile(e.target.checked)}
                    />
                    Choose another file
                  </label>
                </>
              )}
              <label className="db-inline">
                <input
                  type="checkbox"
                  checked={writable}
                  onChange={(e) => setWritable(e.target.checked)}
                />
                Allow changes to the selected file
              </label>
            </>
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
                  onChange={(e) =>
                    setProfile({ ...profile, user: e.target.value })
                  }
                />
              </label>

              <label>
                Password source
                <select
                  value={identity}
                  onChange={(e) => {
                    setIdentity(e.target.value);
                    setPassword("");
                    setRemember(false);
                    const selected = identities.find(
                      (i) => i.id === e.target.value,
                    );
                    if (selected && !profile.user)
                      setProfile({ ...profile, user: selected.username });
                  }}
                >
                  <option value="">Database password</option>
                  {identity && !identities.some((i) => i.id === identity) && (
                    <option value={identity}>Unavailable identity</option>
                  )}
                  {identities.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name} ({i.username})
                    </option>
                  ))}
                </select>
              </label>
              {!identity && (
                <>
                  <label>
                    Password
                    <input
                      type="password"
                      autoComplete="new-password"
                      ref={passwordField}
                      value={password}
                      placeholder={
                        editing?.hasPassword && remember
                          ? "Saved password · enter to replace"
                          : ""
                      }
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </label>
                  <label className="db-inline">
                    <input
                      type="checkbox"
                      checked={remember}
                      onChange={(e) => setRemember(e.target.checked)}
                    />
                    Save password in vault
                  </label>
                </>
              )}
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
                <select
                  value={route}
                  onChange={(e) => setRoute(e.target.value)}
                >
                  <option value="">Direct · verified TLS</option>
                  {routeUnavailable && (
                    <option value={route}>
                      Saved SSH host is disconnected
                    </option>
                  )}
                  {sessions
                    .filter(
                      (s, i) =>
                        s.connectionId &&
                        sessions.findIndex(
                          (other) => other.connectionId === s.connectionId,
                        ) === i,
                    )
                    .map((s) => (
                      <option key={s.id} value={s.connectionId}>
                        SSH · {s.connectionName}
                      </option>
                    ))}
                </select>
              </label>
            </>
          )}
          <div className="db-bar">
            <button
              className="db-primary"
              value="open"
              disabled={!sqlite && routeUnavailable}
            >
              {saveOnConnect
                ? "Save and connect"
                : sqlite && !editing
                  ? "Choose SQLite file…"
                  : "Connect"}
            </button>
            <button value="save">Save connection</button>
            {editing && (
              <button
                type="button"
                onClick={() => {
                  if (!confirmDelete) {
                    setConfirmDelete(true);
                    return;
                  }
                  void run(async () => {
                    const row = editing;
                    await removeConnection(row);
                    if (!alive.current) return;
                    setList((prev) =>
                      prev.filter(
                        (i) => i.scope !== row.scope || i.id !== row.id,
                      ),
                    );
                    edit(null);
                    setNotice("Connection removed.");
                  });
                }}
              >
                {confirmDelete ? "Confirm removal" : "Remove connection"}
              </button>
            )}
          </div>
        </fieldset>
        {notice && <p role="status">{notice}</p>}
      </form>
    </div>
  );
}
