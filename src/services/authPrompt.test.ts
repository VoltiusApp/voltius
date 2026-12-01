import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/invoke", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

import { decideAnswers, inBackground, isInBackground, type AuthPromptEvent, type DecideContext } from "./authPrompt";
import { totpCode, type TotpParams } from "./totp";

const totp: TotpParams = { secret: new TextEncoder().encode("12345678901234567890"), algorithm: "SHA-1", digits: 6, period: 30 };

const event = (...kinds: ("password" | "code" | "other")[]): AuthPromptEvent => ({
  session_id: "s1",
  hop: { host: "db", port: 22, jump_index: null },
  name: "",
  instruction: "",
  prompts: kinds.map((kind) => ({ text: kind === "code" ? "Verification code:" : "Password:", echo: false, kind })),
});

function ctx(over: Partial<DecideContext> = {}): DecideContext {
  const windows = new Map<string, number>();
  return {
    mode: "interactive",
    totp,
    autofill: true,
    key: "connection:c1",
    lastWindow: (k) => windows.get(k),
    markWindow: (k, w) => void windows.set(k, w),
    now: () => 59_000,
    sleep: async () => {},
    ...over,
  };
}

describe("decideAnswers", () => {
  it("fills a lone code question when the switch is on", async () => {
    expect(await decideAnswers(event("code"), ctx())).toEqual({ kind: "answer", answers: [await totpCode(totp, 1)] });
  });

  it("asks instead of filling while the switch is off", async () => {
    expect(await decideAnswers(event("code"), ctx({ autofill: false }))).toEqual({ kind: "dialog" });
  });

  it("refuses in the background unless it can fill", async () => {
    expect(await decideAnswers(event("code"), ctx({ mode: "background", autofill: false }))).toEqual({ kind: "refuse" });
    expect(await decideAnswers(event("code"), ctx({ mode: "background", totp: null }))).toEqual({ kind: "refuse" });
    expect((await decideAnswers(event("code"), ctx({ mode: "background" }))).kind).toBe("answer");
  });

  it("hands anything but a lone code question to the dialog", async () => {
    expect(await decideAnswers(event("password"), ctx())).toEqual({ kind: "dialog" });
    expect(await decideAnswers(event("code", "other"), ctx())).toEqual({ kind: "dialog" });
  });

  it("three sign-ins at once each get their own window", async () => {
    const shared = ctx();
    let clock = 59_000;
    const c = {
      ...shared,
      now: () => clock,
      sleep: async (ms: number) => {
        await Promise.resolve();
        clock = Math.max(clock, clock + ms);
      },
    };
    const answers = await Promise.all([decideAnswers(event("code"), c), decideAnswers(event("code"), c), decideAnswers(event("code"), c)]);
    const codes = answers.map((a) => (a.kind === "answer" ? a.answers[0] : a.kind));
    expect(new Set(codes).size).toBe(3);
  });

  it("never sends the same code twice: the second sign-in waits for the next window", async () => {
    const shared = ctx();
    let clock = 59_000;
    const slept: number[] = [];
    const c = { ...shared, now: () => clock, sleep: async (ms: number) => { slept.push(ms); clock += ms; } };
    const first = await decideAnswers(event("code"), c);
    const second = await decideAnswers(event("code"), c);
    expect(first).toEqual({ kind: "answer", answers: [await totpCode(totp, 1)] });
    expect(second).toEqual({ kind: "answer", answers: [await totpCode(totp, 2)] });
    expect(slept).toEqual([1_000]);
  });
});

describe("inBackground", () => {
  it("stays in the background until every overlapping run for the id is done", async () => {
    let finishFirst!: () => void;
    const first = inBackground("s1", () => new Promise<void>((r) => { finishFirst = r; }));
    let finishSecond!: () => void;
    const second = inBackground("s1", () => new Promise<void>((r) => { finishSecond = r; }));
    finishFirst();
    await first;
    expect(isInBackground("s1")).toBe(true);
    finishSecond();
    await second;
    expect(isInBackground("s1")).toBe(false);
  });
});
