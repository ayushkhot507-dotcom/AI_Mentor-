
import { describe, expect, it } from "vitest";
import { ApiClientError } from "../api/client";
import { friendlyError } from "../lib/friendlyError";

describe("friendlyError", () => {
  it("shows the retry message for a 503", () => {
    const text = friendlyError(
      new ApiClientError(503, "SERVICE_UNAVAILABLE", "AI service unavailable"),
    );
    expect(text).toContain("Try again in a moment");
  });

  it("shows the wait time for a 429", () => {
    const text = friendlyError(
      new ApiClientError(429, "AI_RATE_LIMITED", "x", [
        { retryAfterSeconds: 130 },
      ]),
    );
    expect(text).toContain("3 minutes");
  });

  it("uses singular for a wait of one minute or less", () => {
    const text = friendlyError(
      new ApiClientError(429, "AI_RATE_LIMITED", "x", [
        { retryAfterSeconds: 20 },
      ]),
    );
    expect(text).toContain("1 minute.");
  });

  it("falls back to the server message for other errors", () => {
    expect(
      friendlyError(new ApiClientError(400, "VALIDATION_ERROR", "Bad input")),
    ).toBe("Bad input");
  });
});
