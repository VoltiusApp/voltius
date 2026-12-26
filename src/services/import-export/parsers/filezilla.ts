import { invoke } from "@/lib/invoke";
import { keyExportsOf } from "@/services/sshConfig/hostFields";
import { base64ToBytes } from "@/utils/base64";
import i18n from "@/i18n";
import { importedBundle, isFileZillaXml } from "../formats";
import type { ConnectionExport, ExportBundle } from "../formats";
import { folderTree } from "./common";
import { readOpensshFiles, type OpensshFiles } from "./openssh";

interface Site {
  path: string[];
  connection: ConnectionExport;
  keyFile?: string;
}

const LOGON = { anonymous: "0", key: "5" } as const;
const SFTP = "1";
// Protocol 0 is "TLS if the server has it": imported with TLS on, so a password never goes out in clear text unnoticed.
const FTP_SECURE = new Map([["0", true], ["4", true], ["6", false]]);

const ownText = (el: Element) =>
  Array.from(el.childNodes).filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? "").join("").trim();

const childText = (el: Element, tag: string) =>
  Array.from(el.children).find((c) => c.tagName === tag)?.textContent?.trim() || undefined;

function passwordOf(server: Element): string | undefined {
  const pass = Array.from(server.children).find((c) => c.tagName === "Pass");
  const value = pass?.textContent;
  if (!pass || !value) return undefined;
  const encoding = pass.getAttribute("encoding");
  if (!encoding) return value;
  return encoding === "base64" ? new TextDecoder().decode(base64ToBytes(value.trim())) : undefined;
}

function toSite(server: Element, path: string[]): Site | undefined {
  const host = childText(server, "Host");
  const protocol = childText(server, "Protocol") ?? "0";
  const ftpSecure = FTP_SECURE.get(protocol);
  if (!host || (protocol !== SFTP && ftpSecure === undefined)) return undefined;
  const logon = childText(server, "Logontype");
  const keyFile = protocol === SFTP && logon === LOGON.key ? childText(server, "Keyfile") : undefined;
  const password = passwordOf(server);
  const notes = childText(server, "Comments");
  return {
    path,
    keyFile,
    connection: {
      name: childText(server, "Name") || ownText(server) || host,
      host,
      port: Number(childText(server, "Port")) || (protocol === SFTP ? 22 : 21),
      username: logon === LOGON.anonymous ? "anonymous" : childText(server, "User") ?? "",
      auth_type: keyFile ? "key" : "password",
      tags: [],
      ...(protocol === SFTP ? { connection_type: "ssh" as const } : { connection_type: "ftp" as const, ftp_secure: ftpSecure }),
      ...(password && { password }),
      ...(notes && { notes }),
    },
  };
}

const sitesIn = (parent: Element, path: string[]): Site[] =>
  Array.from(parent.children).flatMap((el) => {
    if (el.tagName === "Folder") return sitesIn(el, [...path, ownText(el)].filter(Boolean));
    return el.tagName === "Server" ? toSite(el, path) ?? [] : [];
  });

function sitesOf(text: string): Site[] {
  const xml = text.trim();
  const root = isFileZillaXml(xml) ? new DOMParser().parseFromString(xml, "application/xml").documentElement : undefined;
  if (root?.tagName !== "FileZilla3") throw new Error(i18n.t("common.error.couldNotDetectFormat"));
  return Array.from(root.children).filter((el) => el.tagName === "Servers").flatMap((el) => sitesIn(el, []));
}

const keyFilesOf = (sites: Site[]) => [...new Set(sites.flatMap((s) => s.keyFile ?? []))];

export function bundleFromFileZilla(text: string, files?: OpensshFiles): ExportBundle {
  const sites = sitesOf(text);
  const { folders, folderEid } = folderTree("ff");
  const { keys, keyRefs, eidOf } = keyExportsOf(keyFilesOf(sites), files);
  const connections = sites.map(({ connection, path, keyFile }) => ({
    ...connection,
    _folder_eid: folderEid(path),
    ...(keyFile && { _key_eid: eidOf(keyFile) }),
  }));
  return importedBundle({ folders, connections, keys, keyRefs });
}

export async function extractFileZillaBundle(): Promise<ExportBundle> {
  const text = await invoke<string>("filezilla_sites");
  const keyFiles = keyFilesOf(sitesOf(text));
  return bundleFromFileZilla(text, keyFiles.length ? await readOpensshFiles(keyFiles) : undefined);
}
