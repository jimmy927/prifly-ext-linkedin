/**
 * How fast the extension may go on the reader's real account: the Helper's
 * lane spaces every LinkedIn call (`setupPacing`), and day counters in
 * `state/ledger.json` cap the costly kinds (`allow`). The numbers are below
 * ODI's bot limits on purpose; the sources are in the plan's 3c.
 */

import type { HelperApi } from "./helper";
import type { Ledger, StateStore } from "./state";

export const SITE = "linkedin";

/** One call in flight, 25 s apart ±20%, at most 60 an hour (ODI's `VOYAGER_COOLDOWN_SLEEP` 25 s). */
export const PACING = { gapMs: 25_000, jitter: 0.2, maxPerHour: 60 } as const;

export function setupPacing(helper: HelperApi): void {
  helper.pace(SITE, { ...PACING });
}

/** The costly kinds that have a day counter. */
export type LimitedKind = "profile" | "search" | "send";

/** The settings the caps read (`profileViewsPerDay`, `searchesPerDay`). */
export type LimitSettings = { profileViewsPerDay?: number; searchesPerDay?: number };

const DEFAULT_CAPS: Record<LimitedKind, number> = { profile: 10, search: 20, send: 30 };

/** Least time between two calls of a kind, where it has one. */
const MIN_GAP_MS: Partial<Record<LimitedKind, number>> = { search: 60_000, send: 60_000 };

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
  if (ledger.day === dayOf(now)) return ledger;
  return { day: dayOf(now), counts: { profile: 0, search: 0, send: 0 }, lastAt: ledger.lastAt };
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
  if (kind !== "profile") ledger.lastAt[kind] = now;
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
      message: `The daily limit of ${cap} ${kind} calls is used up; it resets at midnight.`,
    };
  }
  const gap = MIN_GAP_MS[kind] ?? 0;
  const last = kind === "profile" ? 0 : ledger.lastAt[kind];
  const wait = last + gap - now;
  if (gap > 0 && wait > 0) {
    const seconds = Math.ceil(wait / 1000);
    return {
      ok: false,
      reason: "gap",
      message: `Wait ${seconds} s before the next ${kind} call.`,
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

/** Whether `now`'s local hour is within the reader's active hours: `from` inclusive, `to` exclusive. */
export function inActiveHours(now: Date, from = 8, to = 22): boolean {
  const hour = now.getHours();
  return from <= to ? hour >= from && hour < to : hour >= from || hour < to;
}
