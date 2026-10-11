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
  | "duplicate"
  | "unavailable";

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

export function fail(
  reason: FailureReason,
  message: string,
  extra: { status?: number; retryAfterMs?: number } = {},
): Failure {
  return { ok: false, reason, message, ...extra };
}

export function blockedFailure(blocked: Blocked, now: number): Failure {
  if (blocked.reason === "dead") {
    return fail(
      "dead",
      "LinkedIn has signed the session out. Sign in to LinkedIn in your browser.",
      { status: blocked.status },
    );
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

export function unavailable(what: string, because?: string): Failure {
  const detail = because === undefined ? "" : ` (${because})`;
  return fail(
    "unavailable",
    `Reading ${what} is unavailable until LinkedIn's query ids are captured: open LinkedIn in the browser with the Helper's user scripts turned on and try again${detail}.`,
  );
}
