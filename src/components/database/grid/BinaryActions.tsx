import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { userFacingReason as message } from "@/services/errorReason";
import { FileTooLargeError, pickBinaryFile, saveBinaryFile } from "./binaryFile";
import type { Notify } from "./useGridActions";

const BUTTON =
  "flex items-center gap-1.5 h-7 px-2.5 rounded-md text-xs font-medium border border-(--t-border) text-(--t-text-secondary) " +
  "hover:border-(--t-border-hover) hover:text-(--t-text-primary) disabled:opacity-40 disabled:cursor-not-allowed";

/** "Load file…" / "Save to file…" for a binary value. */
export function BinaryActions({ bytes, fileName, canLoad, onLoad, notify }: {
  bytes: Uint8Array | null;
  fileName: string;
  canLoad: boolean;
  onLoad: (bytes: Uint8Array) => void;
  notify: Notify;
}) {
  const { t } = useTranslation();
  const load = () => {
    pickBinaryFile().then(
      (loaded) => loaded && onLoad(loaded),
      (error: unknown) =>
        notify(
          error instanceof FileTooLargeError
            ? t("database.grid.editor.binary.tooLarge")
            : t("database.grid.editor.binary.readFailed", { message: message(error) }),
          "error",
        ),
    );
  };
  const save = () => {
    if (!bytes) return;
    saveBinaryFile(bytes, fileName).catch((error: unknown) =>
      notify(t("database.grid.editor.binary.saveFailed", { message: message(error) }), "error"),
    );
  };
  return (
    <div className="flex items-center gap-1.5">
      <button type="button" className={BUTTON} disabled={!canLoad} onClick={load} title={t("database.grid.editor.binary.tooLarge")}>
        <Icon icon="lucide:file-up" width={13} />
        {t("database.grid.editor.binary.load")}
      </button>
      <button type="button" className={BUTTON} disabled={!bytes?.length} onClick={save}>
        <Icon icon="lucide:file-down" width={13} />
        {t("database.grid.editor.binary.save")}
      </button>
    </div>
  );
}
