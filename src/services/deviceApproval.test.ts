import { beforeEach, expect, test, vi } from "vitest";

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  fetchWithTimeout: vi.fn(),
  fetchAuth: vi.fn(),
  fetchAuthJson: vi.fn(),
}));

vi.mock("@/i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("@/lib/invoke", () => ({ invoke: h.invoke }));
vi.mock("@/services/fetchWithTimeout", () => ({ fetchWithTimeout: h.fetchWithTimeout }));
vi.mock("@/services/authFetch", () => ({ fetchAuth: h.fetchAuth, fetchAuthJson: h.fetchAuthJson, authRequestOnce: vi.fn() }));
vi.mock("@/services/authTokens", () => ({ authDevice: async () => ({ name: "PC" }) }));
vi.mock("@/services/teamObjects", () => ({ requireServerUrl: async () => S }));
vi.mock("@/services/browserRoundTrip", () => ({ BrowserDeniedError: class extends Error {}, providerRoundTrip: vi.fn() }));

import { answerApproval, requestApproval, type ApprovalRequest } from "./deviceApproval";

const S = "https://sync.example.com";
const TARGET = { serverUrl: S, accountId: "acc", ticket: "ticket" };
const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status });

/** Stands in for the Rust side: numbers depend on what each device saw. */
function crypto(cmd: string, args: Record<string, unknown>) {
  if (cmd === "device_approval_share") return { private: "priv", message: "message", commitment: "commitment" };
  if (cmd === "device_approval_numbers") return { digits: "482915", confirmation: "246" };
  if (cmd === "device_approval_seal") return `sealed:${args.secret as string}`;
  return (args.sealed as string).replace("sealed:", "");
}

let calls: { path: string; body: Record<string, unknown> }[];
let waits: (() => Response | Promise<Response>)[];

beforeEach(() => {
  vi.clearAllMocks();
  calls = [];
  waits = [
    () => json({ state: "answered", answer: "their-message", sealed: null }),
    () => json({ state: "approved", answer: "their-message", sealed: "sealed:KEY" }),
  ];
  h.invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => crypto(cmd, args));
  h.fetchWithTimeout.mockImplementation(async (url: string, init: RequestInit) => {
    const path = url.replace(`${S}/v1/auth/external/approvals`, "");
    calls.push({ path, body: JSON.parse(init.body as string) });
    if (path === "") return json({ id: "id", secret: "secret", expires_at: new Date(Date.now() + 300_000).toISOString() }, 201);
    return path.endsWith("/wait") ? waits.shift()!() : json(null, 204);
  });
});

test("the password is only opened once the number from the other device was typed", async () => {
  const showDigits = vi.fn();
  let confirm = (_typed: string) => {};
  const asked = requestApproval(TARGET, { showDigits, askConfirmation: () => new Promise((resolve) => { confirm = resolve; }) });
  await vi.waitFor(() => expect(waits).toHaveLength(0));
  expect(showDigits).toHaveBeenCalledWith("482915");
  expect(h.invoke).not.toHaveBeenCalledWith("device_approval_open", expect.anything());

  await vi.waitFor(() => { confirm("246"); return expect(h.invoke).toHaveBeenCalledWith("device_approval_open", expect.anything()); });
  await expect(asked.password).resolves.toBe("KEY");
  expect(calls.map((c) => c.path)).toEqual(["", "/id/wait", "/id/reveal", "/id/wait"]);
});

test("a wrong confirmation number leaves the password sealed", async () => {
  const asked = requestApproval(TARGET, { showDigits: vi.fn(), askConfirmation: async () => "111" });
  await expect(asked.password).rejects.toThrow("common.error.approvalMismatch");
  expect(h.invoke).not.toHaveBeenCalledWith("device_approval_open", expect.anything());
});

test("a refusal ends the wait, a lost connection does not", async () => {
  vi.useFakeTimers();
  waits = [() => Promise.reject(new Error("offline")), () => json({ state: "refused", answer: null, sealed: null })];
  const asked = requestApproval(TARGET, { showDigits: vi.fn(), askConfirmation: vi.fn() });
  const outcome = expect(asked.password).rejects.toThrow("common.error.approvalRefused");
  await vi.advanceTimersByTimeAsync(2_500);
  await outcome;
  expect(waits).toHaveLength(0);
  vi.useRealTimers();
});

const REQUEST: ApprovalRequest = {
  id: "id", state: "waiting", device_name: "PC", device_platform: null, commitment: "first", answer: null, opening: null, expires_at: "",
};

test("the signed-in device checks against the commitment it saw before answering, and answers five times an hour at most", async () => {
  h.fetchAuthJson.mockImplementation(async () => json(null, 204));
  const answered = await answerApproval(REQUEST, "acc");
  expect(await answered.numbers(REQUEST)).toBeNull();
  await answered.numbers({ ...REQUEST, state: "opened", commitment: "swapped", opening: "opening" });
  expect(h.invoke).toHaveBeenLastCalledWith("device_approval_numbers", {
    exchange: { accountId: "acc", requestId: "id", commitment: "first", answer: "message", opening: "opening" },
  });

  for (let i = 0; i < 4; i++) await answerApproval(REQUEST, "acc");
  await expect(answerApproval(REQUEST, "acc")).rejects.toThrow("common.error.tooManyAttempts");
  expect(h.fetchAuthJson).toHaveBeenCalledTimes(5);
});
