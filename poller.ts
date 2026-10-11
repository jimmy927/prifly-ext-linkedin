/**
 * The poller: keeps the board's cache fresh without the reader asking.
 *
 * A poll runs every `pollMinutes`, only inside the reader's active hours and
 * only while the Helper is connected and the session is alive. It reads one
 * page of the inbox and then the messages of the threads whose `lastAt`
 * differs from what was fetched for them, newest first, at most
 * `MOST_THREADS` a poll; the rest are still different next time and wait.
 * While the session is dead, a `/me` check runs every 30 minutes instead.
 */

import { refresh } from "./chips";
import { type Ctx, notReady } from "./context";
import type { Conversation } from "./extract";
import { saveThread } from "./inbox";
import { inActiveHours } from "./pace";

export const MOST_THREADS = 10;
export const RECOVER_MS = 30 * 60_000;
const TICK_MS = 60_000;

export type PollResult =
  | { ran: false; reason: string }
  | { ran: true; conversations: number; threads: number; waiting: number };

/** Threads whose last activity differs from what was fetched for them, newest first. */
function changed(ctx: Ctx, conversations: Conversation[]): Conversation[] {
  const threads = ctx.store.read("threads");
  return conversations
    .filter((each) => threads[each.threadId]?.at !== each.lastAt)
    .sort((a, b) => b.lastAt - a.lastAt);
}

/** Drops the messages of threads that left the inbox page, unless a session still follows them. */
function prune(ctx: Ctx, conversations: Conversation[]): void {
  const listed = new Set(conversations.map((each) => each.threadId));
  const followed = new Set(Object.keys(ctx.store.read("sessions")));
  ctx.store.update("threads", (threads) =>
    Object.fromEntries(
      Object.entries(threads).filter(([id]) => listed.has(id) || followed.has(id)),
    ),
  );
}

async function poll(ctx: Ctx): Promise<PollResult> {
  const client = ctx.client;
  if (client === null) return { ran: false, reason: "no Helper" };
  const listed = await client.conversations();
  ctx.runs.lastPollAt = ctx.now();
  if (!listed.ok) return { ran: false, reason: listed.message };
  const due = changed(ctx, listed.value.conversations);
  let fetched = 0;
  for (const conversation of due.slice(0, MOST_THREADS)) {
    // A dead or paused session, or a Helper that left, ends the poll at once.
    if (notReady(ctx) !== null) break;
    const read = await client.thread(conversation.threadId);
    if (read.ok) {
      saveThread(ctx, conversation, read.value.messages);
      fetched += 1;
    }
  }
  prune(ctx, listed.value.conversations);
  return {
    ran: true,
    conversations: listed.value.conversations.length,
    threads: fetched,
    waiting: Math.max(0, due.length - fetched),
  };
}

/**
 * One poll now. `force` (the board's "Check now") skips the active hours; the
 * Helper and the session are always required. A poll already running is
 * joined, not repeated.
 */
export async function pollNow(ctx: Ctx, options: { force?: boolean } = {}): Promise<PollResult> {
  const { activeFrom, activeTo } = ctx.settings();
  if (options.force !== true && !inActiveHours(new Date(ctx.now()), activeFrom, activeTo)) {
    return { ran: false, reason: "outside the active hours" };
  }
  const refusal = notReady(ctx);
  if (refusal !== null) return { ran: false, reason: refusal };
  if (ctx.runs.poll !== null) return (await ctx.runs.poll) as PollResult;
  const running = poll(ctx);
  ctx.runs.poll = running;
  try {
    return await running;
  } finally {
    ctx.runs.poll = null;
    refresh(ctx);
  }
}

/** One `/me` check that may go out although the session is dead; success brings it back. */
export async function recoverNow(ctx: Ctx): Promise<boolean> {
  if (ctx.client === null || ctx.helper?.status().state !== "connected") return false;
  ctx.runs.lastRecoverAt = ctx.now();
  const checking = ctx.runs.recover ?? ctx.client.recover();
  ctx.runs.recover = checking;
  try {
    return (await checking).ok;
  } finally {
    ctx.runs.recover = null;
    refresh(ctx);
  }
}

/** What the timer does each minute: a poll when it is due, or the dead session's 30-minute check. */
export async function tick(ctx: Ctx): Promise<void> {
  if (ctx.client === null || ctx.helper?.status().state !== "connected") return;
  const now = ctx.now();
  if (ctx.client.blocked()?.reason === "dead") {
    if (now - ctx.runs.lastRecoverAt >= RECOVER_MS) await recoverNow(ctx);
    return;
  }
  if (now - ctx.runs.lastPollAt >= ctx.settings().pollMinutes * 60_000) await pollNow(ctx);
}

/** Starts the timer, with a first tick now; the returned function stops it. */
export function startPoller(ctx: Ctx): () => void {
  const run = () => {
    tick(ctx).catch((caught: unknown) => {
      ctx.api.log("poll_failed", {
        message: caught instanceof Error ? caught.message : String(caught),
      });
    });
  };
  const timer = setInterval(run, TICK_MS);
  run();
  return () => clearInterval(timer);
}
