/**
 * How fast the extension may go on the reader's real account: the Helper's
 * lane spaces every LinkedIn call (`setupPacing`), and day counters in
 * `state/ledger.json` cap the costly kinds (`allow`). The numbers are ODI's
 * (`VOYAGER_COOLDOWN_SLEEP` 25 s) or below its bot limits on purpose.
 */

import type { HelperApi } from "./helper";
import { type Ledger, type LimitedKind, NO_COUNTS, type StateStore } from "./state";

export type { LimitedKind };

/** The lane every call to www.linkedin.com waits in. */
export const SITE = "linkedin";

/** The lane for LinkedIn's static script bundles (static.licdn.com): no cookies, no account. */
export const BUNDLE_SITE = "licdn";

/** One call in flight, 25 s apart ±20%, at most 60 an hour (ODI's `VOYAGER_COOLDOWN_SLEEP` 25 s). */
export const PACING = { gapMs: 25_000, jitter: 0.2, maxPerHour: 60 } as const;

/** Script bundles are public files on a CDN: a second apart is plenty. */
export const BUNDLE_PACING = { gapMs: 1_000, jitter: 0.2, maxPerHour: 120 } as const;

export function setupPacing(helper: HelperApi): void {
  helper.pace(SITE, { ...PACING });
  helper.pace(BUNDLE_SITE, { ...BUNDLE_PACING });
}

/** The settings the caps read (`profileViewsPerDay`, `searchesPerDay`). */
export type LimitSettings = { profileViewsPerDay?: number; searchesPerDay?: number };

const DEFAULT_CAPS: Record<LimitedKind, number> = {
  profile: 10,
  search: 20,
  send: 30,
  invite: 15,
  post: 5,
  write: 20,
};

/** What each kind is called in a refusal. */
const NAMES: Record<LimitedKind, string> = {
  profile: "profile",
  search: "search",
  send: "message",
  invite: "invitation",
  post: "post",
  write: "linkedin_api write",
};

/** Least time between two calls of a kind, where it has one. */
const MIN_GAP_MS: Partial<Record<LimitedKind, number>> = {
  search: 60_000,
  send: 60_000,
  invite: 60_000,
  post: 60_000,
  write: 60_000,
};

export type Allowed =
  | { ok: true }
  | { ok: false; reason: "cap" | "gap"; message: string; retryAfterMs?: number };

function capOf(kind: LimitedKind, settings: LimitSettings): number {
  const given =
    kind === "profile"
      ? settings.profileViewsPerDay
      : kind === "search"
        ? settings.searchesPerDay
        : undefined;
  return typeof given === "number" && given >= 1 ? Math.floor(given) : DEFAULT_CAPS[kind];
}

/** Local calendar day as `YYYY-MM-DD`. */
export function dayOf(now: number): string {
  const date = new Date(now);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function ledgerFor(store: StateStore, now: number): Ledger {
  const ledger = store.read("ledger");
  const lastAt = { ...ledger.lastAt };
  if (ledger.day !== dayOf(now)) return { day: dayOf(now), counts: { ...NO_COUNTS }, lastAt };
  // A ledger written by an older version lacks the kinds added since.
  return { day: ledger.day, counts: { ...NO_COUNTS, ...ledger.counts }, lastAt };
}

/**
 * Checks the kind's day cap and gap and, when a call may go, counts it —
 * written to disk before the call, so a crash cannot forget it. Counts a
 * call that then fails: the account was asked either way.
 */
export function allow(
  kind: LimitedKind,
  settings: LimitSettings,
  store: StateStore,
  now: number = Date.now(),
): Allowed {
  const ledger = ledgerFor(store, now);
  const refused = refusal(kind, settings, ledger, now);
  if (refused !== null) return refused;
  ledger.counts[kind] += 1;
  if (MIN_GAP_MS[kind] !== undefined) ledger.lastAt[kind] = now;
  store.write("ledger", ledger);
  return { ok: true };
}

/** Whether `allow` would let a call of the kind go now, without counting it. */
export function wouldAllow(
  kind: LimitedKind,
  settings: LimitSettings,
  store: StateStore,
  now: number = Date.now(),
): Allowed {
  return refusal(kind, settings, ledgerFor(store, now), now) ?? { ok: true };
}

function refusal(
  kind: LimitedKind,
  settings: LimitSettings,
  ledger: Ledger,
  now: number,
): Extract<Allowed, { ok: false }> | null {
  const cap = capOf(kind, settings);
  if (ledger.counts[kind] >= cap) {
    return {
      ok: false,
      reason: "cap",
      message: `The daily limit of ${cap} ${NAMES[kind]} calls is used up; it resets at midnight.`,
    };
  }
  const gap = MIN_GAP_MS[kind] ?? 0;
  const wait = (ledger.lastAt[kind] ?? 0) + gap - now;
  if (gap > 0 && wait > 0) {
    const seconds = Math.ceil(wait / 1000);
    return {
      ok: false,
      reason: "gap",
      message: `Wait ${seconds} s before the next ${NAMES[kind]} call.`,
      retryAfterMs: wait,
    };
  }
  return null;
}

/** How many calls of a kind are left today. */
export function remaining(
  kind: LimitedKind,
  settings: LimitSettings,
  store: StateStore,
  now: number = Date.now(),
): number {
  return Math.max(0, capOf(kind, settings) - ledgerFor(store, now).counts[kind]);
}
