import { test, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DeepLinkConfirmModal } from "./DeepLinkConfirmModal";
import { useDeepLinkStore } from "@/stores/deepLinkStore";
import { PluginHashMismatchError } from "@/plugins/integrity";
import { DesktopOnlyPluginError } from "@/plugins/installErrors";
import { MinAppVersionError } from "@/plugins/version";

const acceptButton = (labelKey: string) =>
  screen.getByText(labelKey).closest("button") as HTMLButtonElement;

let teamConnections: Record<string, { sessionKeyBytes?: Uint8Array }> = {};
let activeLocalSessionId: string | null = null;
let snippetEntries: { id: string; kind: string; name: string; author?: string; snippets: unknown[] }[] = [];
let marketplaceSources: { id: string; name: string; enabled: boolean }[] = [];
let marketplaceCatalog: { id: string; name: string; author: string; version: string; sourceId: string }[] = [];

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

const fetchSnippetCatalogMock = vi.fn(async () => ({ entries: snippetEntries, fromCache: false }));
vi.mock("@/services/snippetCatalogFetch", () => ({
  fetchCatalog: () => fetchSnippetCatalogMock(),
}));

const installEntriesMock = vi.fn(async (..._args: unknown[]) => ({ imported: 1, errors: 0 }));
vi.mock("@/services/snippetCatalogInstall", () => ({
  installCatalogEntries: (...args: unknown[]) => installEntriesMock(...args),
}));

let vaultState = {
  selectedVaultIds: ["team-a"],
  vaults: [{ id: "team-a", name: "Ops" }, { id: "team-b", name: "Staging" }],
};
vi.mock("@/stores/vaultStore", () => ({
  useVaultStore: { getState: () => vaultState },
}));

const joinMock = vi.fn(async (..._args: unknown[]) => "local-1");
vi.mock("@/services/teamSessionJoin", () => ({
  joinTeamSessionAndOpenTab: (...args: unknown[]) => joinMock(...args),
}));

const searchUsersMock = vi.fn(async (_q: string) => [] as { user_id: string; handle: string; is_teammate: boolean }[]);
vi.mock("@/services/teamService", () => ({
  searchUsers: (q: string) => searchUsersMock(q),
}));

const inviteMock = vi.fn(async (..._args: unknown[]) => {});
vi.mock("@/stores/teamSessionStore", () => ({
  useTeamSessionStore: { getState: () => ({ connections: teamConnections, inviteToActiveSession: inviteMock }) },
}));
vi.mock("@/stores/sessionStore", () => ({
  useSessionStore: { getState: () => ({ activeSessionId: activeLocalSessionId }) },
}));

vi.mock("@/components/settings/sections/PluginPermissionList", () => ({
  PluginPermissionList: ({ permissions }: { permissions: string[] }) => <div>perms:{permissions.join(",")}</div>,
}));

const installPluginMock = vi.fn(async (..._args: unknown[]) => {});
const fetchManifestMock = vi.fn(async (..._args: unknown[]) => ({
  manifest: { permissions: ["shell:exec"] },
  manifestText: "{\"permissions\":[\"shell:exec\"]}",
}));
vi.mock("@/stores/marketplaceStore", () => ({
  useMarketplaceStore: {
    getState: () => ({
      sources: marketplaceSources,
      catalog: marketplaceCatalog,
      loadSources: async () => {},
      fetchCatalog: async () => {},
      fetchManifest: (...args: unknown[]) => fetchManifestMock(...args),
      installPlugin: (...args: unknown[]) => installPluginMock(...args),
    }),
  },
}));

const previewGrantMock = vi.fn(
  async (..._args: unknown[]) =>
    ({ team_name: "Ops", role: "editor", inviter_handle: "dana" }) as {
      team_name: string;
      role: string;
      inviter_handle: string | null;
    },
);
const redeemGrantMock = vi.fn(async (..._args: unknown[]) => ({
  team_id: "team-a",
  team_name: "Ops",
  role: "editor",
}));
vi.mock("@/services/teamJoinGrants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/teamJoinGrants")>()),
  previewJoinGrant: (...args: unknown[]) => previewGrantMock(...args),
  redeemJoinGrant: (...args: unknown[]) => redeemGrantMock(...args),
}));

const refreshAfterJoinMock = vi.fn(async (..._args: unknown[]) => {});
vi.mock("@/services/teamJoin", () => ({
  refreshAfterJoiningTeam: (...args: unknown[]) => refreshAfterJoinMock(...args),
}));

let myPublicKey: string | null = "pk-mine";
vi.mock("@/services/multiplayerService", () => ({
  getMyX25519Keypair: async () => {
    if (myPublicKey === null) throw new Error("no keypair");
    return { privateKey: "sk", publicKey: myPublicKey };
  },
}));

const SESSION = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";
const GRANT = "1b4e28ba-2fa1-11d2-883f-0016d3cca427";
const GRANT_SECRET = "A".repeat(43);
const intent = { route: "join" as const, sessionId: SESSION, token: "tok" };
const vaultJoinIntent = { route: "vault-join" as const, grantId: GRANT, secret: GRANT_SECRET };

beforeEach(() => {
  joinMock.mockClear().mockResolvedValue("local-1");
  searchUsersMock.mockClear().mockResolvedValue([]);
  inviteMock.mockClear();
  teamConnections = {};
  activeLocalSessionId = null;
  snippetEntries = [];
  vaultState = {
    selectedVaultIds: ["team-a"],
    vaults: [{ id: "team-a", name: "Ops" }, { id: "team-b", name: "Staging" }],
  };
  fetchSnippetCatalogMock.mockClear();
  installEntriesMock.mockClear().mockResolvedValue({ imported: 1, errors: 0 });
  marketplaceSources = [];
  marketplaceCatalog = [];
  installPluginMock.mockClear();
  fetchManifestMock.mockClear();
  previewGrantMock.mockClear().mockResolvedValue({ team_name: "Ops", role: "editor", inviter_handle: "dana" });
  redeemGrantMock.mockClear().mockResolvedValue({ team_id: "team-a", team_name: "Ops", role: "editor" });
  refreshAfterJoinMock.mockClear();
  myPublicKey = "pk-mine";
  useDeepLinkStore.setState({ ready: true, queue: [], prompt: null });
});

afterEach(() => cleanup());

test("renders nothing without a prompt", () => {
  const { container } = render(<DeepLinkConfirmModal />);
  expect(container.innerHTML).toBe("");
});

test("does not join until the user confirms", () => {
  useDeepLinkStore.setState({ prompt: intent });
  render(<DeepLinkConfirmModal />);
  expect(screen.getByText("terminal.share.deepLinkJoinTitle")).toBeTruthy();
  expect(joinMock).not.toHaveBeenCalled();
});

test("confirming joins with the link's session id and token", async () => {
  useDeepLinkStore.setState({ prompt: intent });
  render(<DeepLinkConfirmModal />);
  await userEvent.click(screen.getByText("terminal.share.deepLinkJoinAction"));
  await waitFor(() =>
    expect(joinMock).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: SESSION, inviteToken: "tok" }),
    ),
  );
  await waitFor(() => expect(useDeepLinkStore.getState().prompt).toBeNull());
});

test("cancelling clears the prompt without joining", async () => {
  useDeepLinkStore.setState({ prompt: intent });
  render(<DeepLinkConfirmModal />);
  await userEvent.click(screen.getByText("common.action.cancel"));
  expect(joinMock).not.toHaveBeenCalled();
  expect(useDeepLinkStore.getState().prompt).toBeNull();
});

test("a failed join shows the error and keeps the sheet open", async () => {
  joinMock.mockRejectedValue(new Error("nope"));
  useDeepLinkStore.setState({ prompt: intent });
  render(<DeepLinkConfirmModal />);
  await userEvent.click(screen.getByText("terminal.share.deepLinkJoinAction"));
  await waitFor(() =>
    expect(screen.getByText("terminal.share.deepLinkJoinFailed")).toBeTruthy(),
  );
  expect(useDeepLinkStore.getState().prompt).not.toBeNull();
});

test("a second click while the first join is in flight does not join twice", async () => {
  let resolveJoin!: (v: string) => void;
  joinMock.mockReturnValue(
    new Promise<string>((resolve) => {
      resolveJoin = resolve;
    }),
  );
  useDeepLinkStore.setState({ prompt: intent });
  render(<DeepLinkConfirmModal />);
  const button = screen.getByText("terminal.share.deepLinkJoinAction");
  await userEvent.click(button);
  await userEvent.click(button);
  expect(joinMock).toHaveBeenCalledTimes(1);
  resolveJoin("local-1");
});

test("a stale error is cleared when a new link is prompted", async () => {
  joinMock.mockRejectedValue(new Error("nope"));
  useDeepLinkStore.setState({ prompt: intent });
  render(<DeepLinkConfirmModal />);
  await userEvent.click(screen.getByText("terminal.share.deepLinkJoinAction"));
  await waitFor(() =>
    expect(screen.getByText("terminal.share.deepLinkJoinFailed")).toBeTruthy(),
  );
  const other = { route: "join" as const, sessionId: "11111111-2222-3333-4444-555555555555", token: "tok2" };
  useDeepLinkStore.setState({ prompt: other });
  await waitFor(() =>
    expect(screen.queryByText("terminal.share.deepLinkJoinFailed")).toBeNull(),
  );
});

test("an invite sheet names the handle and invites the resolved user", async () => {
  searchUsersMock.mockResolvedValue([{ user_id: "u1", handle: "kevin-p", is_teammate: false }]);
  activeLocalSessionId = "local-1";
  teamConnections = { "local-1": { sessionKeyBytes: new Uint8Array(32) } };
  useDeepLinkStore.setState({ prompt: { route: "invite", handle: "kevin-p" } });
  render(<DeepLinkConfirmModal />);
  await waitFor(() => expect(acceptButton("terminal.share.deepLinkInviteAction").disabled).toBe(false));
  await userEvent.click(screen.getByText("terminal.share.deepLinkInviteAction"));
  await waitFor(() =>
    expect(inviteMock).toHaveBeenCalledWith("local-1", expect.objectContaining({ user_id: "u1", handle: "kevin-p" })),
  );
});

test("a re-render does not re-run load", async () => {
  // `useTranslation` hands back a fresh `t` on every render, as the real hook does
  // on a locale change. A `t` in the load effect's deps turns that into a second
  // searchUsers — or, once the load's own setState re-renders, an unbounded loop.
  searchUsersMock.mockResolvedValue([{ user_id: "u1", handle: "kevin-p", is_teammate: false }]);
  activeLocalSessionId = "local-1";
  teamConnections = { "local-1": { sessionKeyBytes: new Uint8Array(32) } };
  useDeepLinkStore.setState({ prompt: { route: "invite", handle: "kevin-p" } });
  render(<DeepLinkConfirmModal />);
  await waitFor(() => expect(acceptButton("terminal.share.deepLinkInviteAction").disabled).toBe(false));
  expect(searchUsersMock).toHaveBeenCalledTimes(1);
});

test("an invite link whose handle only fuzzily matches invites nobody", async () => {
  searchUsersMock.mockResolvedValue([{ user_id: "u1", handle: "kevin-porter", is_teammate: false }]);
  activeLocalSessionId = "local-1";
  teamConnections = { "local-1": { sessionKeyBytes: new Uint8Array(32) } };
  useDeepLinkStore.setState({ prompt: { route: "invite", handle: "kevin-p" } });
  render(<DeepLinkConfirmModal />);
  await waitFor(() => expect(screen.getByText("terminal.share.deepLinkInviteUnknownUser")).toBeTruthy());
  expect(acceptButton("terminal.share.deepLinkInviteAction").disabled).toBe(true);
  await userEvent.click(screen.getByText("terminal.share.deepLinkInviteAction"));
  expect(inviteMock).not.toHaveBeenCalled();
});

test("an invite link with no shareable session names the handle but cannot be accepted", async () => {
  searchUsersMock.mockResolvedValue([{ user_id: "u1", handle: "kevin-p", is_teammate: false }]);
  activeLocalSessionId = null;
  teamConnections = {};
  useDeepLinkStore.setState({ prompt: { route: "invite", handle: "kevin-p" } });
  render(<DeepLinkConfirmModal />);
  await waitFor(() => expect(screen.getByText("terminal.share.deepLinkInviteNoActiveSession")).toBeTruthy());
  expect(acceptButton("terminal.share.deepLinkInviteAction").disabled).toBe(true);
  await userEvent.click(screen.getByText("terminal.share.deepLinkInviteAction"));
  expect(inviteMock).not.toHaveBeenCalled();
});

test("a snippet-install sheet names the entry and its destination vault before installing", async () => {
  snippetEntries = [{ id: "docker-cleanup", kind: "pack", name: "Docker cleanup", author: "kevin", snippets: [{}, {}] }];
  useDeepLinkStore.setState({ prompt: { route: "snippet-install", entryId: "docker-cleanup" } });
  render(<DeepLinkConfirmModal />);
  await waitFor(() => expect(screen.getByText("snippets.deepLinkInstall.summary")).toBeTruthy());
  expect(screen.getByText("snippets.deepLinkInstall.destination")).toBeTruthy();
  expect(installEntriesMock).not.toHaveBeenCalled();
  await userEvent.click(screen.getByText("snippets.deepLinkInstall.action"));
  await waitFor(() =>
    expect(installEntriesMock).toHaveBeenCalledWith(
      [expect.objectContaining({ entry: expect.objectContaining({ id: "docker-cleanup" }) })],
      "team-a",
    ),
  );
});

test("a snippet-install writes to the vault the sheet disclosed, not the one selected at accept", async () => {
  snippetEntries = [{ id: "docker-cleanup", kind: "pack", name: "Docker cleanup", author: "kevin", snippets: [{}] }];
  useDeepLinkStore.setState({ prompt: { route: "snippet-install", entryId: "docker-cleanup" } });
  render(<DeepLinkConfirmModal />);
  await waitFor(() => expect(screen.getByText("snippets.deepLinkInstall.destination")).toBeTruthy());

  // The sheet named "Ops" while it was open; selecting another vault behind it
  // must not silently redirect the write it disclosed.
  vaultState = { ...vaultState, selectedVaultIds: ["team-b"] };
  await userEvent.click(screen.getByText("snippets.deepLinkInstall.action"));

  await waitFor(() => expect(installEntriesMock).toHaveBeenCalled());
  expect(installEntriesMock.mock.calls[0][1]).toBe("team-a");
});

test("a snippet-install link naming an entry the catalogue does not list cannot be accepted", async () => {
  snippetEntries = [];
  useDeepLinkStore.setState({ prompt: { route: "snippet-install", entryId: "docker-cleanup" } });
  render(<DeepLinkConfirmModal />);
  await waitFor(() => expect(screen.getByText("snippets.deepLinkInstall.failed")).toBeTruthy());
  expect(acceptButton("snippets.deepLinkInstall.action").disabled).toBe(true);
  await userEvent.click(screen.getByText("snippets.deepLinkInstall.action"));
  expect(installEntriesMock).not.toHaveBeenCalled();
});

test("a plugin-install sheet names the plugin, its catalogue and its permissions before installing", async () => {
  marketplaceSources = [{ id: "voltius", name: "Voltius Marketplace", enabled: true }];
  marketplaceCatalog = [{ id: "docker", name: "Docker", author: "Voltius", version: "1.2.0", sourceId: "voltius" }];
  useDeepLinkStore.setState({ prompt: { route: "plugin-install", pluginId: "docker", sourceId: "voltius" } });
  render(<DeepLinkConfirmModal />);
  await waitFor(() => expect(screen.getByText("settings.plugins.deepLinkInstall.summary")).toBeTruthy());
  expect(screen.getByText("perms:shell:exec")).toBeTruthy();
  expect(screen.getByText("settings.plugins.deepLinkInstall.source")).toBeTruthy();
  expect(installPluginMock).not.toHaveBeenCalled();
  await userEvent.click(screen.getByText("settings.plugins.deepLinkInstall.action"));
  await waitFor(() =>
    expect(installPluginMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "docker" }),
      "{\"permissions\":[\"shell:exec\"]}",
    ),
  );
});

test("a plugin-install link naming a source this device does not have installs nothing", async () => {
  marketplaceSources = [{ id: "voltius", name: "Voltius Marketplace", enabled: true }];
  marketplaceCatalog = [{ id: "docker", name: "Docker", author: "Voltius", version: "1.2.0", sourceId: "voltius" }];
  useDeepLinkStore.setState({ prompt: { route: "plugin-install", pluginId: "docker", sourceId: "someone-elses" } });
  render(<DeepLinkConfirmModal />);
  await waitFor(() => expect(screen.getByText("settings.plugins.deepLinkInstall.failed")).toBeTruthy());
  expect(acceptButton("settings.plugins.deepLinkInstall.action").disabled).toBe(true);
  await userEvent.click(screen.getByText("settings.plugins.deepLinkInstall.action"));
  expect(installPluginMock).not.toHaveBeenCalled();
  expect(fetchManifestMock).not.toHaveBeenCalled();
});

async function acceptPluginInstall() {
  marketplaceSources = [{ id: "voltius", name: "Voltius Marketplace", enabled: true }];
  marketplaceCatalog = [{ id: "docker", name: "Docker", author: "Voltius", version: "1.2.0", sourceId: "voltius" }];
  useDeepLinkStore.setState({ prompt: { route: "plugin-install", pluginId: "docker", sourceId: "voltius" } });
  render(<DeepLinkConfirmModal />);
  await waitFor(() => expect(acceptButton("settings.plugins.deepLinkInstall.action").disabled).toBe(false));
  await userEvent.click(screen.getByText("settings.plugins.deepLinkInstall.action"));
}

test("a plugin bundle failing its hash check is reported as tampering, not as a bad link", async () => {
  installPluginMock.mockRejectedValue(new PluginHashMismatchError("aaa", "bbb"));
  await acceptPluginInstall();
  await waitFor(() => expect(screen.getByText("settings.plugins.install.integrityFailed")).toBeTruthy());
  expect(screen.queryByText("settings.plugins.deepLinkInstall.failed")).toBeNull();
});

test("a plugin the running app is too old for names the version requirement", async () => {
  installPluginMock.mockRejectedValue(new MinAppVersionError("2.0.0", "1.0.0"));
  await acceptPluginInstall();
  await waitFor(() => expect(screen.getByText("settings.plugins.install.versionUnsupported")).toBeTruthy());
});

test("a desktop-only plugin on a phone names the reason", async () => {
  installPluginMock.mockRejectedValue(new DesktopOnlyPluginError("p1"));
  await acceptPluginInstall();
  await waitFor(() => expect(screen.getByText("settings.appearance.marketplace.desktopOnly")).toBeTruthy());
});

test("any other plugin-install failure falls back to the deep-link message", async () => {
  installPluginMock.mockRejectedValue(new Error("network down"));
  await acceptPluginInstall();
  await waitFor(() => expect(screen.getByText("settings.plugins.deepLinkInstall.failed")).toBeTruthy());
});

test("a plugin-install link naming a disabled source installs nothing", async () => {
  marketplaceSources = [{ id: "voltius", name: "Voltius Marketplace", enabled: false }];
  marketplaceCatalog = [{ id: "docker", name: "Docker", author: "Voltius", version: "1.2.0", sourceId: "voltius" }];
  useDeepLinkStore.setState({ prompt: { route: "plugin-install", pluginId: "docker", sourceId: "voltius" } });
  render(<DeepLinkConfirmModal />);
  await waitFor(() => expect(screen.getByText("settings.plugins.deepLinkInstall.failed")).toBeTruthy());
  expect(fetchManifestMock).not.toHaveBeenCalled();
});

const acceptVaultJoin = async () => {
  await waitFor(() => expect(acceptButton("members.joinLinks.confirm.action").disabled).toBe(false));
  await userEvent.click(acceptButton("members.joinLinks.confirm.action"));
};

test("a vault-join link previews without redeeming — opening it costs the link nothing", async () => {
  useDeepLinkStore.setState({ prompt: vaultJoinIntent });
  render(<DeepLinkConfirmModal />);
  await waitFor(() => expect(previewGrantMock).toHaveBeenCalledWith(GRANT, GRANT_SECRET));
  expect(redeemGrantMock).not.toHaveBeenCalled();
});

test("the sheet names the team, the role and the inviter before accept does anything", async () => {
  useDeepLinkStore.setState({ prompt: vaultJoinIntent });
  render(<DeepLinkConfirmModal />);
  await waitFor(() => expect(screen.getByText("members.joinLinks.confirm.title")).toBeTruthy());
  expect(screen.getByText("members.joinLinks.confirm.bodyNamed")).toBeTruthy();
  expect(screen.getByText("members.joinLinks.confirm.keyFollowsLater")).toBeTruthy();
});

test("an unnamed inviter falls back to the plain body rather than inventing a name", async () => {
  previewGrantMock.mockResolvedValue({ team_name: "Ops", role: "member", inviter_handle: null });
  useDeepLinkStore.setState({ prompt: vaultJoinIntent });
  render(<DeepLinkConfirmModal />);
  await waitFor(() => expect(screen.getByText("members.joinLinks.confirm.body")).toBeTruthy());
  expect(screen.queryByText("members.joinLinks.confirm.bodyNamed")).toBeNull();
});

test("confirming redeems with this device's public key, then refreshes the team", async () => {
  useDeepLinkStore.setState({ prompt: vaultJoinIntent });
  render(<DeepLinkConfirmModal />);
  await acceptVaultJoin();
  await waitFor(() => expect(redeemGrantMock).toHaveBeenCalledWith(GRANT, GRANT_SECRET, "pk-mine"));
  await waitFor(() => expect(refreshAfterJoinMock).toHaveBeenCalledWith("team-a"));
});

test("a device with no keypair still redeems — the server decides, not the client", async () => {
  myPublicKey = null;
  useDeepLinkStore.setState({ prompt: vaultJoinIntent });
  render(<DeepLinkConfirmModal />);
  await acceptVaultJoin();
  await waitFor(() => expect(redeemGrantMock).toHaveBeenCalledWith(GRANT, GRANT_SECRET, null));
});

test("a revoked or expired link says so, not 'the link did not work'", async () => {
  const { JoinGrantError } = await import("@/services/teamJoinGrants");
  previewGrantMock.mockRejectedValue(new JoinGrantError("revoked_or_expired", "raw"));
  useDeepLinkStore.setState({ prompt: vaultJoinIntent });
  render(<DeepLinkConfirmModal />);
  await waitFor(() => expect(screen.getByText("members.joinLinks.error.revokedOrExpired")).toBeTruthy());
});

test("a seat-capped team says so at preview, and an exhausted link says that instead", async () => {
  const { JoinGrantError } = await import("@/services/teamJoinGrants");

  previewGrantMock.mockRejectedValue(new JoinGrantError("exhausted", "raw"));
  useDeepLinkStore.setState({ prompt: vaultJoinIntent });
  const first = render(<DeepLinkConfirmModal />);
  await waitFor(() => expect(screen.getByText("members.joinLinks.error.exhausted")).toBeTruthy());
  first.unmount();

  previewGrantMock.mockRejectedValue(new JoinGrantError("seat_limit", "raw"));
  useDeepLinkStore.setState({ prompt: vaultJoinIntent });
  render(<DeepLinkConfirmModal />);
  await waitFor(() => expect(screen.getByText("members.joinLinks.error.seatLimit")).toBeTruthy());
});

test("a seat cap hit at redemption is reported, and no team refresh is claimed", async () => {
  const { JoinGrantError } = await import("@/services/teamJoinGrants");
  redeemGrantMock.mockRejectedValue(new JoinGrantError("seat_limit", "raw"));
  useDeepLinkStore.setState({ prompt: vaultJoinIntent });
  render(<DeepLinkConfirmModal />);
  await acceptVaultJoin();
  await waitFor(() => expect(screen.getByText("members.joinLinks.error.seatLimit")).toBeTruthy());
  expect(refreshAfterJoinMock).not.toHaveBeenCalled();
});

test("an enroll prompt opens the enrol modal state instead of the generic sheet", async () => {
  const { useUIStore } = await import("@/stores/uiStore");
  const { buildEnrollmentToken } = await import("@/services/enrollment/enrollmentToken");
  const token = buildEnrollmentToken("https://voltius.acme.com/api", "0123456789abcdef0123456789abcdef", GRANT_SECRET);
  useDeepLinkStore.setState({ ready: true, queue: [], prompt: { route: "enroll", token } });
  const { container } = render(<DeepLinkConfirmModal />);
  await waitFor(() => expect(useDeepLinkStore.getState().prompt).toBeNull());
  expect(useUIStore.getState().enrollTarget).toEqual({
    token: { serverUrl: "https://voltius.acme.com/api", id: "0123456789abcdef0123456789abcdef", secret: GRANT_SECRET },
    source: "link",
  });
  expect(container.textContent).toBe("");
  useUIStore.getState().closeEnroll();
  expect(useUIStore.getState().enrollTarget).toBeNull();
});
