import { describe, expect, test, vi } from "vitest";

vi.mock("@/i18n", () => ({ default: { t: (k: string) => k } }));

import { connectionDisplayName } from "./connectionDisplayName";

describe("connectionDisplayName", () => {
  test("an unnamed socket host shows its path without a port", () => {
    const name = connectionDisplayName({ connection_type: "database", username: "root", host: "/run/mysqld/mysqld.sock", port: 3306, database: { engine: "mariadb" } });
    expect(name).toBe("root@/run/mysqld/mysqld.sock");
  });

  test("an unnamed TCP host keeps its port", () => {
    expect(connectionDisplayName({ username: "root", host: "db.internal", port: 3306 })).toBe("root@db.internal:3306");
  });

  test("an unnamed IPv6 host keeps its address and port apart", () => {
    expect(connectionDisplayName({ username: "bob", host: "2001:db8::1", port: 22 })).toBe("bob@[2001:db8::1]:22");
    expect(connectionDisplayName({ connection_type: "telnet", host: "2001:db8::1", port: 23 })).toBe("[2001:db8::1]:23");
  });

  test("an unnamed remote desktop host shows its address without a user", () => {
    expect(connectionDisplayName({ connection_type: "vnc", username: "admin", host: "10.0.0.9", port: 5900 })).toBe("10.0.0.9:5900");
    expect(connectionDisplayName({ connection_type: "vnc", name: "Lab", host: "10.0.0.9", port: 5900 })).toBe("Lab");
    expect(connectionDisplayName({ connection_type: "rdp", username: "alice", host: "win.corp", port: 3389 })).toBe("win.corp:3389");
  });
});
