import { useEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { parseConnectionUrl, parsePgpass, type ParsedConnection } from "@/lib/database/connectionUrl";
import { formInputStyle } from "@/components/shared/Panel";
import { inputClass, SmallButton } from "./fields";
import { PgpassPicker } from "./PgpassPicker";

const MAX_PGPASS_BYTES = 64 * 1024;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** "Paste connection URL" field plus the .pgpass import. */
export function ImportRow({
  onApply,
  onError,
  urlRef,
  openPgpass,
}: {
  onApply: (parsed: ParsedConnection) => void;
  onError: (message: string) => void;
  urlRef: RefObject<HTMLInputElement | null>;
  /** Opens the .pgpass file picker once on mount. */
  openPgpass?: boolean;
}) {
  const { t } = useTranslation();
  const [url, setUrl] = useState("");
  const [entries, setEntries] = useState<ParsedConnection[] | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (openPgpass) fileRef.current?.click();
  }, [openPgpass]);

  function importUrl(text: string) {
    if (!text.trim()) return;
    try {
      onApply(parseConnectionUrl(text.trim()));
      setUrl("");
    } catch (e) {
      onError(t("database.connections.import.urlInvalid", { detail: message(e) }));
    }
  }

  async function readPgpass(file: File) {
    try {
      if (file.size > MAX_PGPASS_BYTES) throw new Error(t("database.connections.import.pgpassTooLarge"));
      const found = parsePgpass(await file.text());
      if (found.length === 0) throw new Error(t("database.connections.import.pgpassEmpty"));
      if (found.length === 1) onApply(found[0]);
      else setEntries(found);
    } catch (e) {
      onError(t("database.connections.import.pgpassFailed", { detail: message(e) }));
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex gap-1.5">
        <input
          ref={urlRef}
          value={url}
          aria-label={t("database.connections.import.url")}
          placeholder={t("database.connections.import.urlPlaceholder")}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          onChange={(e) => setUrl(e.target.value)}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text");
            if (pasted.includes("://") || pasted.startsWith("jdbc:")) {
              e.preventDefault();
              importUrl(pasted);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              importUrl(url);
            }
          }}
          className={`${inputClass} font-mono text-xs`}
          style={formInputStyle}
        />
        <SmallButton
          icon="lucide:clipboard-paste"
          label={t("database.connections.import.apply")}
          disabled={!url.trim()}
          onClick={() => importUrl(url)}
        />
      </div>
      <div>
        <SmallButton
          icon="lucide:file-key"
          label={t("database.connections.import.pgpass")}
          title={t("database.connections.import.pgpassTitle")}
          onClick={() => fileRef.current?.click()}
        />
        <input
          ref={fileRef}
          type="file"
          hidden
          aria-label={t("database.connections.import.pgpassFile")}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) void readPgpass(file);
          }}
        />
      </div>
      {entries && (
        <PgpassPicker
          entries={entries}
          onCancel={() => setEntries(null)}
          onChoose={(entry) => {
            setEntries(null);
            onApply(entry);
          }}
        />
      )}
    </div>
  );
}
