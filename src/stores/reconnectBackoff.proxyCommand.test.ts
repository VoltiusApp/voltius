import { describe, expect, it } from "vitest";
import { BACKEND_ERROR_CODES } from "@/services/backendErrors";
import { stopsRetrying } from "./reconnectBackoffCore";

describe("proxy command failures", () => {
  const codes = BACKEND_ERROR_CODES.filter((c) => c.startsWith("proxy-command-") || c === "knock-via-proxy-command");

  // A retry would start the program again into the same wall, or drop the "Allow" offer.
  it.each(codes)("%s stops the retries", (code) => {
    expect(stopsRetrying("translated", code)).toBe(true);
  });

  it("covers every proxy command code", () => {
    expect(codes).toHaveLength(11);
  });
});
