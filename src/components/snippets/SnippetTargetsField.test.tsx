import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Connection, SnippetTargets } from "@/types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/utils/platform", () => ({ isMobilePlatform: () => false, useIsIOS: () => false, useIsAndroid: () => false, useIsMobile: () => false }));
vi.mock("@/components/shared/HostMultiSelect", () => ({ HostMultiSelect: () => null }));
vi.mock("@/hooks/useCanConnect", () => ({ useConnectCheck: () => () => true }));

import { useConnectionStore } from "@/stores/connectionStore";
import { useTeamStore } from "@/stores/teamStore";
import { useVaultStore } from "@/stores/vaultStore";
import { SnippetTargetsField } from "./SnippetTargetsField";

const host = (id: string, vault_id: string, tags: string[]) =>
  ({ id, name: id, host: `${id}.lan`, port: 22, username: "u", tags, vault_id, connection_type: "ssh" }) as Connection;
const initial = [useConnectionStore.getState(), useTeamStore.getState(), useVaultStore.getState()] as const;

beforeEach(() => {
  useConnectionStore.setState({ connections: [host("web", "personal", ["prod"])], teamConnections: { ops: [host("ops-web", "ops", ["prod", "backup"])] } });
  useTeamStore.setState({ teams: [{ id: "ops", name: "Ops team", role_ids: [] }] as never });
});
afterEach(() => {
  cleanup();
  useConnectionStore.setState(initial[0], true);
  useTeamStore.setState(initial[1], true);
  useVaultStore.setState(initial[2], true);
});

let saved: SnippetTargets | undefined;
function Harness({ vaultId = "personal" }) {
  const [value, setValue] = useState<SnippetTargets | undefined>({ connection_ids: [], tags: [] });
  saved = value;
  return <SnippetTargetsField value={value} vaultId={vaultId} onChange={setValue} />;
}
const search = (container: HTMLElement, text: string) => {
  const input = container.querySelector("input")!;
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: text } });
  return input;
};

test("offers the tags of every vault, each with its vault, and saves which one was picked", () => {
  const { container } = render(<Harness />);
  search(container, "prod");
  const rows = screen.getAllByText("prod").map((e) => e.closest("button")!);
  expect(rows.map((r) => r.textContent)).toEqual(["prodOps team", "prodPersonal"]);
  fireEvent.mouseDown(rows[0]);
  expect(saved?.tags).toEqual([{ tag: "prod", vault_id: "ops" }]);
});

test("finds a tag by tag and vault name, and Enter picks the first match but never makes up a tag", () => {
  const { container } = render(<Harness />);
  fireEvent.keyDown(search(container, "back ops"), { key: "Enter" });
  expect(saved?.tags).toEqual([{ tag: "backup", vault_id: "ops" }]);
  fireEvent.keyDown(search(container, "nothing"), { key: "Enter" });
  expect(saved?.tags).toHaveLength(1);
});

test("a tag of the snippet's own vault is saved with it too, and removed by its chip", () => {
  const { container } = render(<Harness />);
  fireEvent.keyDown(search(container, "prod personal"), { key: "Enter" });
  expect(saved?.tags).toEqual([{ tag: "prod", vault_id: "personal" }]);
  fireEvent.click(screen.getByLabelText("shared.tagSelector.removeTag"));
  expect(saved?.tags).toEqual([]);
});

test("a team snippet only offers its team's tags, without naming the vault", () => {
  const { container } = render(<Harness vaultId="ops" />);
  search(container, "prod");
  expect(screen.getAllByText("prod").map((e) => e.closest("button")!.textContent)).toEqual(["prod"]);
});

test("choosing Saved hosts blocks the snippet until something is picked; Ask each time clears it", () => {
  render(<Harness />);
  fireEvent.click(screen.getByText("snippets.targets.ask"));
  expect(saved).toBeUndefined();
  fireEvent.click(screen.getByText("snippets.targets.saved"));
  expect(saved).toEqual({ connection_ids: [], tags: [] });
});
