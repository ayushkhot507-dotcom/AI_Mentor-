import type { ApiErrorBody, FailedService } from "@ai-mentor/shared";

/** Standard error contract from SRS section 6.6. */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details: unknown[] = [],
    public readonly service?: FailedService,
  ) {
    super(message);
    this.name = "ApiError";
  }

  toBody(): ApiErrorBody {
    const retryable = this.status === 503 || this.status === 504;
    return {
      success: false,
      error: { code: this.code, message: this.message, details: this.details, retryable, service: this.service },
    };
  }
}

export const badRequest = (message: string, details: unknown[] = []) =>
  new ApiError(400, "VALIDATION_ERROR", message, details);
export const unauthorized = (message = "Authentication required") =>
  new ApiError(401, "UNAUTHORIZED", message);
export const forbidden = (message = "You may only access your own data") =>
  new ApiError(403, "FORBIDDEN", message);
export const notFound = (message = "Resource not found") =>
  new ApiError(404, "NOT_FOUND", message);
export const conflict = (message: string, details: unknown[] = []) =>
  new ApiError(409, "CONFLICT", message, details);
export const unprocessable = (message: string) =>
  new ApiError(422, "AI_VALIDATION_ERROR", message);
export const tooManyRequests = (message: string, details: unknown[] = []) =>
  new ApiError(429, "AI_RATE_LIMITED", message, details);
export const unavailable = (message = "AI service unavailable", service?: FailedService) =>
  new ApiError(503, "SERVICE_UNAVAILABLE", message, [], service);
export const timeout = (service: FailedService, message = "This took too long. Try again.") =>
  new ApiError(504, "TIMEOUT", message, [], service);

/** Placeholder for routes whose SRS requirements are not implemented yet. */
export const notImplemented = (feature: string) =>
  new ApiError(
    501,
    "NOT_IMPLEMENTED",
    `${feature} is scaffolded but not implemented yet.`,
  );
