import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  PanelShell,
  PanelHeader,
  FormSection,
} from "@/components/shared/Panel";
import { SidePanelLayout } from "@/components/shared/SidePanelLayout";
import { DatabaseList, databaseKey, engines } from "./DatabaseList";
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
    [list, setList] = useState<SavedConnection[] | null>(null),
    [editing, setEditing] = useState<SavedConnection | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const [search, setSearch] = useState("");
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const library = useRef<HTMLDivElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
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
  const tlsPasswordRequired =
    !!editing?.hasPassword &&
    remember &&
    !!profile.disableTls !== !!editing.profile.disableTls;
  const routeUnavailable =
    !!route && !sessions.some((s) => s.connectionId === route);
  const disabled = busy || working;
  useEffect(() => {
    let active = true;
    alive.current = true;
    setList(null);
    setFailed(false);
    void listConnections(vault)
      .then((items) => {
        if (active) setList(items);
      })
      .catch((e) => {
        if (active) {
          setFailed(true);
          onError(String(e));
        }
      });
    return () => {
      active = false;
      alive.current = false;
    };
  }, [vault, onError, reload]);
  function resetForm(row: SavedConnection | null) {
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
  function edit(row: SavedConnection | null, prompt = false) {
    if (disabled) return;
    resetForm(row);
    setSelected(row ? databaseKey(row) : "");
    setPanelOpen(true);
    requestAnimationFrame(() =>
      (prompt ? passwordField : nameField).current?.focus(),
    );
  }
  function closePanel(focusKey = selected) {
    resetForm(null);
    setPanelOpen(false);
    requestAnimationFrame(() => {
      const area = library.current;
      const button = Array.from(
        area?.querySelectorAll<HTMLButtonElement>("[data-db-open]") ?? [],
      ).find((el) => el.dataset.dbOpen === focusKey);
      (
        button ?? area?.querySelector<HTMLButtonElement>("[data-db-new]")
      )?.focus();
    });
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
    if (disabled) return;
    setSelected(databaseKey(row));
    if (
      row.profile.engine !== "sqlite" &&
      !row.identityId &&
      !row.hasPassword
    ) {
      edit(row, true);
      setNotice("Enter the database password to connect.");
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
            ...(prev ?? []).filter(
              (r) => r.scope !== item.scope || r.id !== item.id,
            ),
            item,
          ].sort((a, b) => a.name.localeCompare(b.name)),
        );
        setEditing(item);
        setName(item.name);
        setPickFile(false);
        if (remember) setPassword("");
        if (saveOnly) {
          const key = databaseKey(item);
          setSelected(key);
          setSearch("");
          closePanel(key);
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
    <div className="db-library-shell" ref={library}>
      <SidePanelLayout
        panelOpen={panelOpen}
        panelWidth={348}
        className={`chrome-canvas db-library-layout${panelOpen ? " db-panel-open" : ""}`}
        panel={
          panelOpen && (
            <PanelShell>
              <PanelHeader
                icon="lucide:database"
                title={editing ? "Edit Database" : "New Database"}
                onClose={() => {
                  if (!disabled) closePanel();
                }}
              />
              <form
                aria-label="Database connection"
                className="db-connect"
                onSubmit={submit}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && !disabled) {
                    e.stopPropagation();
                    closePanel();
                  }
                }}
              >
                <fieldset disabled={disabled} className="db-fields">
                  <FormSection label="Connection">
                    <label>
                      Profile name
                      <input
                        ref={nameField}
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
                          setProfile({
                            ...profile,
                            engine,
                            port: ports[engine],
                          });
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
                  </FormSection>
                  {sqlite ? (
                    <FormSection label="Database file">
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
                    </FormSection>
                  ) : (
                    <>
                      <FormSection label="Server settings">
                        <label>
                          Connection route
                          <select
                            value={route}
                            onChange={(e) => {
                              setRoute(e.target.value);
                              if (!e.target.value)
                                setProfile({
                                  ...profile,
                                  tlsServerName: undefined,
                                });
                            }}
                          >
                            <option value="">Direct</option>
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
                                    (other) =>
                                      other.connectionId === s.connectionId,
                                  ) === i,
                              )
                              .map((s) => (
                                <option key={s.id} value={s.connectionId}>
                                  SSH · {s.connectionName}
                                </option>
                              ))}
                          </select>
                        </label>
                        {route && (
                          <p className="text-xs text-(--t-text-secondary)">
                            Enter the database address and port as seen by this
                            SSH host.
                          </p>
                        )}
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
                                setProfile({
                                  ...profile,
                                  port: Number(e.target.value),
                                })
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
                              setProfile({
                                ...profile,
                                database: e.target.value,
                              })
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
                      </FormSection>
                      <FormSection label="Credentials">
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
                                setProfile({
                                  ...profile,
                                  user: selected.username,
                                });
                            }}
                          >
                            <option value="">Database password</option>
                            {identity &&
                              !identities.some((i) => i.id === identity) && (
                                <option value={identity}>
                                  Unavailable identity
                                </option>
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
                                required={tlsPasswordRequired}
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
                      </FormSection>
                      <FormSection label="Transport">
                        <label>
                          TLS mode
                          <select
                            value={
                              profile.disableTls ? "disable" : "verify-full"
                            }
                            onChange={(e) =>
                              setProfile({
                                ...profile,
                                disableTls: e.target.value === "disable",
                              })
                            }
                          >
                            <option value="verify-full">
                              Verify certificate and host
                            </option>
                            <option value="disable">No TLS</option>
                          </select>
                        </label>
                        {tlsPasswordRequired && !password && (
                          <p className="text-xs text-(--t-text-secondary)">
                            Re-enter the saved database password in Credentials
                            to change this profile’s TLS mode.
                          </p>
                        )}
                        {profile.disableTls ? (
                          <p className="text-xs text-(--t-text-secondary)">
                            {route
                              ? "SSH encrypts traffic up to the SSH host. The database connection from there may be unencrypted."
                              : "Database traffic may travel unencrypted over this connection."}
                            {profile.engine === "sqlserver" &&
                              " SQL Server can require encryption."}
                          </p>
                        ) : (
                          <>
                            {route && (
                              <label>
                                TLS server name (optional)
                                <input
                                  value={profile.tlsServerName ?? ""}
                                  maxLength={253}
                                  placeholder="DNS name on the database certificate"
                                  onChange={(e) =>
                                    setProfile({
                                      ...profile,
                                      tlsServerName:
                                        e.target.value || undefined,
                                    })
                                  }
                                />
                              </label>
                            )}
                            <label>
                              Trusted CA or server certificate (optional PEM)
                              <input
                                type="file"
                                accept=".pem,.crt,.cer"
                                onChange={(e) => {
                                  const input = e.currentTarget;
                                  const f = input.files?.[0];
                                  if (!f) return;
                                  void run(async () => {
                                    if (f.size > 128 * 1024)
                                      throw Error(
                                        "Certificate file exceeds 128 KiB",
                                      );
                                    const pem = await f.text();
                                    if (!alive.current || !input.isConnected)
                                      return;
                                    if (
                                      !pem.includes(
                                        "-----BEGIN CERTIFICATE-----",
                                      ) ||
                                      pem.includes("PRIVATE KEY")
                                    )
                                      throw Error(
                                        "Choose a public PEM certificate",
                                      );
                                    setProfile((p) => ({ ...p, caPem: pem }));
                                  });
                                }}
                              />
                            </label>
                            {profile.caPem && (
                              <button
                                type="button"
                                onClick={() =>
                                  setProfile({ ...profile, caPem: undefined })
                                }
                              >
                                Remove custom trust certificate
                              </button>
                            )}
                          </>
                        )}
                      </FormSection>
                    </>
                  )}
                </fieldset>
                <fieldset disabled={disabled} className="db-form-footer">
                  {notice && (
                    <p
                      role="status"
                      className="mb-2 text-xs text-(--t-text-secondary)"
                    >
                      {notice}
                    </p>
                  )}
                  <div className="db-bar">
                    <button className="btn btn-primary" value="save">
                      Save connection
                    </button>
                    <button
                      className="btn btn-secondary"
                      value="open"
                      disabled={!sqlite && routeUnavailable}
                    >
                      {saveOnConnect
                        ? "Save and connect"
                        : sqlite && !editing
                          ? "Choose SQLite file…"
                          : "Connect"}
                    </button>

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
                              (prev ?? []).filter(
                                (i) => i.scope !== row.scope || i.id !== row.id,
                              ),
                            );
                            setSelected("");
                            closePanel("");
                            setNotice("Connection removed.");
                          });
                        }}
                      >
                        {confirmDelete
                          ? "Confirm removal"
                          : "Remove connection"}
                      </button>
                    )}
                  </div>
                </fieldset>
              </form>
            </PanelShell>
          )
        }
      >
        <DatabaseList
          rows={list}
          editing={panelOpen ? editing : null}
          selected={selected}
          select={setSelected}
          scopeName={label}
          busy={disabled}
          search={search}
          onSearch={setSearch}
          onNew={() => edit(null)}
          onEdit={edit}
          onOpen={quickOpen}
          notice={panelOpen ? "" : notice}
          failed={failed}
          onRetry={() => {
            onError("");
            setReload((value) => value + 1);
          }}
        />
      </SidePanelLayout>
    </div>
  );
}
