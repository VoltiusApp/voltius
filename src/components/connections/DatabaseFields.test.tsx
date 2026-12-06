// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: { example?: string }) => (o?.example ? `${k} ${o.example}` : k) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });

import { DatabaseRouteField, DatabaseSocketField, nextSocketHost, socketCapable, SOCKET_DEFAULT_PATH } from "./DatabaseFields";

afterEach(() => cleanup());

describe("unix socket fields", () => {
  test("socket field shows the path and the hint", () => {
    render(<DatabaseSocketField engine="mariadb" path="/run/mysqld/mysqld.sock" onChange={() => {}} hasJumpHost />);
    expect((document.querySelector("[data-database-socket]") as HTMLInputElement).value).toBe("/run/mysqld/mysqld.sock");
    expect(screen.getByText("database.form.socketHint")).toBeTruthy();
    expect(screen.queryByText("database.form.socketNeedsJumpHost")).toBeNull();
  });

  test("a PostgreSQL socket explains peer authentication instead of unix_socket", () => {
    render(<DatabaseSocketField engine="postgres" path="/var/run/postgresql" onChange={() => {}} hasJumpHost />);
    expect(screen.getByText("database.form.socketHintPostgres")).toBeTruthy();
    expect(screen.queryByText("database.form.socketHint")).toBeNull();
  });

  test("the invalid path message gives an example for the engine", () => {
    render(<DatabaseSocketField engine="postgres" path="var/run/postgresql" onChange={() => {}} hasJumpHost />);
    expect(screen.getByText("database.form.socketPathInvalid /var/run/postgresql")).toBeTruthy();
    cleanup();
    render(<DatabaseSocketField engine="mariadb" path="run/mysqld.sock" onChange={() => {}} hasJumpHost />);
    expect(screen.getByText("database.form.socketPathInvalid /run/mysqld/mysqld.sock")).toBeTruthy();
  });

  test("socket field warns without a jump host", () => {
    render(<DatabaseSocketField engine="mariadb" path="/run/mysqld/mysqld.sock" onChange={() => {}} hasJumpHost={false} />);
    expect(screen.getByText("database.form.socketNeedsJumpHost")).toBeTruthy();
  });

  test("route field switches between TCP and the socket", () => {
    const onChange = vi.fn();
    render(<DatabaseRouteField socket={false} onChange={onChange} />);
    fireEvent.click(screen.getByText("database.form.routeSocket"));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  test("socketCapable covers the engines with a local socket", () => {
    expect(["mysql", "mariadb", "postgres"].every((e) => socketCapable(e as never))).toBe(true);
    expect(socketCapable("mssql")).toBe(false);
    expect(socketCapable("sqlite")).toBe(false);
  });

  test("socket_default_follows_the_engine_unless_edited", () => {
    expect(nextSocketHost(SOCKET_DEFAULT_PATH.mariadb!, "mariadb", "postgres")).toBe("/var/run/postgresql/.s.PGSQL.5432");
    expect(nextSocketHost("/srv/db.sock", "mariadb", "postgres")).toBe("/srv/db.sock");
    expect(nextSocketHost(SOCKET_DEFAULT_PATH.mariadb!, "mariadb", "mssql")).toBe("");
  });
});
