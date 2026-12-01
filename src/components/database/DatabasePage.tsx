import { useEffect, useRef, useState } from "react";
import {
  connect,
  disconnect,
  type DatabaseSession,
  type Profile,
} from "@/lib/database/client";
import { ConnectionForm } from "./ConnectionForm";
import type { SavedConnection } from "@/lib/database/profiles";
import { Worksheet } from "./Worksheet";
import "./database.css";

export default function DatabasePage({ vault }: { vault: string }) {
  const [sessions, setSessions] = useState<DatabaseSession[]>([]),
    [selected, setSelected] = useState("");
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const live = useRef(new Set<DatabaseSession>()),
    generation = useRef(0),
    connecting = useRef(false);
  useEffect(
    () => () => {
      generation.current++;
      for (const s of live.current) void disconnect(s).catch(() => undefined);
      live.current.clear();
    },
    [],
  );
  async function open(
    p: Profile,
    password: string,
    ssh: string,
    writable: boolean,
    saved?: SavedConnection,
  ) {
    if (connecting.current) return;
    const start = generation.current;
    connecting.current = true;
    setBusy(true);
    setError("");
    try {
      const s = await connect(p, password, ssh, writable, saved);
      if (!s) return;
      if (start !== generation.current) {
        await disconnect(s);
        return;
      }
      live.current.add(s);
      setSessions((list) => [...list, s]);
      setSelected(s.id);
    } catch (e) {
      if (start === generation.current) setError(String(e));
    } finally {
      connecting.current = false;
      if (start === generation.current) setBusy(false);
    }
  }
  async function close(s: DatabaseSession) {
    try {
      await disconnect(s);
    } catch (e) {
      setError(String(e));
    } finally {
      live.current.delete(s);
      setSessions((list) => list.filter((x) => x.id !== s.id));
      setSelected((current) => (current === s.id ? "" : current));
    }
  }
  return (
    <div className="db-page">
      {sessions.length > 0 && (
        <nav
          aria-label="Database sessions"
          className="db-bar db-tabs chrome-toolbar"
        >
          <button
            disabled={busy}
            aria-pressed={!selected}
            onClick={() => setSelected("")}
          >
            Databases
          </button>
          {sessions.map((s) => (
            <button
              aria-pressed={s.id === selected}
              disabled={busy}
              key={s.id}
              onClick={() => setSelected(s.id)}
            >
              {s.name}
            </button>
          ))}
        </nav>
      )}
      {error && <p role="alert">{error}</p>}
      {!selected && (
        <ConnectionForm
          vault={vault}
          busy={busy}
          onError={setError}
          onOpen={open}
        />
      )}
      {sessions.map((s) => (
        <div key={s.id} className="db-session" hidden={s.id !== selected}>
          <Worksheet session={s} close={() => void close(s)} />
        </div>
      ))}
    </div>
  );
}
