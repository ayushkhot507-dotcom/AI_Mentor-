
import { ApiClientError, formatApiError } from "../api/client";

/** Retryable AI/service failures show one calm message; a 429 shows the wait time (NFR-07, AI-09). */
export function friendlyError(
  error: unknown,
  fallback = "Something went wrong. Please try again.",
): string {
  if (error instanceof ApiClientError) {
    if (error.status === 503 || error.status === 422 || error.status === 502) {
      return "Try again in a moment. Your progress is safe.";
    }

    if (error.status === 429) {
      const first = error.details[0] as
        | { retryAfterSeconds?: unknown }
        | undefined;
      const seconds =
        typeof first?.retryAfterSeconds === "number"
          ? first.retryAfterSeconds
          : null;

      if (seconds !== null) {
        const minutes = Math.max(1, Math.ceil(seconds / 60));
        return `You've reached the AI limit. Try again in ${minutes} ${
          minutes === 1 ? "minute" : "minutes"
        }.`;
      }

      return "You've reached the AI limit. Try again in a little while.";
    }
  }

  return formatApiError(error, fallback);
}
