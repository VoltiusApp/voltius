import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import i18n from "@/i18n";
import type { DiscoveredDatabase } from "@/lib/database/discovery";
import type { SavedConnection } from "@/lib/database/profiles";
import { useConnectionStore } from "@/stores/connectionStore";
import { useVaultStore } from "@/stores/vaultStore";
import type { Connection } from "@/types";

const h = vi.hoisted(() => ({ discover: vi.fn(), save: vi.fn(), onSaved: vi.fn(), onClose: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({}) }));
vi.mock("./dockerDiscovery", async (original) => ({
  ...(await original<typeof import("./dockerDiscovery")>()),
  discoverDatabases: h.discover,
  saveDiscovered: h.save,
}));

import { DiscoverDialog } from "./DiscoverDialog";
import { DockerDiscoveryError } from "./dockerDiscovery";

const host = { id: "web-01", name: "web-01", host: "web.example", port: 22, username: "deploy", tags: [] } as unknown as Connection;
const base: DiscoveredDatabase = {
  containerId: "c1",
  containerName: "pg-orders",
  image: "postgres:16",
  engine: "postgresql",
  name: "Shop · orders",
  folder: "Shop",
  environment: "production",
  host: "10.0.1.7",
  port: 5432,
  reachableVia: "network",
  networkName: "coolify",
  trafficStaysOnHost: true,
  database: "orders",
  user: "shop",
  password: "pw",
  coolify: { project: "Shop", resource: "orders" },
  warnings: [],
};
const rows: DiscoveredDatabase[] = [
  base,
  { ...base, containerId: "c2", containerName: "pg-old", name: "old", host: "10.0.1.8", password: null, warnings: ["no-password"] },
  { ...base, containerId: "c3", containerName: "cache", image: "redis:7", engine: null, unsupported: "redis", host: "", port: 0 },
];
const savedRow = {
  scope: '["personal"]',
  id: "x",
  revision: 1,
  name: "old",
  profile: { engine: "postgresql", host: "10.0.1.8", port: 5432, database: "orders", user: "shop" },
  sshHost: "web-01",
  identityId: null,
  sqliteFile: null,
  hasPassword: false,
  hasClientKey: false,
  meta: { environment: "", color: "", readOnly: false, folder: "", tags: [] },
} as SavedConnection;

function draw() {
  return render(<DiscoverDialog vault='["personal"]' saved={[savedRow]} onClose={h.onClose} onSaved={h.onSaved} />);
}

beforeAll(async () => {
  await i18n.changeLanguage("en");
});
beforeEach(() => {
  vi.resetAllMocks();
  useConnectionStore.setState({ connections: [host], teamConnections: {} });
  useVaultStore.setState({ vaults: [{ id: "personal", name: "Personal" }] } as never);
});
afterEach(cleanup);

test("previews containers, unchecks duplicates and saves only after confirmation", async () => {
  h.discover.mockResolvedValue(rows);
  h.save.mockResolvedValue({ saved: [savedRow], savedIds: ["c1"], failed: [] });
  draw();
  fireEvent.click(screen.getByRole("button", { name: "Scan" }));
  await screen.findByLabelText("Name for pg-orders");
  expect(h.discover.mock.calls[0][0]).toBe("web-01");
  expect(screen.getByText("Already saved")).toBeDefined();
  expect(screen.getByText("redis is not supported yet")).toBeDefined();
  expect(screen.getByRole("checkbox", { name: "Select pg-orders" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("checkbox", { name: "Select pg-old" }).getAttribute("aria-checked")).toBe("false");
  fireEvent.change(screen.getByLabelText("Name for pg-orders"), { target: { value: "Orders" } });
  fireEvent.click(screen.getByRole("button", { name: "Save 1 connection" }));
  expect(h.save).not.toHaveBeenCalled();
  const dialogs = screen.getAllByRole("dialog");
  const confirm = dialogs[dialogs.length - 1];
  expect(within(confirm).getByText(/1 password read from the container environment/)).toBeDefined();
  fireEvent.click(within(confirm).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(h.save).toHaveBeenCalledOnce());
  const [items, hostId, scope, storePasswords] = h.save.mock.calls[0];
  expect(items).toHaveLength(1);
  expect(items[0].choice).toMatchObject({ name: "Orders", environment: "production", folder: "Shop" });
  expect([hostId, scope, storePasswords]).toEqual(["web-01", '["personal"]', true]);
  expect(h.onSaved).toHaveBeenCalledWith([savedRow]);
  expect(h.onClose).toHaveBeenCalled();
});

test("explains a docker permission problem with the group fix", async () => {
  h.discover.mockRejectedValue(new DockerDiscoveryError("permission", "permission denied"));
  draw();
  fireEvent.click(screen.getByRole("button", { name: "Scan" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("sudo usermod -aG docker deploy");
});
