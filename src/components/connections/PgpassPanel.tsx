import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { AvatarTile } from "@/components/shared/AvatarTile";
import { EmptyState } from "@/components/shared/EmptyState";
import { HostRow } from "@/components/shared/HostRow";
import { FieldError } from "@/components/shared/fieldValidation";
import { dbPgpassEntries, dbPgpassPassword } from "@/services/pgpass";
import { describeError } from "@/services/backendErrors";
import { notifyError } from "@/utils/notifyError";
import { getConnectionIcon, getConnectionIconColor } from "@/utils/icons";
import { DATABASE_ENGINE } from "@/lib/database/engines";
import type { ParsedConnection } from "@/lib/database/connectionUrl";
import { pgpassConnection, pgpassLabel, type PgpassEntry, type PgpassFile } from "@/lib/database/pgpass";
import { DrillInPanel } from "./DatabaseFields";

const PG_ICON = DATABASE_ENGINE.postgres.icon;

export function PgpassPanel({ socketPath, onPick, onBack }: { socketPath?: string; onPick: (connection: ParsedConnection) => void; onBack: () => void }) {
  const { t } = useTranslation();
  const [file, setFile] = useState<PgpassFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    void dbPgpassEntries().then(setFile, (e) => setError(describeError(e, t)));
  }, [t]);

  const pick = (entry: PgpassEntry, index: number) => {
    setPicking(true);
    void dbPgpassPassword(index)
      .then((password) => onPick(pgpassConnection(entry, password, socketPath)))
      .catch((e) => notifyError(describeError(e, t)))
      .finally(() => setPicking(false));
  };

  return (
    <DrillInPanel icon="lucide:file-key" title={t("database.form.pgpassTitle")} hint={t("database.form.pgpassHint")} onBack={onBack}>
      {error ? (
        <FieldError show>{error}</FieldError>
      ) : !file ? (
        <Icon icon="lucide:loader-circle" width={16} className="animate-spin text-(--t-text-dim)" />
      ) : file.entries.length === 0 ? (
        <EmptyState
          size="section"
          icon="lucide:file-key"
          title={file.found ? t("database.form.pgpassEmpty") : t("database.form.pgpassMissing")}
          body={file.path}
        />
      ) : (
        <>
          <p className="text-xs font-mono truncate text-(--t-text-dim)" title={file.path}>{file.path}</p>
          <div className="-mx-2">
            {file.entries.map((entry, i) => {
              const { name, sub } = pgpassLabel(entry);
              return (
                <HostRow
                  key={i}
                  avatar={(
                    <AvatarTile
                      base={getConnectionIconColor(PG_ICON)}
                      icon={getConnectionIcon(PG_ICON)}
                      iconSize={14}
                      className="w-[1.867rem] h-[1.867rem] rounded-lg text-white"
                    />
                  )}
                  name={name}
                  sub={sub}
                  isSelected={false}
                  disabled={picking}
                  onClick={() => pick(entry, i)}
                />
              );
            })}
          </div>
        </>
      )}
    </DrillInPanel>
  );
}
