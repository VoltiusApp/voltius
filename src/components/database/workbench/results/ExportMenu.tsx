// Export dropdown for result grids and table tabs: every export format to a
// file, clipboard copies, and (for table tabs) a streaming whole-table export.
import { useTranslation } from "react-i18next";
import type { ContextMenuItem } from "@/components/shared/ContextMenu";
import { clipboardText, exportFormats, extensionFor, serialize } from "@/lib/database/exporters";
import { chooseTableExportPath, exportTableTo, saveExport } from "@/lib/database/files";
import type { ExportFormat, ExportInput } from "@/lib/database/types";
import { writeClipboard } from "@/utils/clipboard";
import { track } from "../sessionActions";
import { MenuButton } from "./MenuButton";
import { notify } from "./notify";

type ClipboardFormat = "tsv" | "csv" | "json" | "sql" | "markdown";
const CLIPBOARD_FORMATS: readonly ClipboardFormat[] = ["tsv", "csv", "json", "sql", "markdown"];
const TABLE_FORMATS = ["csv", "ndjson"] as const;

export interface ExportMenuProps {
  input: () => ExportInput;
  /** File name without extension. */
  fileName: string;
  disabled?: boolean;
  /** Whole-table streaming export. */
  table?: { sessionId: string; schema: string; name: string };
}

const FORMAT_ICON: Partial<Record<ExportFormat, string>> = {
  xlsx: "lucide:file-spreadsheet",
  json: "lucide:braces",
  ndjson: "lucide:braces",
  sql: "lucide:database",
  html: "lucide:code",
  markdown: "lucide:file-text",
};

export function ExportMenu({ input, fileName, disabled, table }: ExportMenuProps) {
  const { t } = useTranslation();
  const formatName = (format: string) => t("database.results.export.formats." + format);

  async function toFile(format: ExportFormat) {
    try {
      const data = input();
      const saved = await saveExport(format, serialize(format, data), fileName + "." + extensionFor(format));
      if (!saved) return;
      notify(t("database.results.export.saved", { count: data.rows.length, format: formatName(format) }));
    } catch (error) {
      notify(t("database.results.export.failed", { error: String(error) }), "error");
    }
  }

  async function toClipboard(format: ClipboardFormat) {
    try {
      const data = input();
      await writeClipboard(clipboardText(format, data));
      notify(t("database.results.export.copied", { count: data.rows.length, format: formatName(format) }));
    } catch (error) {
      notify(t("database.results.export.failed", { error: String(error) }), "error");
    }
  }

  async function wholeTable(format: (typeof TABLE_FORMATS)[number]) {
    if (!table) return;
    try {
      // Pick the file first so the session queue is not held while the dialog is open.
      const path = await chooseTableExportPath(format, table.name + "." + format);
      if (!path) return;
      const count = await track(
        { id: table.sessionId },
        t("database.results.export.tableLabel", { table: table.name }),
        () => exportTableTo(table.sessionId, table.schema, table.name, path, format),
        (rows) => rows,
      );
      notify(t("database.results.export.saved", { count, format: formatName(format) }));
    } catch (error) {
      notify(t("database.results.export.failed", { error: String(error) }), "error");
    }
  }

  const items: ContextMenuItem[] = [
    ...exportFormats.map((format) => ({
      label: t("database.results.export.toFile", { format: formatName(format) }),
      icon: FORMAT_ICON[format] ?? "lucide:file-down",
      onClick: () => void toFile(format),
    })),
    ...CLIPBOARD_FORMATS.map((format, i) => ({
      label: t("database.results.export.copyAs", { format: formatName(format) }),
      icon: "lucide:clipboard-copy",
      divider: i === 0,
      onClick: () => void toClipboard(format),
    })),
    ...(table
      ? TABLE_FORMATS.map((format, i) => ({
          label: t("database.results.export.wholeTable", { format: formatName(format) }),
          icon: "lucide:table-2",
          divider: i === 0,
          onClick: () => void wholeTable(format),
        }))
      : []),
  ];

  return (
    <MenuButton
      icon="lucide:download"
      label={t("database.results.export.button")}
      text={t("database.results.export.short")}
      disabled={disabled}
      items={items}
    />
  );
}
