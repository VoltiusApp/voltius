// @vitest-environment jsdom
import { test, expect } from "vitest";
import type { Connection } from "@/types";
import { matchesSearch } from "./connectionFilter";

const host = (name: string, extra: Partial<Connection> = {}): Connection =>
  ({ id: name, name, host: `${name}.lan`, port: 22, username: "u", ...extra }) as Connection;

const ssh = host("box");
const ftp = host("files", { connection_type: "ftp", ftp_secure: true });
const pg = host("orders", { connection_type: "database", database: { engine: "postgres" } as Connection["database"] });
const mssql = host("erp", { connection_type: "database", database: { engine: "mssql" } as Connection["database"] });

const names = (q: string) => [ssh, ftp, pg, mssql].filter((c) => matchesSearch(c, q)).map((c) => c.name);

test("the host search also matches the start of a word of the host's type", () => {
  expect(names("ssh")).toEqual(["box"]);
  expect(names("ftps")).toEqual(["files"]);
  expect(names("database")).toEqual(["orders", "erp"]);
  expect(names("DB")).toEqual(["orders", "erp"]);
  expect(names("postgres")).toEqual(["orders"]);
  expect(names("sql")).toEqual(["erp"]);
  expect(names("server")).toEqual(["erp"]);
});

test("type words only match from their start and need two letters", () => {
  expect(names("base")).toEqual([]);
  expect(names("s")).toEqual(["files", "orders"]);
  expect(names("orders")).toEqual(["orders"]);
});
