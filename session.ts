/**
 * Is the reader's LinkedIn session alive? `classify` reads one answer;
 * `markDead` and `pause` write what it means to `state/session.json`;
 * `isBlocked` is what every call asks first.
 *
 * Dead is deliberately strict: the first sign-out answer stops everything
 * (ODI waited for five in a row, but it acts for a bot, not for a human).
 * A dead session stays dead across restarts until `clearDead` — the client
 * does that after a `/me` check succeeds (`linkedin_me`, or the status line's
 * check every 15 minutes).
 */

import type { HelperFetchResult } from "./helper";
import type { StateStore } from "./state";

export type Verdict = "ok" | "dead" | "rate-limited" | "unknown" | "error";

/** ODI's 429 cooldown (`invite_handler.py`): the lane is paused for 12 hours. */
export const RATE_LIMIT_PAUSE_MS = 12 * 60 * 60 * 1000;

const DEAD_STATUSES = new Set([401, 403, 999]);
const DEAD_PATHS = ["/login", "/checkpoint", "/authwall", "/uas/"];

/** Whether a final url is one of LinkedIn's sign-in or security pages. */
export function isDeadUrl(url: string): boolean {
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    // Not an absolute url: look at it as it is.
  }
  return DEAD_PATHS.some((part) => path.includes(part));
}

/** A 200 whose JSON body says `status: 403`: LinkedIn's way of refusing inside a success. */
function bodySaysForbidden(body: string): boolean {
  if (!body.startsWith("{") || body.length > 4096) return false;
  try {
    const parsed: unknown = JSON.parse(body);
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      (parsed as { status?: unknown }).status === 403
    );
  } catch {
    return false;
  }
}

/** The status the dead state records for an answer. */
export function deadStatus(result: HelperFetchResult): number {
  return "status" in result ? result.status : 0;
}

export function classify(result: HelperFetchResult): Verdict {
  if (!("status" in result)) return "unknown";
  if (DEAD_STATUSES.has(result.status) || isDeadUrl(result.url)) return "dead";
  if (result.status === 429) return "rate-limited";
  if (result.status >= 200 && result.status < 300)
    return bodySaysForbidden(result.body ?? "") ? "dead" : "ok";
  return "error";
}

export type Blocked =
  | { reason: "dead"; at: number; status: number }
  | { reason: "rate-limited"; until: number };

/** Why no call may go out now, or null when one may. */
export function isBlocked(store: StateStore, now: number = Date.now()): Blocked | null {
  const { dead, pausedUntil } = store.read("session");
  if (dead !== undefined) return { reason: "dead", at: dead.at, status: dead.status };
  if (pausedUntil !== undefined && pausedUntil > now)
    return { reason: "rate-limited", until: pausedUntil };
  return null;
}

/** Only the 429 pause: what still holds when a recovery check may go out although the session is marked dead. */
export function isPaused(store: StateStore, now: number = Date.now()): Blocked | null {
  const { pausedUntil } = store.read("session");
  return pausedUntil !== undefined && pausedUntil > now
    ? { reason: "rate-limited", until: pausedUntil }
    : null;
}

export function markDead(store: StateStore, status: number, now: number = Date.now()): void {
  store.update("session", (file) => ({ ...file, dead: { at: now, status } }));
}

/** A 429: no call for 12 hours. */
export function pause(store: StateStore, now: number = Date.now()): void {
  store.update("session", (file) => ({ ...file, pausedUntil: now + RATE_LIMIT_PAUSE_MS }));
}

/** After a successful `/me` check: calls may go out again. */
export function clearDead(store: StateStore): void {
  store.update("session", ({ dead: _dead, ...rest }) => rest);
}

/** Writes what a verdict means: dead stops everything, rate-limited pauses the lane. */
export function record(
  store: StateStore,
  verdict: Verdict,
  result: HelperFetchResult,
  now: number,
): void {
  if (verdict === "dead") markDead(store, deadStatus(result), now);
  else if (verdict === "rate-limited") pause(store, now);
}
