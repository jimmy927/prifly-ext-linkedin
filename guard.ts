/**
 * The 12 hour send guard (ODI's `security_check` identical-payload rule):
 * the same text to the same recipient is not sent twice in 12 hours.
 * `state/sent.json` holds one entry per send, keyed by a hash, written as
 * `pending` before the request goes out, so a crash or an unknown answer
 * still counts as "may have been sent".
 */

import { createHash } from "node:crypto";
import type { SentEntry, SentState, StateStore } from "./state";

export const GUARD_WINDOW_MS = 12 * 60 * 60 * 1000;

/** Entries older than this are dropped when a new one is written. */
const KEEP_MS = 48 * 60 * 60 * 1000;

/** Case, runs of whitespace and the ends do not make a different message. */
export function normalise(text: string): string {
  return text.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

/** `sha256(normalised text + recipient)`, where the recipient is a thread id or a profile urn. */
export function sendHash(text: string, recipient: string): string {
  return createHash("sha256")
    .update(`${normalise(text)}\n${recipient}`)
    .digest("hex");
}

/**
 * The entry that stops a send, or null. A `failed` entry does not stop a
 * retry (nothing reached the recipient); `pending`, `sent` and `unknown` do.
 */
export function recentSend(store: StateStore, hash: string, now: number): SentEntry | null {
  const found = store
    .read("sent")
    .entries.find(
      (entry) =>
        entry.hash === hash && entry.state !== "failed" && now - entry.at < GUARD_WINDOW_MS,
    );
  return found ?? null;
}

/** Writes (or moves on) the entry of a hash. */
export function recordSend(
  store: StateStore,
  hash: string,
  state: SentState,
  now: number,
  detail?: string,
): void {
  store.update("sent", (file) => {
    const others = file.entries.filter(
      (entry) => now - entry.at < KEEP_MS && !(entry.hash === hash && entry.state === "pending"),
    );
    const entry: SentEntry =
      detail === undefined ? { hash, at: now, state } : { hash, at: now, state, detail };
    return { entries: [...others, entry] };
  });
}
