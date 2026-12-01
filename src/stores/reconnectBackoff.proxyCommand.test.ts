import { describe, expect, it } from "vitest";
import { stopsRetrying } from "./reconnectBackoffCore";

describe("proxy command refusals", () => {
  // A retry would only meet the same refusal, and must leave the "Allow" offer on screen.
  it.each(["proxy-command-not-trusted", "knock-via-proxy-command"] as const)("%s stops the retries", (code) => {
    expect(stopsRetrying("translated", code)).toBe(true);
  });
});
