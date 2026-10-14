/** The typed failures every client method returns instead of throwing. */

import type { Blocked } from "./session";

export type FailureReason =
  | "dead"
  | "rate-limited"
  | "offline"
  | "unknown"
  | "error"
  | "capped"
  | "too-soon"
  | "duplicate";

export type Failure = {
  ok: false;
  reason: FailureReason;
  message: string;
  /** The HTTP status, where there was an answer. */
  status?: number;
  retryAfterMs?: number;
};

export type Result<T> = { ok: true; value: T } | Failure;

export const UNKNOWN_SENT = "Unknown whether it was sent; check the thread before trying again.";

export const UNKNOWN_READ = "LinkedIn's answer did not arrive; try again.";

/** What every call answers once LinkedIn has signed the browser out: nothing more goes until the reader signs in. */
export const SIGNED_OUT =
  "LinkedIn has signed this browser out (it answered 401, 403 or 999, or sent a sign-in page), so every LinkedIn call is stopped. Ask the reader to sign in to LinkedIn in their browser, then call linkedin_me to check.";

export function fail(
  reason: FailureReason,
  message: string,
  extra: { status?: number; retryAfterMs?: number } = {},
): Failure {
  return { ok: false, reason, message, ...extra };
}

export function blockedFailure(blocked: Blocked, now: number): Failure {
  if (blocked.reason === "dead") {
    return fail("dead", SIGNED_OUT, { status: blocked.status });
  }
  const hours = Math.ceil((blocked.until - now) / 3_600_000);
  return fail(
    "rate-limited",
    `LinkedIn answered 429 (too many requests); calls are paused for about ${hours} more hours.`,
    {
      status: 429,
      retryAfterMs: Math.max(0, blocked.until - now),
    },
  );
}
