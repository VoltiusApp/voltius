import i18n from "@/i18n";
import { decryptText, fromJSON, detectFormat, importedBundle } from "./formats";
import type { ImportOutcome } from "./formats";
import { connectionsFromCSV } from "./parsers/csv";
import { connectionsFromMobaXterm, extractMobaXtermBundle } from "./parsers/mobaxterm";
import { bundleFromTermius, extractTermiusBundle } from "./parsers/termius";
import { bundleFromZoc, extractZocBundle } from "./parsers/zoc";
import { bundleFromPutty, extractPuttyBundle } from "./parsers/putty";
import { bundleFromOpenssh, extractOpensshBundle } from "./parsers/openssh";
import { bundleFromSecureCrt, extractSecureCrtBundle } from "./parsers/securecrt";
import { bundleFromRdpFile } from "./parsers/rdpfile";
import { bundleFromFileZilla, extractFileZillaBundle } from "./parsers/filezilla";
import { bundleFromRemmina, extractRemminaBundle } from "./parsers/remmina";

export interface Importer {
  key: string;
  label: string;
  icon: string;
  /** i18n keys, translated where rendered. */
  subKey: string;
  fileAccept: string;
  hintKey?: string;
  /** Hint shown on Android, where autoExtract is unavailable. */
  mobileHintKey?: string;
  placeholderKey: string;
  parse(text: string, fileName?: string): ImportOutcome | Promise<ImportOutcome>;
  /** Optional: one-step extraction from a locally-installed source app. */
  autoExtract?(): Promise<ImportOutcome>;
  extractFromFolder?(dir: string): Promise<ImportOutcome>;
}

export const IMPORTERS: Importer[] = [
  {
    key: "voltius",
    label: "Voltius JSON",
    icon: "lucide:braces",
    subKey: "importExport.importers.voltius.sub",
    fileAccept: ".json",
    placeholderKey: "importExport.importers.voltius.placeholder",
    parse: fromJSON,
  },
  {
    key: "csv",
    label: "CSV",
    icon: "lucide:table-2",
    subKey: "importExport.importers.csv.sub",
    fileAccept: ".csv,.txt",
    placeholderKey: "importExport.importers.csv.placeholder",
    parse: (text) => importedBundle({ connections: connectionsFromCSV(text) }),
  },
  {
    key: "openssh",
    label: "OpenSSH",
    icon: "lucide:file-terminal",
    subKey: "importExport.importers.openssh.sub",
    fileAccept: "",
    hintKey: "importExport.importers.openssh.hint",
    mobileHintKey: "importExport.importers.openssh.hintMobile",
    placeholderKey: "importExport.importers.openssh.placeholder",
    parse: (text) => bundleFromOpenssh(text),
    autoExtract: extractOpensshBundle,
  },
  {
    key: "mobaxterm",
    label: "MobaXterm",
    icon: "custom:mobaxterm",
    subKey: "importExport.importers.mobaxterm.sub",
    fileAccept: ".ini,.mxtsessions,.mobaconf,.txt",
    hintKey: "importExport.importers.mobaxterm.hint",
    placeholderKey: "importExport.importers.mobaxterm.placeholder",
    parse: (text) => importedBundle({ connections: connectionsFromMobaXterm(text) }),
    autoExtract: extractMobaXtermBundle,
  },
  {
    key: "termius",
    label: "Termius",
    icon: "simple-icons:termius",
    subKey: "importExport.importers.termius.sub",
    fileAccept: ".json",
    hintKey: "importExport.importers.termius.hint",
    placeholderKey: "importExport.importers.termius.placeholder",
    parse: bundleFromTermius,
    autoExtract: extractTermiusBundle,
  },
  {
    key: "zoc",
    label: "ZOC Terminal",
    icon: "custom:zoc",
    subKey: "importExport.importers.zoc.sub",
    fileAccept: ".zhd,.txt",
    hintKey: "importExport.importers.zoc.hint",
    placeholderKey: "importExport.importers.zoc.placeholder",
    parse: bundleFromZoc,
    autoExtract: extractZocBundle,
  },
  {
    key: "putty",
    label: "PuTTY",
    icon: "custom:putty",
    subKey: "importExport.importers.putty.sub",
    fileAccept: ".reg,.txt",
    hintKey: "importExport.importers.putty.hint",
    placeholderKey: "importExport.importers.putty.placeholder",
    parse: bundleFromPutty,
    autoExtract: extractPuttyBundle,
  },
  {
    key: "securecrt",
    label: "SecureCRT",
    icon: "custom:securecrt",
    subKey: "importExport.importers.securecrt.sub",
    fileAccept: ".ini,.xml",
    hintKey: "importExport.importers.securecrt.hint",
    placeholderKey: "importExport.importers.securecrt.placeholder",
    parse: bundleFromSecureCrt,
    autoExtract: () => extractSecureCrtBundle(),
    extractFromFolder: extractSecureCrtBundle,
  },
  {
    key: "remmina",
    label: "Remmina",
    icon: "custom:remmina",
    subKey: "importExport.importers.remmina.sub",
    fileAccept: ".remmina",
    hintKey: "importExport.importers.remmina.hint",
    placeholderKey: "importExport.importers.remmina.placeholder",
    parse: (text) => bundleFromRemmina([{ text }]),
    autoExtract: () => extractRemminaBundle(),
    extractFromFolder: extractRemminaBundle,
  },
  {
    key: "filezilla",
    label: "FileZilla",
    icon: "simple-icons:filezilla",
    subKey: "importExport.importers.filezilla.sub",
    fileAccept: ".xml",
    hintKey: "importExport.importers.filezilla.hint",
    placeholderKey: "importExport.importers.filezilla.placeholder",
    parse: (text) => bundleFromFileZilla(text),
    autoExtract: extractFileZillaBundle,
  },
  {
    key: "rdpfile",
    label: "RDP file",
    icon: "custom:rdp",
    subKey: "importExport.importers.rdpfile.sub",
    fileAccept: ".rdp",
    hintKey: "importExport.importers.rdpfile.hint",
    placeholderKey: "importExport.importers.rdpfile.placeholder",
    parse: bundleFromRdpFile,
  },
];

export async function parseImport(text: string, fileName?: string): Promise<ImportOutcome> {
  const detected = detectFormat(text.trim());
  if (detected === "voltius-encrypted") {
    return { kind: "backup", unlock: async (password) => fromJSON(await decryptText(text, password)) };
  }
  const importer = IMPORTERS.find((i) => i.key === (detected === "json" ? "voltius" : detected));
  if (!importer) throw new Error(i18n.t("common.error.couldNotDetectFormat"));
  return importer.parse(text, fileName);
}
