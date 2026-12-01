import { describe, test, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DockerContainer } from "../types";
import type { PluginAPI, PluginSession } from "@/plugins/api";

// Iconify loads icon data asynchronously; its timers can outlive this file's
// jsdom teardown and throw in whichever test runs next (see other *.test.tsx
// files in this repo for the same workaround).
vi.mock("@iconify/react", () => ({
  Icon: ({ icon }: { icon: string }) => <i data-icon={icon} />,
}));

const h = vi.hoisted(() => ({
  containers: [] as DockerContainer[],
  engines: { available: ["podman"], selected: "podman" } as { available: ("docker" | "podman")[]; selected: "docker" | "podman" | null },
}));

vi.mock("../services", () => ({
  createMobileDockerListService: () => ({
    list: vi.fn(async () => h.containers),
    action: vi.fn(async () => {}),
    openExecTerminal: vi.fn(async () => {}),
  }),
  dockerEngine: vi.fn(async () => h.engines),
  dockerSelectEngine: vi.fn(),
}));

import { createMobileDockerScreen } from "./MobileDockerScreen";
import { initDockerRuntime } from "../runtime";

const session: PluginSession = {
  id: "s1",
  connectionId: "conn1",
  connectionName: "prod-box",
  status: "connected",
  type: "ssh",
};

// register() captures the api for the shared components (PortChips) too.
function makeApi(): PluginAPI {
  const api = {
    i18n: { t: (k: string) => k, getLocale: () => "en", onLocaleChange: () => () => {} },
    sessions: {
      list: () => [session],
      getActive: () => session,
      onActivated: () => () => {},
      onConnected: () => () => {},
      onDisconnected: () => () => {},
    },
    ui: { pushMobileScreen: vi.fn(), focusMobileTerminal: vi.fn(), setActiveNav: vi.fn() },
    notifications: { toast: vi.fn() },
    storage: { get: vi.fn(async () => undefined), set: vi.fn(async () => {}) },
  } as unknown as PluginAPI;
  initDockerRuntime(api);
  return api;
}

function container(): DockerContainer {
  return {
    id: "c1",
    names: ["/web"],
    image: "nginx",
    status: "Up 2 minutes",
    state: "running",
    ports: [{ host_ip: "0.0.0.0", host_port: 8080, container_port: 80, protocol: "tcp" }],
    created: 0,
  };
}

/** Lets the initial container list load settle. */
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

afterEach(cleanup);

describe("MobileDockerScreen header", () => {
  test("names the host's container engine next to the host", async () => {
    h.containers = [];
    h.engines = { available: ["podman"], selected: "podman" };
    const Screen = createMobileDockerScreen(makeApi());
    render(<Screen sessionId="s1" onBack={vi.fn()} />);
    expect(await screen.findByText("prod-box · Podman")).toBeTruthy();
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  test("offers a Docker / Podman switch only where both are installed", async () => {
    h.containers = [];
    h.engines = { available: ["docker", "podman"], selected: "docker" };
    const Screen = createMobileDockerScreen(makeApi());
    render(<Screen sessionId="s1" onBack={vi.fn()} />);
    expect(await screen.findByRole("radiogroup")).toBeTruthy();
    await userEvent.click(screen.getByRole("radio", { name: "Podman" }));
    expect(screen.getByRole("radio", { name: "Podman" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("prod-box · Podman")).toBeTruthy();
  });
});

describe("MobileDockerScreen row", () => {
  test("carries data-mobile-docker-container and renders its port chips inside it (no nested-button violation)", async () => {
    h.containers = [container()];
    const Screen = createMobileDockerScreen(makeApi());
    render(<Screen sessionId="s1" onBack={vi.fn()} />);
    await settle();

    const row = document.querySelector('[data-mobile-docker-container="c1"]');
    expect(row).toBeTruthy();
    expect(row!.tagName).not.toBe("BUTTON");
    expect(row!.getAttribute("role")).toBe("button");
    expect(row!.querySelector("button")).toBeTruthy(); // the port chip renders inside it
  });

  test("a mouse click on the row opens the action sheet", async () => {
    h.containers = [container()];
    const Screen = createMobileDockerScreen(makeApi());
    render(<Screen sessionId="s1" onBack={vi.fn()} />);
    await settle();

    await userEvent.click(document.querySelector('[data-mobile-docker-container="c1"]')!);
    expect(screen.getByText("hostStop")).toBeTruthy(); // sheet action label from actionsFor("running")
  });

  test("pressing Enter on the row opens the action sheet", async () => {
    h.containers = [container()];
    const Screen = createMobileDockerScreen(makeApi());
    render(<Screen sessionId="s1" onBack={vi.fn()} />);
    await settle();

    const row = document.querySelector('[data-mobile-docker-container="c1"]') as HTMLElement;
    row.focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByText("hostStop")).toBeTruthy();
  });

  test("pressing Space on the row opens the action sheet", async () => {
    h.containers = [container()];
    const Screen = createMobileDockerScreen(makeApi());
    render(<Screen sessionId="s1" onBack={vi.fn()} />);
    await settle();

    const row = document.querySelector('[data-mobile-docker-container="c1"]') as HTMLElement;
    row.focus();
    await userEvent.keyboard(" ");
    expect(screen.getByText("hostStop")).toBeTruthy();
  });

  test("pressing Enter on a port chip inside the row activates the chip, not the row", async () => {
    h.containers = [container()];
    const Screen = createMobileDockerScreen(makeApi());
    render(<Screen sessionId="s1" onBack={vi.fn()} />);
    await settle();

    const row = document.querySelector('[data-mobile-docker-container="c1"]')!;
    const chip = row.querySelector("button") as HTMLButtonElement;
    chip.focus();
    await userEvent.keyboard("{Enter}");
    // The row's own Enter handler opens the action sheet — if the chip's keydown
    // bubbled through unguarded, this would be true instead.
    expect(screen.queryByText("hostStop")).toBeNull();
  });
});
