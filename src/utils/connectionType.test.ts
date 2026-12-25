import { describe, it, expect } from "vitest";
import {
  DESKTOP_DEFAULT_PORT, databasePreview, databaseSubtitle, desktopProtocol, desktopSettings, hasFileBrowser, hostAndPort, isDatabaseProtocol, isDesktopProtocol, isFileOnlyProtocol, isLocalProtocol, isRawTerminalProtocol, isSupportedConnectionType, isWebProtocol, openIcon, opensOwnPane, opensTerminal, parseWebdavUrl, probesReachability, protocolLabel, webUrl,
} from "./connectionType";
import type { ConnectionType } from "@/types";

describe("a host type from a newer version", () => {
  const spice = { connection_type: "spice" as ConnectionType };

  it("is not supported, opens no terminal and has no file browser", () => {
    expect(isSupportedConnectionType(spice)).toBe(false);
    expect(opensTerminal(spice)).toBe(false);
    expect(hasFileBrowser(spice)).toBe(false);
    expect(isDesktopProtocol(spice)).toBe(false);
  });

  it("is labelled with its own name, not SSH", () => {
    expect(protocolLabel(spice)).toBe("SPICE");
  });

  it("leaves every known type and a missing one supported", () => {
    for (const connection_type of ["ssh", "serial", "ftp", "webdav", "web", "database", "vnc", "rdp", "telnet", "local", undefined] as const) {
      expect(isSupportedConnectionType({ connection_type })).toBe(true);
    }
    expect(isSupportedConnectionType({ connection_type: "toString" as ConnectionType })).toBe(false);
  });
});

describe("telnet hosts", () => {
  const telnet = { connection_type: "telnet" } as const;

  it("open a terminal but carry no shell: no file browser, and grouped with serial", () => {
    expect(opensTerminal(telnet)).toBe(true);
    expect(hasFileBrowser(telnet)).toBe(false);
    expect(isRawTerminalProtocol(telnet)).toBe(true);
    expect(isRawTerminalProtocol({ connection_type: "serial" })).toBe(true);
    expect(isRawTerminalProtocol({ connection_type: "ssh" })).toBe(false);
  });

  it("are labelled TELNET", () => {
    expect(protocolLabel(telnet)).toBe("TELNET");
  });
});

describe("local terminal hosts", () => {
  const local = { connection_type: "local" } as const;

  it("open a terminal, have no reachability probe and no saved file browser", () => {
    expect(isLocalProtocol(local)).toBe(true);
    expect(isLocalProtocol({ connection_type: "ssh" })).toBe(false);
    expect(opensTerminal(local)).toBe(true);
    expect(probesReachability(local)).toBe(false);
    expect(hasFileBrowser(local)).toBe(false);
    expect(openIcon(local)).toBe("lucide:terminal");
  });

  it("are labelled LOCAL", () => {
    expect(protocolLabel(local)).toBe("LOCAL");
  });
});

describe("isFileOnlyProtocol", () => {
  it("is true for FTP and WebDAV only", () => {
    expect(isFileOnlyProtocol({ connection_type: "ftp" })).toBe(true);
    expect(isFileOnlyProtocol({ connection_type: "webdav" })).toBe(true);
    expect(isFileOnlyProtocol({ connection_type: "ssh" })).toBe(false);
    expect(isFileOnlyProtocol({ connection_type: "serial" })).toBe(false);
    expect(isFileOnlyProtocol({})).toBe(false);
  });
});

describe("protocolLabel", () => {
  it("names each protocol", () => {
    expect(protocolLabel({ connection_type: "ftp", ftp_secure: true })).toBe("FTPS");
    expect(protocolLabel({ connection_type: "ftp" })).toBe("FTP");
    expect(protocolLabel({ connection_type: "webdav" })).toBe("WebDAV");
    expect(protocolLabel({ connection_type: "serial" })).toBe("SERIAL");
    expect(protocolLabel({ connection_type: "web", web_secure: true })).toBe("HTTPS");
    expect(protocolLabel({ connection_type: "web" })).toBe("HTTP");
    expect(protocolLabel({})).toBe("SSH");
  });

  it("names a database host by its engine's short label", () => {
    expect(protocolLabel({ connection_type: "database", database: { engine: "postgres" } })).toBe("PG");
    expect(protocolLabel({ connection_type: "database", database: { engine: "mariadb" } })).toBe("MariaDB");
    expect(protocolLabel({ connection_type: "database", database: { engine: "mssql" } })).toBe("MSSQL");
    expect(protocolLabel({ connection_type: "database" })).toBe("DB");
  });
});

describe("database hosts", () => {
  it("are recognised by their type only", () => {
    expect(isDatabaseProtocol({ connection_type: "database" })).toBe(true);
    expect(isDatabaseProtocol({ connection_type: "ssh" })).toBe(false);
    expect(isDatabaseProtocol({})).toBe(false);
  });

  it("open no terminal and no file browser", () => {
    expect(opensTerminal({ connection_type: "database" })).toBe(false);
    expect(hasFileBrowser({ connection_type: "database" })).toBe(false);
    expect(opensTerminal({ connection_type: "ssh" })).toBe(true);
    expect(opensTerminal({})).toBe(true);
    expect(opensTerminal({ connection_type: "web" })).toBe(false);
    expect(opensTerminal({ connection_type: "ftp" })).toBe(false);
    expect(hasFileBrowser({ connection_type: "ftp" })).toBe(true);
    expect(hasFileBrowser({ connection_type: "web" })).toBe(false);
  });
});

describe.each([
  ["vnc", "VNC", 5900],
  ["rdp", "RDP", 3389],
] as const)("%s hosts", (connection_type, label, port) => {
  it("are recognised by their type only and labelled by protocol", () => {
    expect(isDesktopProtocol({ connection_type })).toBe(true);
    expect(desktopProtocol({ connection_type })).toBe(connection_type);
    expect(protocolLabel({ connection_type })).toBe(label);
    expect(DESKTOP_DEFAULT_PORT[connection_type]).toBe(port);
  });

  it("open their own pane: no terminal and no file browser", () => {
    expect(opensOwnPane({ connection_type })).toBe(true);
    expect(opensTerminal({ connection_type })).toBe(false);
    expect(hasFileBrowser({ connection_type })).toBe(false);
    expect(isFileOnlyProtocol({ connection_type })).toBe(false);
    expect(openIcon({ connection_type })).toBe("lucide:monitor");
  });
});

describe("desktopProtocol", () => {
  it("is null for every other type", () => {
    for (const connection_type of ["ssh", "serial", "ftp", "webdav", "web", "database", "spice", "toString", undefined]) {
      expect(desktopProtocol({ connection_type })).toBeNull();
      expect(isDesktopProtocol({ connection_type })).toBe(false);
    }
  });
});

describe("desktopSettings", () => {
  it("reads each desktop type's own settings field", () => {
    const vnc = { view_only: true };
    const rdp = { domain: "CORP", view_only: false };
    expect(desktopSettings({ connection_type: "vnc", vnc, rdp })).toBe(vnc);
    expect(desktopSettings({ connection_type: "rdp", vnc, rdp })).toBe(rdp);
    expect(desktopSettings({ connection_type: "rdp", vnc })).toBeUndefined();
  });
});

describe("opensOwnPane", () => {
  it("is true for web, database and remote desktop hosts only", () => {
    for (const connection_type of ["web", "database", "vnc", "rdp"] as const) expect(opensOwnPane({ connection_type })).toBe(true);
    for (const connection_type of ["ssh", "serial", "ftp", "webdav", undefined] as const) expect(opensOwnPane({ connection_type })).toBe(false);
  });
});

describe("openIcon", () => {
  it("shows what opening the host gives", () => {
    expect(openIcon({ connection_type: "ftp" })).toBe("lucide:folder-open");
    expect(openIcon({ connection_type: "web" })).toBe("lucide:globe");
    expect(openIcon({ connection_type: "database" })).toBe("lucide:database");
    expect(openIcon({ connection_type: "vnc" })).toBe("lucide:monitor");
    expect(openIcon({ connection_type: "ssh" })).toBe("lucide:terminal");
    expect(openIcon({})).toBe("lucide:terminal");
  });
});

describe("parseWebdavUrl", () => {
  it("derives host and port and adds the trailing slash", () => {
    expect(parseWebdavUrl(" https://cloud.example.com/remote.php/dav/files/me ")).toEqual({
      url: "https://cloud.example.com/remote.php/dav/files/me/", host: "cloud.example.com", port: 443, secure: true,
    });
    expect(parseWebdavUrl("http://nas.local:5005/dav/")).toEqual({
      url: "http://nas.local:5005/dav/", host: "nas.local", port: 5005, secure: false,
    });
    expect(parseWebdavUrl("http://nas.local")?.port).toBe(80);
    expect(parseWebdavUrl("https://[::1]:8443/")?.host).toBe("::1");
  });

  it("rejects what the backend would reject", () => {
    for (const raw of ["", "nas.local/dav", "ftp://h/", "https://u:p@h/", "https://h/?x=1", "https://h/#f", "https://h/?", "https://h/#"]) {
      expect(parseWebdavUrl(raw), raw).toBeNull();
    }
  });
});

describe("isWebProtocol", () => {
  it("is true for web hosts only, which are not file-only", () => {
    expect(isWebProtocol({ connection_type: "web" })).toBe(true);
    expect(isWebProtocol({ connection_type: "webdav" })).toBe(false);
    expect(isWebProtocol({ connection_type: "ssh" })).toBe(false);
    expect(isWebProtocol({})).toBe(false);
    expect(isFileOnlyProtocol({ connection_type: "web" })).toBe(false);
  });
});

describe("hostAndPort", () => {
  it("puts an IPv6 address in brackets, so the port can be told apart from it", () => {
    expect(hostAndPort({ host: "2001:db8::1", port: 22 })).toBe("[2001:db8::1]:22");
    expect(hostAndPort({ host: "[2001:db8::1]", port: 22 })).toBe("[2001:db8::1]:22");
    expect(hostAndPort({ host: "fe80::1%eth0", port: 22 })).toBe("[fe80::1%eth0]:22");
  });

  it("leaves names, IPv4 addresses and socket paths as they are", () => {
    expect(hostAndPort({ host: "web-01", port: 22 })).toBe("web-01:22");
    expect(hostAndPort({ host: "10.0.0.9", port: 2222 })).toBe("10.0.0.9:2222");
    expect(hostAndPort({ host: "/cloudsql/project:region:db", port: 5432 })).toBe("/cloudsql/project:region:db:5432");
    expect(hostAndPort({})).toBe(":");
  });
});

describe("webUrl", () => {
  it("builds the URL a web host opens, dropping the scheme's default port", () => {
    expect(webUrl({ host: "192.168.1.3", port: 8006, web_secure: true })).toBe("https://192.168.1.3:8006/");
    expect(webUrl({ host: "example.com", port: 443, web_secure: true })).toBe("https://example.com/");
    expect(webUrl({ host: "example.com", port: 80 })).toBe("http://example.com/");
    expect(webUrl({ host: "example.com", port: 443 })).toBe("http://example.com:443/");
  });

  it("brackets a bare IPv6 literal", () => {
    expect(webUrl({ host: "fd00::1", port: 8443, web_secure: true })).toBe("https://[fd00::1]:8443/");
    expect(webUrl({ host: "[fd00::1]", port: 8443, web_secure: true })).toBe("https://[fd00::1]:8443/");
  });
});

describe("database host summaries", () => {
  it("preview the database at its host, or a SQLite file by name", () => {
    expect(databasePreview({ host: "db-main.internal", database: { engine: "postgres", database: "orders" } })).toEqual({ user: "orders", target: "db-main.internal" });
    expect(databasePreview({ host: "sql01", database: { engine: "mssql" } })).toEqual({ user: "", target: "sql01" });
    expect(databasePreview({ host: "", database: { engine: "sqlite", sqlite_path: "~/projects/shop/cache.db" } })).toEqual({ user: "", target: "cache.db" });
    expect(databasePreview({ host: "", database: { engine: "sqlite", sqlite_path: "C:\\data\\app.db" } })).toEqual({ user: "", target: "app.db" });
  });

  it("subtitle the engine with the database, the SQLite path, or the host", () => {
    expect(databaseSubtitle({ host: "db-main.internal", database: { engine: "postgres", database: "orders" } })).toBe("PostgreSQL · orders");
    expect(databaseSubtitle({ host: "sql01.corp.lan", database: { engine: "mssql" } })).toBe("SQL Server · sql01.corp.lan");
    expect(databaseSubtitle({ host: "", database: { engine: "sqlite", sqlite_path: "~/projects/shop/cache.db" } })).toBe("SQLite · ~/projects/shop/cache.db");
    expect(databaseSubtitle({ host: "h" })).toBe("h");
  });
});
