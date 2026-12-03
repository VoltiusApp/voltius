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
});
