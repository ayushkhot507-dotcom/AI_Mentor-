import type { GenerationContext, GenerationTask } from "@ai-mentor/shared";
import { env } from "../config/env";
import { timeout, unprocessable, unavailable } from "../errors";
import { REQUEST_BUDGET_MS, requestStore } from "../middleware/requestContext";

const isTimeout = (error: unknown) => (error as Error)?.name === "TimeoutError";

/** Thin client for the Python AI service. Never sends personal data (AI-17). */
export async function generate<T>(task: GenerationTask, context: GenerationContext): Promise<T> {
  const ctx = requestStore.getStore();
  // Deadline propagation: spend only what is left of this request's 60 s (NFR-03).
  const remaining = (ctx?.deadline ?? Date.now() + REQUEST_BUDGET_MS) - Date.now();
  if (remaining <= 0) throw timeout("ai");

  let response: Response;
  try {
    response = await fetch(`${env.aiServiceUrl}/generate/${task}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // The AI service stops retrying once nobody is waiting.
        "X-Request-Timeout-Ms": String(remaining),
        ...(ctx && { "X-Request-Id": ctx.requestId }),
      },
      body: JSON.stringify(context),
      signal: AbortSignal.timeout(remaining),
    });
  } catch (error) {
    throw isTimeout(error) ? timeout("ai") : unavailable("AI service unavailable", "ai");
  }

  let payload: T & { error?: { message?: string } };
  try {
    payload = (await response.json()) as typeof payload;
  } catch (error) {
    throw isTimeout(error) ? timeout("ai") : unavailable("AI service sent an unreadable reply", "ai");
  }
  if (!response.ok) {
    if (response.status === 422) throw unprocessable(payload.error?.message ?? "Invalid AI output");
    throw unavailable(payload.error?.message ?? "AI service unavailable", "ai");
  }
  return payload;
}
