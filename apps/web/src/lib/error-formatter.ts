import { ApiError } from "./api-client";

export interface FormattedAuthError {
  message: string;
  requestId?: string;
}

export function formatAuthErrorMessage(err: unknown): FormattedAuthError {
  if (err instanceof ApiError) {
    if (err.statusCode === 401) {
      return { message: "Email or password is incorrect", requestId: err.requestId };
    }
    if (err.statusCode === 409) {
      return { message: "An account with this email already exists", requestId: err.requestId };
    }
    if (err.statusCode === 429) {
      const seconds =
        err.retryAfter && Number.isFinite(err.retryAfter)
          ? Math.max(1, Math.ceil(err.retryAfter))
          : 60;
      return {
        message: `Too many attempts. Try again in ${seconds} seconds`,
        requestId: err.requestId,
      };
    }
    if (err.statusCode === 503) {
      return { message: "Service temporarily unavailable", requestId: err.requestId };
    }
    return {
      message: err.message || "An unexpected error occurred. Please try again.",
      requestId: err.requestId,
    };
  }

  if (err instanceof Error) {
    return { message: err.message || "An unexpected error occurred. Please try again." };
  }

  return { message: "An unexpected error occurred. Please try again." };
}
