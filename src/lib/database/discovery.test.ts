import { describe, expect, test } from "vitest";
import {
  classifyDockerFailure,
  classifyImage,
  discoveryCommand,
  duplicateIds,
  failureDetail,
  guessEnvironment,
  imageRepository,
  parseInspect,
} from "./discovery.ts";

interface ContainerInput {
  id?: string;
  name: string;
  image: string;
  env?: string[];
  labels?: Record<string, string>;
  ports?: Record<string, { HostIp: string; HostPort: string }[] | null>;
  networks?: Record<string, { IPAddress: string }>;
  networkMode?: string;
  running?: boolean;
}

function container(input: ContainerInput) {
  return {
    Id: input.id ?? input.name.padEnd(64, "0"),
    Name: "/" + input.name,
    State: { Running: input.running ?? true, Status: "running" },
    HostConfig: { NetworkMode: input.networkMode ?? "bridge" },
    Config: {
      Image: input.image,
      Env: input.env ?? [],
      Labels: input.labels ?? {},
      ExposedPorts: {},
    },
    NetworkSettings: {
      Ports: input.ports ?? {},
      Networks: input.networks ?? {},
    },
  };
}

const inspect = (...items: ContainerInput[]) => JSON.stringify(items.map(container));

describe("image classification", () => {
  test("strips registry, tag and digest", () => {
    expect(imageRepository("docker.io/library/postgres:16-alpine")).toBe("library/postgres");
    expect(imageRepository("mcr.microsoft.com/mssql/server:2022-latest")).toBe("mssql/server");
    expect(imageRepository("localhost:5000/team/mariadb@sha256:abc")).toBe("team/mariadb");
    expect(imageRepository("bitnami/postgresql:15")).toBe("bitnami/postgresql");
  });

  test("recognizes official, bitnami and derived images", () => {
    expect(classifyImage("postgres:16")).toEqual({ engine: "postgresql" });
    expect(classifyImage("bitnami/postgresql:15")).toEqual({ engine: "postgresql" });
    expect(classifyImage("postgis/postgis:16-3.4")).toEqual({ engine: "postgresql" });
    expect(classifyImage("timescale/timescaledb:latest-pg16")).toEqual({ engine: "postgresql" });
    expect(classifyImage("mysql:8")).toEqual({ engine: "mysql" });
    expect(classifyImage("bitnami/mysql")).toEqual({ engine: "mysql" });
    expect(classifyImage("mariadb:11")).toEqual({ engine: "mariadb" });
    expect(classifyImage("bitnami/mariadb:11.4")).toEqual({ engine: "mariadb" });
    expect(classifyImage("mcr.microsoft.com/mssql/server:2022-latest")).toEqual({ engine: "sqlserver" });
  });

  test("marks key-value and document stores as unsupported and ignores the rest", () => {
    expect(classifyImage("redis:7")).toEqual({ unsupported: "redis" });
    expect(classifyImage("bitnami/redis")).toEqual({ unsupported: "redis" });
    expect(classifyImage("mongo:7")).toEqual({ unsupported: "mongodb" });
    expect(classifyImage("nginx:latest")).toBeNull();
    expect(classifyImage("ghcr.io/coollabsio/coolify:4")).toBeNull();
  });
});

describe("network locality", () => {
  const withNetworks = (json: string, lines: string[]) =>
    json + "\n__VOLTIUS_NETWORKS__\n" + lines.join("\n") + "\n";

  test("the command lists network drivers after the inspect output", () => {
    expect(discoveryCommand()).toContain("__VOLTIUS_NETWORKS__");
    expect(discoveryCommand()).toContain("docker network ls");
  });

  test("bridge networks and published ports stay on the host; overlay and unknown networks do not", () => {
    const json = inspect(
      { name: "bridged", image: "postgres:16", networks: { coolify: { IPAddress: "10.0.1.2" } } },
      { name: "overlay", image: "postgres:16", networks: { swarm: { IPAddress: "10.0.9.2" } } },
      { name: "mystery", image: "postgres:16", networks: { lost: { IPAddress: "10.0.8.2" } } },
      {
        name: "published",
        image: "mysql:8",
        ports: { "3306/tcp": [{ HostIp: "0.0.0.0", HostPort: "13306" }] },
        networks: { swarm: { IPAddress: "10.0.9.3" } },
      },
    );
    const rows = parseInspect(withNetworks(json, ["coolify bridge", "swarm overlay", "host host"]), "web");
    const local = Object.fromEntries(rows.map((r) => [r.containerName, r.trafficStaysOnHost]));
    expect(local).toEqual({ bridged: true, overlay: false, mystery: false, published: true });
  });

  test("output from older scripts without the network list still parses", () => {
    const rows = parseInspect(
      inspect({ name: "pg", image: "postgres:16", networks: { coolify: { IPAddress: "10.0.1.2" } } }),
      "web",
    );
    expect(rows[0]).toMatchObject({ host: "10.0.1.2", trafficStaysOnHost: false });
  });
});

describe("parseInspect", () => {
  test("reads Coolify labels, credentials and the container network address", () => {
    const [row] = parseInspect(
      inspect({
        name: "pg-abc123",
        image: "postgres:16-alpine",
        env: ["POSTGRES_USER=shop", "POSTGRES_PASSWORD=s3cret=x", "POSTGRES_DB=orders"],
        labels: {
          "coolify.managed": "true",
          "coolify.type": "database",
          "coolify.name": "pg-abc123",
          "coolify.projectName": "Webshop",
          "coolify.environmentName": "production",
          "coolify.resourceName": "orders-db",
        },
        networks: { coolify: { IPAddress: "10.0.1.7" } },
      }),
      "web-01",
    );
    expect(row).toMatchObject({
      engine: "postgresql",
      name: "Webshop · orders-db",
      folder: "Webshop",
      environment: "production",
      host: "10.0.1.7",
      port: 5432,
      reachableVia: "network",
      networkName: "coolify",
      database: "orders",
      user: "shop",
      password: "s3cret=x",
      warnings: [],
    });
    expect(row.containerId).toHaveLength(12);
  });

  test("prefers a published port on loopback and falls back to the host name as folder", () => {
    const [row] = parseInspect(
      inspect({
        name: "legacy-mysql",
        image: "mysql:8.0",
        env: ["MYSQL_ROOT_PASSWORD=root-pw"],
        ports: { "3306/tcp": [{ HostIp: "0.0.0.0", HostPort: "13306" }] },
        networks: { bridge: { IPAddress: "172.17.0.3" } },
      }),
      "db-host",
    );
    expect(row).toMatchObject({
      name: "legacy-mysql",
      folder: "db-host",
      host: "127.0.0.1",
      port: 13306,
      reachableVia: "published",
      user: "root",
      password: "root-pw",
      database: "mysql",
      environment: "",
    });
  });

  test("keeps a specific bind address", () => {
    const [row] = parseInspect(
      inspect({
        name: "maria",
        image: "mariadb:11",
        env: ["MARIADB_USER=app", "MARIADB_PASSWORD=pw", "MARIADB_DATABASE=wp"],
        ports: { "3306/tcp": [{ HostIp: "10.8.0.1", HostPort: "3307" }] },
      }),
      "h",
    );
    expect(row).toMatchObject({ host: "10.8.0.1", port: 3307, user: "app", database: "wp", engine: "mariadb" });
  });

  test("handles bitnami variables and custom ports", () => {
    const rows = parseInspect(
      inspect(
        {
          name: "bitnami-pg",
          image: "bitnami/postgresql:16",
          env: [
            "POSTGRESQL_USERNAME=app",
            "POSTGRESQL_PASSWORD=app-pw",
            "POSTGRESQL_DATABASE=appdb",
            "POSTGRESQL_PORT_NUMBER=6432",
          ],
          networks: { backend: { IPAddress: "172.20.0.2" } },
        },
        {
          name: "bitnami-maria",
          image: "bitnami/mariadb:11.4",
          env: ["MARIADB_ROOT_PASSWORD=r00t", "ALLOW_EMPTY_PASSWORD=no"],
          networks: { backend: { IPAddress: "172.20.0.3" } },
        },
      ),
      "h",
    );
    const pg = rows.find((r) => r.containerName === "bitnami-pg")!;
    expect(pg).toMatchObject({ user: "app", password: "app-pw", database: "appdb", port: 6432 });
    const maria = rows.find((r) => r.containerName === "bitnami-maria")!;
    expect(maria).toMatchObject({ user: "root", password: "r00t", engine: "mariadb" });
  });

  test("defaults postgres user and database and flags missing or file-based passwords", () => {
    const rows = parseInspect(
      inspect(
        { name: "a-nopw", image: "postgres", networks: { n: { IPAddress: "10.0.0.2" } } },
        {
          name: "b-file",
          image: "postgres",
          env: ["POSTGRES_PASSWORD_FILE=/run/secrets/pg"],
          networks: { n: { IPAddress: "10.0.0.3" } },
        },
      ),
      "h",
    );
    expect(rows[0]).toMatchObject({ user: "postgres", database: "postgres", password: null, warnings: ["no-password"] });
    expect(rows[1].warnings).toEqual(["password-file"]);
  });

  test("SQL Server uses the sa login from either password variable", () => {
    const [row] = parseInspect(
      inspect({
        name: "mssql",
        image: "mcr.microsoft.com/mssql/server:2022-latest",
        env: ["ACCEPT_EULA=Y", "SA_PASSWORD=Str0ng!"],
        ports: { "1433/tcp": [{ HostIp: "127.0.0.1", HostPort: "1433" }] },
      }),
      "h",
    );
    expect(row).toMatchObject({ engine: "sqlserver", user: "sa", password: "Str0ng!", database: "master", host: "127.0.0.1" });
  });

  test("lists redis and mongo as unsupported after the supported rows", () => {
    const rows = parseInspect(
      inspect(
        { name: "cache", image: "redis:7-alpine" },
        { name: "zz-db", image: "postgres:16", env: ["POSTGRES_PASSWORD=x"], networkMode: "host" },
        { name: "docs", image: "mongo:7" },
        { name: "web", image: "nginx" },
      ),
      "h",
    );
    expect(rows.map((r) => [r.containerName, r.engine, r.unsupported])).toEqual([
      ["zz-db", "postgresql", undefined],
      ["cache", null, "redis"],
      ["docs", null, "mongodb"],
    ]);
    expect(rows[0]).toMatchObject({ host: "127.0.0.1", networkName: "host" });
  });

  test("reports containers without any reachable address", () => {
    const [row] = parseInspect(
      inspect({ name: "isolated", image: "postgres", env: ["POSTGRES_PASSWORD=x"], networkMode: "none" }),
      "h",
    );
    expect(row.warnings).toContain("no-address");
    expect(row.host).toBe("");
  });

  test("rejects output that is not a JSON array", () => {
    expect(() => parseInspect("Error: nope", "h")).toThrow(/not JSON/);
    expect(() => parseInspect("{}", "h")).toThrow(/unexpected/);
    expect(parseInspect("[]\n", "h")).toEqual([]);
  });
});

describe("helpers", () => {
  test("environment guesses", () => {
    expect(guessEnvironment("production")).toBe("production");
    expect(guessEnvironment("Prod-EU")).toBe("production");
    expect(guessEnvironment("preprod")).toBe("staging");
    expect(guessEnvironment("staging")).toBe("staging");
    expect(guessEnvironment("dev")).toBe("development");
    expect(guessEnvironment("qa")).toBe("test");
    expect(guessEnvironment("feature-x")).toBe("");
  });

  test("failure classification explains docker problems", () => {
    expect(classifyDockerFailure("__VOLTIUS_NO_DOCKER__\n", 127)).toBe("missing");
    expect(
      classifyDockerFailure(
        "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock",
        1,
      ),
    ).toBe("permission");
    expect(classifyDockerFailure("Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?", 1)).toBe("daemon");
    expect(classifyDockerFailure("boom", 2)).toBe("other");
    expect(failureDetail("__VOLTIUS_NO_DOCKER__\n")).toBe("");
  });

  test("the remote command is a single sh -c script", () => {
    const command = discoveryCommand();
    expect(command.startsWith("sh -c '")).toBe(true);
    expect(command).toContain("docker ps -q");
    expect(command).toContain("docker inspect $ids");
  });

  test("duplicate detection compares route, host, port, database and user", () => {
    const rows = parseInspect(
      inspect({
        name: "pg",
        image: "postgres",
        env: ["POSTGRES_PASSWORD=x"],
        networks: { n: { IPAddress: "10.0.0.9" } },
      }),
      "h",
    );
    const saved = [{ route: "ssh-1", host: "10.0.0.9", port: 5432, database: "postgres", user: "postgres" }];
    expect(duplicateIds(rows, "ssh-1", saved).has(rows[0].containerId)).toBe(true);
    expect(duplicateIds(rows, "ssh-2", saved).size).toBe(0);
  });
});
