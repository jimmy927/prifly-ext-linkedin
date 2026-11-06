/**
 * The plugin's one line in Settings → Extensions (`api.status`):
 * "Connected through Chrome 154 · 812 connections · 3 unread · checked 14:02",
 * or what is missing. It is drawn only from what tool calls already read, and
 * redrawn after each one. Nothing here ever asks LinkedIn: with no session
 * using a LinkedIn tool, nothing goes to linkedin.com (no timer, no refresh
 * at activation or when the Helper connects). A signed-out stop that a call
 * met shows until the next `linkedin_me` clears it.
 */

import { type Ctx, helperState } from "./context";

/** Local time of day, `HH:MM`. */
function clock(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** The line, from what is held now: no call is made. */
export function statusLine(ctx: Ctx): string {
  const state = helperState(ctx);
  if (state === "not-installed") return "prifly Helper not installed";
  if (state === "needs-pairing") return "prifly Helper needs pairing";
  if (state === "offline") return "prifly Helper offline";
  const blocked = ctx.client?.blocked() ?? null;
  if (blocked?.reason === "dead") return "Signed out of LinkedIn: sign in in your browser";
  if (blocked?.reason === "rate-limited") return "LinkedIn asked to slow down: paused for now";
  const { checkedAt, browser: seen, connections } = ctx.store.read("status");
  if (checkedAt === undefined) {
    return "Not checked yet: asks LinkedIn only when a session uses a LinkedIn tool";
  }
  const live = ctx.helper?.status().browser ?? "";
  const browser = live !== "" ? live : (seen ?? "");
  const parts = [`Connected through ${browser === "" ? "your browser" : browser}`];
  if (connections !== undefined) parts.push(`${connections} connections`);
  const cache = ctx.store.read("cache");
  if (cache.fetchedAt > 0) {
    parts.push(`${cache.conversations.filter((each) => each.unread > 0).length} unread`);
  }
  parts.push(`checked ${clock(checkedAt)}`);
  return parts.join(" · ");
}

/** Sets the line from what is held now. */
export function drawStatus(ctx: Ctx): void {
  ctx.api.status?.(statusLine(ctx));
}
