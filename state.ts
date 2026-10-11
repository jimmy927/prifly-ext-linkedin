/**
 * What the extension remembers between runs: small JSON files under
 * `<api.folder>/state/`. Each write goes to a temp file and is renamed over
 * the real one, so a crash leaves the old file or the new one, never half of
 * either. A file that is missing or does not parse reads as its default.
 *
 * The CSRF token (JSESSIONID) is never stored here: it stays in memory.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Conversation, Me, Message, ProfileCard } from "./extract";

/** Calls counted today, and when the last of a rate-limited kind went out. */
export type Ledger = {
  /** Local calendar day, `YYYY-MM-DD`. */
  day: string;
  counts: { profile: number; search: number; send: number };
  lastAt: { search: number; send: number };
};

export type SentState = "pending" | "sent" | "failed" | "unknown";

/** One send, keyed by `sha256(normalised text + recipient)`. */
export type SentEntry = { hash: string; at: number; state: SentState; detail?: string };

/** `dead` after a sign-out answer, `pausedUntil` (epoch ms) after a 429. */
export type SessionFile = { dead?: { at: number; status: number }; pausedUntil?: number };

export type QueryIdEntry = { id: string; capturedAt: string; source: string; stale: boolean };

export type QueryIdsFile = {
  search: QueryIdEntry;
  profile: QueryIdEntry;
  /** Epoch ms of the last capture attempt, so a failing one is not repeated on every call. */
  triedAt?: number;
  /** Why the last capture could not read a page (user scripts off, tab closed ...), if it could not. */
  captureError?: string;
};

export type CacheFile = { fetchedAt: number; conversations: Conversation[]; me?: Me };

/** thread id to the session that was started from it. */
export type SessionsFile = Record<string, string>;

/**
 * What the poller last read of one thread: the messages as of `at` (the
 * conversation's `lastAt` then), the name of the person for a session's chip,
 * and `seenAt`, the time of the last message a session was given.
 */
export type ThreadEntry = { at: number; messages: Message[]; name?: string; seenAt?: number };

/** Profiles read lately, by vanity name, so a person is not asked for twice in 7 days. */
export type ProfilesFile = Record<string, { at: number; card: ProfileCard }>;

export type Files = {
  ledger: Ledger;
  sent: { entries: SentEntry[] };
  session: SessionFile;
  "query-ids": QueryIdsFile | null;
  cache: CacheFile;
  sessions: SessionsFile;
  threads: Record<string, ThreadEntry>;
  profiles: ProfilesFile;
};

function defaults(): Files {
  return {
    ledger: { day: "", counts: { profile: 0, search: 0, send: 0 }, lastAt: { search: 0, send: 0 } },
    sent: { entries: [] },
    session: {},
    "query-ids": null,
    cache: { fetchedAt: 0, conversations: [] },
    sessions: {},
    threads: {},
    profiles: {},
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class StateStore {
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  private path(name: keyof Files): string {
    return join(this.dir, `${name}.json`);
  }

  /** The file's content, or its default when it is missing, unreadable or not an object. */
  read<K extends keyof Files>(name: K): Files[K] {
    const fallback = defaults()[name];
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.path(name), "utf8"));
      if (!isRecord(parsed)) return fallback;
      // Defaults first, so a file written by an older version gains the fields added since.
      return (fallback === null ? parsed : { ...fallback, ...parsed }) as Files[K];
    } catch {
      return fallback;
    }
  }

  /** Writes the file whole, atomically. */
  write<K extends keyof Files>(name: K, value: Files[K]): void {
    mkdirSync(this.dir, { recursive: true });
    const target = this.path(name);
    const temp = `${target}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(value, null, 1)}\n`);
    renameSync(temp, target);
  }

  /** Reads the file, lets `change` edit it, writes the result back. */
  update<K extends keyof Files>(name: K, change: (value: Files[K]) => Files[K]): Files[K] {
    const next = change(this.read(name));
    this.write(name, next);
    return next;
  }
}

/** The state folder of an extension whose `api.folder` is `folder`. */
export function storeIn(folder: string): StateStore {
  return new StateStore(join(folder, "state"));
}
