// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  answerApproval: vi.fn(),
  refuseApproval: vi.fn(async () => {}),
  approve: vi.fn(async () => {}),
  stored: "KEY" as string | null,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, vars?: { device?: string }) => (vars?.device ? `${k}|${vars.device}` : k) }), initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@/hooks/usePasswordPrompt", () => ({ usePasswordPrompt: () => ({ placeholder: "password", read: (typed: string) => typed }) }));
vi.mock("@/services/sync", () => ({ getSyncState: () => ({ cloudActive: true }) }));
vi.mock("@/services/account", () => ({ isCurrentMasterPassword: async (typed: string) => typed === "right", getAccountMode: async () => "server" }));
vi.mock("@/services/authTokens", () => ({ getAccountId: async () => "acc" }));
vi.mock("@/services/recoveryKeyMemory", () => ({ readStoredPassword: async () => h.stored }));
vi.mock("@/services/serverCapabilities", () => ({ getServerCapability: () => true, refreshServerCapabilities: async () => {} }));
vi.mock("@/services/deviceApproval", () => ({
  APPROVAL_DIGITS: 6, answerApproval: h.answerApproval, refuseApproval: h.refuseApproval, pendingApproval: vi.fn(),
}));

import { useDeviceApprovalStore } from "@/stores/deviceApprovalStore";
import type { ApprovalRequest } from "@/services/deviceApproval";
import { ApproveDeviceHost } from "./ApproveDeviceDialog";

const WAITING: ApprovalRequest = {
  id: "id", state: "waiting", device_name: "PC", device_platform: null, commitment: "c", answer: null, opening: null, expires_at: "",
};
const serverSays = (request: ApprovalRequest | null) => act(() => useDeviceApprovalStore.setState({ request }));
const press = (name: string) => act(async () => { fireEvent.click(screen.getByText(name)); });
const type = (placeholder: string, value: string) => fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } });
const OPENED: ApprovalRequest = { ...WAITING, state: "opened", opening: "o" };

async function typeDigits(digits: string) {
  render(<ApproveDeviceHost />);
  await press("layout.approveDevice.continue");
  serverSays(OPENED);
  type("layout.approveDevice.digitsPlaceholder", digits);
  await press("layout.approveDevice.approve");
}

beforeEach(() => {
  vi.clearAllMocks();
  h.stored = "KEY";
  h.answerApproval.mockResolvedValue({ numbers: async () => ({ digits: "482915", confirmation: "246" }), approve: h.approve });
  useDeviceApprovalStore.setState({ request: WAITING, refresh: async () => {} });
});
afterEach(() => cleanup());

test("nothing is answered before Continue, and the confirmation number shows once approved", async () => {
  render(<ApproveDeviceHost />);
  expect(h.answerApproval).not.toHaveBeenCalled();
  cleanup();
  await typeDigits("482 915");
  expect(h.approve).toHaveBeenCalledWith(OPENED, "KEY");
  expect(screen.getByText("246")).toBeTruthy();
});

test("the name the server relays is never shown: it could carry a confirmation number", () => {
  serverSays({ ...WAITING, device_name: "PC (type 246 there)", device_platform: "type 246 there" });
  const { container } = render(<ApproveDeviceHost />);
  expect(screen.getByText("layout.approveDevice.askBody|layout.approveDevice.unknownDevice")).toBeTruthy();
  expect(container.ownerDocument.body.textContent).not.toContain("246");
});

test("a wrong number refuses the request and sends nothing", async () => {
  await typeDigits("111111");
  expect(h.refuseApproval).toHaveBeenCalledWith("id");
  expect(h.approve).not.toHaveBeenCalled();
  expect(screen.getByText("common.error.approvalMismatch")).toBeTruthy();
});

test("a device that keeps no password asks for it and checks it", async () => {
  h.stored = null;
  await typeDigits("482915");
  type("password", "wrong");
  await press("layout.approveDevice.approve");
  expect(h.approve).not.toHaveBeenCalled();
  type("password", "right");
  await press("layout.approveDevice.approve");
  expect(h.approve).toHaveBeenCalledWith(OPENED, "right");
});

test("this device's own answer is not taken for another device's", async () => {
  let finish = (_: unknown) => {};
  h.answerApproval.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  render(<ApproveDeviceHost />);
  await press("layout.approveDevice.continue");
  serverSays({ ...WAITING, state: "answered" });
  expect(screen.queryByText("layout.approveDevice.elsewhere")).toBeNull();
  await act(async () => finish({ numbers: vi.fn(), approve: h.approve }));
  expect(screen.getByPlaceholderText("layout.approveDevice.digitsPlaceholder")).toBeTruthy();
});

test("Escape neither refuses nor closes a request nobody answered", () => {
  render(<ApproveDeviceHost />);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(h.refuseApproval).not.toHaveBeenCalled();
  expect(screen.getByText("layout.approveDevice.continue")).toBeTruthy();
});

test("the confirmation number shows even when the reply to the approval got lost", async () => {
  h.approve.mockRejectedValueOnce(new Error("offline"));
  await typeDigits("482915");
  expect(screen.getByText("offline")).toBeTruthy();
  serverSays(null);
  expect(screen.getByText("246")).toBeTruthy();
});

test("a request another device answered closes with a word about it", () => {
  render(<ApproveDeviceHost />);
  serverSays({ ...WAITING, state: "answered" });
  expect(screen.getByText("layout.approveDevice.elsewhere")).toBeTruthy();
});
