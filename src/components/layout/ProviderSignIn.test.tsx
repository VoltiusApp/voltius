// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  askProvider: vi.fn(),
  findCompany: vi.fn(),
  company: false,
  requestApproval: vi.fn(),
  keeps: true,
  timeout: null as number | null,
  platform: "linux",
  offered: [{ id: "google", name: "Google" }, { id: "github", name: "GitHub" }],
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }), Trans: () => null }));
vi.mock("@/i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("@/services/providerSignIn", () => ({
  askProvider: h.askProvider, findCompany: h.findCompany, signInOffer: async () => ({ providers: h.offered, company: h.company }),
}));
vi.mock("@/services/deviceApproval", () => ({ requestApproval: h.requestApproval }));
vi.mock("@/services/vaultSecret", () => ({ keepsPlainPassword: async () => h.keeps }));
vi.mock("@/utils/platform", () => ({ usePlatform: () => h.platform, isMobilePlatform: (p: string) => p === "ios" }));
vi.mock("@/hooks/useEffectiveLockSettings", () => ({ getEffectiveLockSettings: () => ({ sessionTimeoutMinutes: h.timeout }) }));
vi.mock("@/services/recoveryKeyState", () => ({
  expectRecoveryKey: (state: string) => localStorage.setItem("expected", state),
  rememberRecoveryKey: (id: string, state: string) => localStorage.setItem(id, state),
}));
vi.mock("@/services/saveFile", () => ({ saveTextFile: vi.fn() }));
vi.mock("@/services/browserRoundTrip", () => ({
  BrowserCancelledError: class extends Error {}, cancelBrowserRoundTrip: vi.fn(), passkeyRoundTrip: vi.fn(),
}));

import { expectedCompanyEntry } from "@/services/companyEntry";
import { ExplainedInFormError } from "@/services/teamInvitation";
import { ProviderButtons, ProviderSteps, useProviderSignIn, type ProviderHost } from "./ProviderSignIn";

const open = vi.fn(async () => {});
const register = vi.fn(async (_email: string, _password: string, _credential: unknown) => ({ accountId: "acc", open }));
const signIn = vi.fn(async (_email: string, _password: string, _ticket?: string) => {});
const showForm = vi.fn();
const KEY = /^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/;

function Host({ compact, ...props }: Partial<ProviderHost> & { compact?: boolean }) {
  const flow = useProviderSignIn({
    serverUrl: "https://s", credential: {}, registering: true, newPassword: "generated", register, signIn, showForm, ...props,
  });
  return flow.step ? <ProviderSteps flow={flow} /> : <ProviderButtons flow={flow} compact={compact} />;
}

const start = async (found: unknown, props: Partial<ProviderHost> = {}) => {
  h.askProvider.mockResolvedValue(found);
  render(<Host {...props} />);
  const [google] = await screen.findAllByLabelText("layout.provider.continueWith");
  await act(async () => { fireEvent.click(google); });
};
const press = (name: string) => act(async () => { fireEvent.click(screen.getByText(name)); });
const type = (placeholder: string, value: string) =>
  fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } });

afterEach(() => cleanup());

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  h.keeps = true;
  h.timeout = null;
  h.platform = "linux";
  h.company = false;
  h.requestApproval.mockReturnValue({ password: new Promise(() => {}), cancel: vi.fn() });
});

test("the recovery key is shown before the account exists, then used for it", async () => {
  await start({ outcome: "new", email: "a@b.co", ticket: "T" });
  await screen.findByText("layout.recoveryKey.title");
  expect(register).not.toHaveBeenCalled();
  const shown = [...document.querySelectorAll("li")].map((li) => li.textContent).join("");

  await press("layout.recoveryKey.saved");
  const [email, key, credential] = register.mock.calls[0];
  expect(email).toBe("a@b.co");
  expect(key).toMatch(KEY);
  expect(key).toBe(shown);
  expect(credential).toEqual({ external: { ticket: "T", uses_recovery_key: true } });
  expect(localStorage.getItem("acc")).toBe("saved");
  expect(open).toHaveBeenCalled();
});

test("a sign-up that fails shows the same key again", async () => {
  await start({ outcome: "new", email: "a@b.co", ticket: "T" });
  await screen.findByText("layout.recoveryKey.title");
  register.mockRejectedValueOnce(new Error("offline"));
  await press("layout.recoveryKey.later");
  expect(screen.getByText("offline")).toBeTruthy();
  await press("layout.recoveryKey.later");
  expect(register.mock.calls[1][1]).toBe(register.mock.calls[0][1]);
  expect(localStorage.getItem("acc")).toBe("unsaved");
});

test("closed registration goes to the form that explains it", async () => {
  await start({ outcome: "new", email: "a@b.co", ticket: "T" });
  register.mockRejectedValueOnce(new ExplainedInFormError());
  await press("layout.recoveryKey.saved");
  expect(showForm).toHaveBeenCalled();
});

test.each([["keeps no copy", false, null], ["locks by itself", true, 15]])("saving can't be put off on a device that %s", async (_, keeps, timeout) => {
  h.keeps = keeps;
  h.timeout = timeout;
  await start({ outcome: "new", email: "a@b.co", ticket: "T" });
  const later = await screen.findByText("layout.recoveryKey.later");
  expect((later as HTMLButtonElement).disabled).toBe(true);
});

test("the button asks for the provider it stands for", async () => {
  await start({ outcome: "new", email: "a@b.co", ticket: "T" });
  expect(h.askProvider).toHaveBeenCalledWith("https://s", h.offered[0]);
});

test.each([[1, true], [2, false], [3, true]])("with %i providers side by side, the first fills its row: %s", async (count, fills) => {
  const { offered } = h;
  h.offered = [{ id: "oidc", name: "Acme" }, ...offered].slice(0, count);
  render(<Host compact />);
  const [first] = await screen.findAllByRole("button");
  h.offered = offered;
  expect(first.classList.contains("col-span-2")).toBe(fills);
});

test("phones don't show the buttons yet", async () => {
  h.platform = "ios";
  const { container } = render(<Host />);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(container.textContent).toBe("");
});

const ACME = { id: "team:5b0c", name: "Acme" };
const askCompany = async () => {
  h.company = true;
  render(<Host />);
  await screen.findByText("layout.provider.withCompany");
  await press("layout.provider.withCompany");
  type("layout.provider.workEmailPlaceholder", "jo@acme.example");
  await press("layout.provider.continue");
};

test("a work address leads to its company, and the team waits for the account to open", async () => {
  h.findCompany.mockResolvedValue(ACME);
  h.askProvider.mockResolvedValue({ outcome: "new", email: "jo@acme.example", ticket: "T" });
  await askCompany();
  expect(h.findCompany).toHaveBeenCalledWith("https://s", "jo@acme.example");
  await waitFor(() => expect(h.askProvider).toHaveBeenCalledWith("https://s", ACME));
  await screen.findByText("layout.recoveryKey.title");
  expect(expectedCompanyEntry()).toMatchObject({ teamId: "5b0c", name: "Acme", serverUrl: "https://s", email: "jo@acme.example" });
});

test("an address without a company keeps the form open", async () => {
  h.findCompany.mockRejectedValue(new Error("unknown"));
  await askCompany();
  expect(await screen.findByText("unknown")).toBeTruthy();
  expect(screen.getByPlaceholderText("layout.provider.workEmailPlaceholder")).toBeTruthy();
});

test("Google and GitHub sign-ins join no team", async () => {
  await start({ outcome: "new", email: "a@b.co", ticket: "T" });
  expect(expectedCompanyEntry()).toBeNull();
});

test("someone who came to sign in confirms before an account is created", async () => {
  await start({ outcome: "new", email: "a@b.co", ticket: "T" }, { registering: false });
  await screen.findByText("layout.provider.createTitle");
  expect(register).not.toHaveBeenCalled();
  await press("layout.auth.createAccount");
  await screen.findByText("layout.recoveryKey.title");
});

test("a device with its own master password keeps it for the new account", async () => {
  await start({ outcome: "new", email: "a@b.co", ticket: "T" }, { newPassword: "stored" });
  await waitFor(() => expect(open).toHaveBeenCalled());
  expect(register.mock.calls[0].slice(1)).toEqual(["", { external: { ticket: "T", uses_recovery_key: false } }]);
});

test("an email that has an account is connected with its password, never by the email alone", async () => {
  await start({ outcome: "email_taken", email: "a@b.co", account_id: "x", can_release: false, ticket: "T" });
  await screen.findByText("layout.provider.takenTitle");
  expect(screen.queryByText("layout.provider.notMine")).toBeNull();
  type("layout.auth.masterPasswordPlaceholder", "hunter22");
  await press("layout.provider.connect");
  expect(signIn).toHaveBeenCalledWith("a@b.co", "hunter22", "T");
});

test("a known account signs in with what the other device sent", async () => {
  let approve = (_password: string) => {};
  h.requestApproval.mockReturnValue({ password: new Promise((resolve) => { approve = resolve; }), cancel: vi.fn() });
  await start({ outcome: "known", email: "a@b.co", account_id: "x", ticket: "T" });
  await screen.findByText("layout.provider.openOtherBody");
  const [, screenCalls] = h.requestApproval.mock.calls[0];
  act(() => screenCalls.showDigits("482915"));
  expect(screen.getByText("482 915")).toBeTruthy();
  await act(async () => { approve("KEY"); });
  expect(signIn).toHaveBeenCalledWith("a@b.co", "KEY");
  expect(localStorage.getItem("expected")).toBe("received");
});

test("an account with a master password is asked for it before another device", async () => {
  await start({ outcome: "known", email: "a@b.co", account_id: "x", ticket: "T", uses_recovery_key: false });
  await screen.findByText("layout.provider.localPasswordTitle");
  expect(h.requestApproval).not.toHaveBeenCalled();
  type("layout.auth.masterPasswordPlaceholder", "hunter22");
  await press("layout.auth.signIn");
  expect(signIn).toHaveBeenCalledWith("a@b.co", "hunter22");
  expect(localStorage.getItem("expected")).toBeNull();
});

test("that account can still ask another device, and come back to the password", async () => {
  await start({ outcome: "known", email: "a@b.co", account_id: "x", ticket: "T", uses_recovery_key: false });
  await press("layout.provider.useDevice");
  expect(h.requestApproval).toHaveBeenCalled();
  await press("layout.provider.usePassword");
  await screen.findByText("layout.provider.localPasswordTitle");
});

test("a badly typed key is tried as typed, then in its exact form", async () => {
  const cancel = vi.fn();
  h.requestApproval.mockReturnValue({ password: new Promise(() => {}), cancel });
  await start({ outcome: "known", email: "a@b.co", account_id: "x", ticket: "T" });
  await press("layout.provider.useKey");
  expect(cancel).toHaveBeenCalled();
  signIn.mockRejectedValueOnce(new Error("refused"));
  type("layout.recoveryKey.placeholder", "01ab cdef ghjk mnpq rstv wxyz 2345 6789");
  await press("layout.auth.signIn");
  expect(signIn.mock.calls.map((c) => c[1])).toEqual([
    "01ab cdef ghjk mnpq rstv wxyz 2345 6789", "01AB-CDEF-GHJK-MNPQ-RSTV-WXYZ-2345-6789",
  ]);
});

test("the buttons wait for the server to offer them", async () => {
  const { container } = render(<Host />);
  expect(container.textContent).toBe("");
  await screen.findAllByLabelText("layout.provider.continueWith");
});
