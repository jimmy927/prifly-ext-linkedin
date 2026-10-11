/**
 * What the extension shows: a chip on the banner of each session that was
 * started from a thread, and nothing in the status bar (prifly keeps that bar
 * for itself). The Helper's state, which the status chip used to say, is
 * written by `statusChip` and shown on the launch board (`board.ts`).
 * `refresh` draws the session chips again, and says so once when the session
 * has just died.
 */

import type { Decoration } from "@prifly/extension-api";
import { type Ctx, helperState, LOGIN_URL } from "./context";
import { namesOf } from "./format";
import { cachedConversations, findCached, newMessages, threadEntry } from "./inbox";

export const STATUS_KEY = "status";
export const LAUNCH_ID = "conversation";

const OFFLINE_LABEL = {
  "not-installed": "LinkedIn: Helper not installed",
  "needs-pairing": "LinkedIn: Helper needs pairing",
  offline: "LinkedIn: Helper offline",
} as const;

export const SIGN_IN_LABEL = "Sign in to LinkedIn in your browser";

/** The number of conversations with something unread. */
export function unreadCount(ctx: Ctx): number {
  return cachedConversations(ctx).filter((each) => each.unread > 0).length;
}

/** The Helper's state as one chip's text; it is never shown as a chip, the board draws it as a row. */
export function statusChip(ctx: Ctx): Decoration {
  const base = { key: STATUS_KEY, icon: "linkedin", launcher: LAUNCH_ID } as const;
  const state = helperState(ctx);
  if (state !== "connected") {
    return {
      ...base,
      label: OFFLINE_LABEL[state],
      tone: "warning",
      details: [
        "The prifly Helper reaches LinkedIn through your own browser.",
        "Settings → Browser Helper",
      ],
    };
  }
  const blocked = ctx.client?.blocked() ?? null;
  if (blocked?.reason === "dead") {
    return {
      ...base,
      label: SIGN_IN_LABEL,
      tone: "warning",
      details: ["LinkedIn signed you out, so nothing is read or sent until you sign in again."],
      url: LOGIN_URL,
    };
  }
  if (blocked?.reason === "rate-limited") {
    return {
      ...base,
      label: "LinkedIn: paused",
      tone: "warning",
      details: ["LinkedIn answered 429 (too many requests); calls are paused for 12 hours."],
    };
  }
  const unread = unreadCount(ctx);
  return {
    ...base,
    label: `LinkedIn · ${unread} unread`,
    tone: unread > 0 ? "info" : "muted",
    details: [`${cachedConversations(ctx).length} conversations in the last read`],
  };
}

/** A session's title when prifly knows the session, else null. */
export function sessionTitle(ctx: Ctx, id: string): string | null {
  const api = ctx.api;
  if (api.features?.includes("session-lookup") === true && typeof api.session === "function") {
    return api.session(id)?.title ?? null;
  }
  return api.sessions().find((session) => session.id === id)?.title ?? null;
}

function chipFor(ctx: Ctx, threadId: string): Decoration {
  const conversation = findCached(ctx, threadId);
  const name =
    threadEntry(ctx, threadId)?.name ?? (conversation ? namesOf(conversation) : "thread");
  const fresh = newMessages(ctx, threadId).length;
  return {
    key: threadId,
    icon: "linkedin",
    label: `LinkedIn: ${name} · ${fresh} new`,
    tone: fresh > 0 ? "info" : "muted",
    details: [
      `The LinkedIn conversation with ${name}`,
      fresh > 0 ? `${fresh} new from them since the session was given the thread` : "Nothing new",
    ],
    launcher: LAUNCH_ID,
    actions: [
      { id: "open-thread", label: "Open thread in the browser" },
      {
        id: "bring-new",
        label: "Bring new messages into this session",
        disabled: fresh === 0,
      },
    ],
  };
}

/** The session chips and the board's glow, drawn from what is in hand now. Notifies once when the session dies. */
export function refresh(ctx: Ctx): void {
  const bySession: Record<string, Decoration[]> = {};
  for (const [threadId, sessionId] of Object.entries(ctx.store.read("sessions"))) {
    if (sessionTitle(ctx, sessionId) === null) continue;
    bySession[sessionId] = [...(bySession[sessionId] ?? []), chipFor(ctx, threadId)];
  }
  // The status bar stays empty: the Helper's state is a row on the launch board.
  ctx.api.show(bySession, []);
  const unread = unreadCount(ctx);
  ctx.api.flag(
    LAUNCH_ID,
    unread > 0 ? { tone: "info", hint: `${unread} unread LinkedIn conversations` } : null,
  );
  const dead = ctx.client?.blocked()?.reason === "dead";
  if (dead && !ctx.deadSeen) {
    // The 30 minutes to the next check count from the death.
    ctx.runs.lastRecoverAt = ctx.now();
    ctx.api.notify(
      `LinkedIn signed you out. ${SIGN_IN_LABEL}; prifly checks again every 30 minutes.`,
      {
        tone: "warning",
      },
    );
  }
  ctx.deadSeen = dead;
}
