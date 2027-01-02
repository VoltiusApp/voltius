import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("../MobileRemoteDeviceSessions", () => ({ default: () => null }));
vi.mock("../MobileHeader", () => ({ MobileLargeTopBar: () => null, MobileLargeTitle: () => null }));

import MobileHostsScreen from "./MobileHostsScreen";
import { useVaultStore } from "@/stores/vaultStore";
import { useConnectionStore } from "@/stores/connectionStore";
import { useFolderStore } from "@/stores/folderStore";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import { initialMobileNavState } from "@/stores/mobileNavCore";

const host = (id: string, name: string, over = {}) => ({ id, name, host: `${id}.example`, port: 22, username: "root", tags: [], vault_id: "personal", ...over });
const folder = (id: string, name: string, parent_folder_id?: string) => ({ id, name, parent_folder_id, object_type: "connection", vault_id: "personal" });

beforeEach(() => {
  useVaultStore.setState({ vaults: [{ id: "personal", name: "Personal" }], selectedVaultIds: ["personal"] });
  useFolderStore.setState({ folders: [folder("customers", "Customers"), folder("berlin", "Berlin", "customers")] as never, teamFolders: {} });
  useConnectionStore.setState({
    connections: [
      host("loose", "web-0"),
      host("filed", "web-1", { folder_id: "customers" }),
      host("nested", "web-2", { folder_id: "berlin" }),
      host("elsewhere", "web-3", { folder_id: "customers", vault_id: "other" }),
    ] as never,
    teamConnections: {},
  });
  useMobileNavStore.setState({ ...initialMobileNavState, hostSearch: "" });
});
afterEach(cleanup);

const search = (hostSearch: string) => useMobileNavStore.setState({ hostSearch });
const shown = (root: HTMLElement) => [...root.querySelectorAll("[data-mobile-host]")].map((row) => row.getAttribute("data-mobile-host"));

test("searching at the top finds the hosts of every folder in the vault and names their folder", () => {
  const before = render(<MobileHostsScreen />);
  expect(shown(before.container)).toEqual(["loose"]);
  cleanup();

  search("web");
  const { container } = render(<MobileHostsScreen />);
  expect(shown(container)).toEqual(["loose", "filed", "nested"]);
  expect(container.querySelector('[data-mobile-host="nested"] [title="Customers / Berlin"]')?.textContent).toBe("Berlin");
  expect(container.querySelector('[data-mobile-host="loose"] [title]')).toBeNull();
});

test("searching inside a folder stays in that folder", () => {
  const { container, getByText } = render(<MobileHostsScreen />);
  fireEvent.click(getByText("Customers"));
  fireEvent.change(container.querySelector("input")!, { target: { value: "web" } });
  expect(shown(container)).toEqual(["filed"]);
  expect(container.querySelector('[data-mobile-host="filed"] [title="Customers"]')).toBeNull();
});

test("a search without a match says so, although there are folders", () => {
  search("nothing");
  const { getByText } = render(<MobileHostsScreen />);
  getByText("mobile.snippets.noMatches");
});
