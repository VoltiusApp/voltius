import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k}:${JSON.stringify(o)}` : k) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

import MobileKeychainScreen from "./MobileKeychainScreen";
import { useVaultStore } from "@/stores/vaultStore";
import { useKeyStore } from "@/stores/keyStore";
import { useIdentityStore } from "@/stores/identityStore";
import { useFolderStore } from "@/stores/folderStore";

afterEach(cleanup);

const folder = (id: string, parent_folder_id?: string) =>
  ({ id, name: id, object_type: "keychain", parent_folder_id, vault_id: "personal", created_at: "", updated_at: "", clocks: {} });
const base = { tags: [], vault_id: "personal", created_at: "2026-01-01T00:00:00Z" };

test("deleting a folder names what still uses a key nested in it", () => {
  useVaultStore.setState({ vaults: [{ id: "personal", name: "Personal" }] as never, selectedVaultIds: ["personal"] });
  useFolderStore.setState({ folders: [folder("root"), folder("sub", "root")] as never, teamFolders: {} } as never);
  useKeyStore.setState({ keys: [{ ...base, id: "k1", name: "k1", folder_id: "sub" }] as never, teamKeys: {} } as never);
  useIdentityStore.setState({
    identities: [
      { ...base, id: "stays", name: "stays", username: "root", key_id: "k1" },
      { ...base, id: "goes", name: "goes", username: "root", key_id: "k1", folder_id: "root" },
    ] as never,
    teamIdentities: {},
  } as never);
  render(<MobileKeychainScreen />);

  fireEvent.click(document.querySelector("[data-mobile-folder-actions]")!);
  fireEvent.click(document.querySelector("[data-folder-action='delete']")!);
  expect(document.body.textContent).toContain('keychain.common.keyInUse:{"names":"stays"}');
});
