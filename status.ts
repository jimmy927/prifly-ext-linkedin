/**
 * The plugin's one line in Settings → Extensions (`api.status`):
 * "Connected through Chrome 154 · 812 connections · 3 unread", or what is
 * missing. It is drawn from what the extension already holds after every
 * tool call, and asks LinkedIn at most every 15 minutes: the inbox's first
 * page (when no tool read it lately) and, once a day, the connection count.
 * While the session is signed out, that check is the one `/me` that may
 * bring it back.
 */

import { type Ctx, helperState } from "./context";
import { connectionCount } from "./network";

export const STATUS_EVERY_MS = 15 * 60_000;
const COUNT_EVERY_MS = 24 * 60 * 60_000;

/** The line, from what is held now: no call is made. */
export function statusLine(ctx: Ctx): string {
  const state = helperState(ctx);
  if (state === "not-installed") return "prifly Helper not installed";
  if (state === "needs-pairing") return "prifly Helper needs pairing";
  if (state === "offline") return "prifly Helper offline";
  const blocked = ctx.client?.blocked() ?? null;
  if (blocked?.reason === "dead") return "Signed out of LinkedIn: sign in in your browser";
  if (blocked?.reason === "rate-limited") return "LinkedIn asked to slow down: paused for now";
  const browser = ctx.helper?.status().browser ?? "";
  const parts = [`Connected through ${browser === "" ? "your browser" : browser}`];
  const { connections } = ctx.store.read("status");
  if (connections !== undefined) parts.push(`${connections} connections`);
  const cache = ctx.store.read("cache");
  if (cache.fetchedAt > 0) {
    parts.push(`${cache.conversations.filter((each) => each.unread > 0).length} unread`);
  }
  return parts.join(" · ");
}

/** Sets the line from what is held now. */
export function drawStatus(ctx: Ctx): void {
  ctx.api.status?.(statusLine(ctx));
}

async function check(ctx: Ctx): Promise<void> {
  const client = ctx.client;
  if (client === null) return;
  const blocked = client.blocked();
  if (blocked?.reason === "dead") {
    await client.recover();
    return;
  }
  if (blocked !== null) return;
  const now = ctx.now();
  if (now - ctx.store.read("cache").fetchedAt >= STATUS_EVERY_MS) await client.conversations();
  if (now - (ctx.store.read("status").connectionsAt ?? 0) >= COUNT_EVERY_MS) {
    await connectionCount(client);
  }
}

/**
 * Asks LinkedIn for what the line shows, unless it did within 15 minutes or
 * the Helper is not connected, then draws it. A failure is only logged: the
 * line then says what holds (signed out, paused).
 */
export function refreshStatus(ctx: Ctx): Promise<void> {
  if (ctx.status.running !== null) return ctx.status.running;
  if (helperState(ctx) !== "connected" || ctx.now() - ctx.status.checkedAt < STATUS_EVERY_MS) {
    drawStatus(ctx);
    return Promise.resolve();
  }
  ctx.status.checkedAt = ctx.now();
  ctx.status.running = check(ctx)
    .catch((caught: unknown) => {
      ctx.api.log("status_failed", {
        message: caught instanceof Error ? caught.message : String(caught),
      });
    })
    .finally(() => {
      ctx.status.running = null;
      drawStatus(ctx);
    });
  return ctx.status.running;
}
