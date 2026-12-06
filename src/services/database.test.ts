// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection, DatabaseSettings } from "@/types";

const vault = vi.hoisted(() => ({ getSecret: vi.fn(async (_key: string): Promise<string | null> => "KEY") }));
vi.mock("@/services/vault", () => vault);
vi.mock("@/services/sftpTarget", () => ({ prepareSshDial: vi.fn() }));

import { clientIdentity } from "./database";

const conn = { id: "h1" } as Connection;
const pg = (s: Partial<DatabaseSettings> = {}): DatabaseSettings => ({ engine: "postgres", client_cert_pem: "CERT", ...s });

describe("clientIdentity", () => {
  beforeEach(() => vault.getSecret.mockClear());

  it("sends the certificate with the key stored as the host's secret", async () => {
    expect(await clientIdentity(conn, pg())).toEqual({ clientCertPem: "CERT", clientKeyPem: "KEY" });
    expect(vault.getSecret).toHaveBeenCalledWith("key:h1");
  });

  it("prefers a key typed but not saved, and sends none once it was cleared", async () => {
    expect(await clientIdentity(conn, pg(), "TYPED")).toEqual({ clientCertPem: "CERT", clientKeyPem: "TYPED" });
    expect(await clientIdentity(conn, pg(), "")).toEqual({ clientCertPem: "CERT", clientKeyPem: undefined });
    expect(vault.getSecret).not.toHaveBeenCalled();
  });

  it("sends nothing without a certificate, with TLS off, or to an engine that cannot use one", async () => {
    expect(await clientIdentity(conn, pg({ client_cert_pem: undefined }))).toEqual({});
    expect(await clientIdentity(conn, pg({ tls_mode: "disable" }))).toEqual({});
    expect(await clientIdentity(conn, pg({ engine: "mssql" }))).toEqual({});
    expect(vault.getSecret).not.toHaveBeenCalled();
  });
});
