/**
 * "From a LinkedIn conversation…": the inbox as a board. `choices` answers
 * from the poller's cache and never from the network, since it is called on
 * every keystroke; `open`, `launch` and `action` may ask LinkedIn, because the
 * reader just did something on purpose.
 */

import type {
  ActionPicked,
  Launch,
  LaunchBoard,
  LaunchChoice,
  LaunchItem,
} from "@prifly/extension-api";
import { refresh, sessionTitle, statusChip, unreadCount } from "./chips";
import { type Ctx, HELPER_LINES, helperState, LOGIN_URL, MESSAGING_URL } from "./context";
import type { Conversation } from "./extract";
import { ago, COLUMNS, clip, columnOf, firstName, namesOf, threadUrl, titleOf } from "./format";
import {
  cachedConversations,
  conversationOf,
  markSeen,
  messagesOf,
  newMessages,
  threadEntry,
} from "./inbox";
import { launchPrompt, SEND_RULE, sessionName } from "./launch-prompt";
import { SITE } from "./pace";
import { pollNow, recoverNow } from "./poller";

const KEY = {
  check: "action:check-now",
  messaging: "action:open-messaging",
  helper: "setup:helper",
  signIn: "setup:sign-in",
} as const;

export const SET_UP_HELPER = "Set up the prifly Helper";
export const SIGN_IN = "Sign in to LinkedIn in your browser";

function sessionOf(ctx: Ctx, threadId: string): { id: string; title: string } | null {
  const id = ctx.store.read("sessions")[threadId];
  if (id === undefined) return null;
  const title = sessionTitle(ctx, id);
  return title === null ? null : { id, title };
}

/** The card of one conversation. */
export function cardOf(ctx: Ctx, conversation: Conversation): LaunchChoice {
  const now = ctx.now();
  const person = conversation.people[0];
  const sender = conversation.lastFromMe ? "You" : firstName(person?.name ?? "They");
  const started = sessionOf(ctx, conversation.threadId);
  const count = threadEntry(ctx, conversation.threadId)?.messages.length ?? 0;
  const stripes: NonNullable<LaunchChoice["stripes"]> = [];
  if (conversation.unread > 0) stripes.push("blue");
  if (conversation.inmail) stripes.push("purple");
  const detail = `${sender}: ${clip(conversation.snippet, 80)} · ${ago(conversation.lastAt, now)}`;
  return {
    key: conversation.threadId,
    title: titleOf(namesOf(conversation), person?.headline ?? ""),
    group: columnOf(conversation, now),
    detail: started === null ? detail : `Already a session: “${clip(started.title, 50)}”`,
    url: threadUrl(conversation.threadId),
    stripes,
    people: conversation.people.map((each) => each.name),
    ...(count > 0 ? { badges: { comments: count } } : {}),
    ...(started === null
      ? {}
      : {
          started: true,
          input: {
            title: `Already a session: “${clip(started.title, 50)}”. Type “again” to start another one anyway.`,
            placeholder: "again",
          },
        }),
  };
}

function matches(conversation: Conversation, words: string): boolean {
  if (words === "") return true;
  const haystack = [
    ...conversation.people.flatMap((person) => [person.name, person.headline]),
    conversation.snippet,
  ]
    .join(" ")
    .toLowerCase();
  return words.split(/\s+/).every((word) => haystack.includes(word));
}

/** The rows of a launcher that cannot show a board yet. */
function notReadyRows(ctx: Ctx): LaunchChoice[] | null {
  const state = helperState(ctx);
  if (state !== "connected") {
    return [
      { key: KEY.helper, title: SET_UP_HELPER, detail: HELPER_LINES[state], tone: "warning" },
    ];
  }
  if (ctx.client?.blocked()?.reason === "dead") {
    return [
      {
        key: KEY.signIn,
        title: SIGN_IN,
        detail: "LinkedIn signed you out. Sign in, then pick this row to check again.",
        tone: "warning",
      },
    ];
  }
  return null;
}

/**
 * What the status chip said, as the first row under the board: whether the
 * Helper is connected, how many are unread, or that LinkedIn is paused. The
 * not-paired and signed-out states are the board's own list (`notReadyRows`).
 */
function helperRow(ctx: Ctx): LaunchChoice {
  const chip = statusChip(ctx);
  if (ctx.client?.blocked()?.reason === "rate-limited") {
    return {
      key: KEY.helper,
      title: chip.label,
      detail: chip.details[0] ?? "",
      tone: "warning",
      group: "prifly",
    };
  }
  const unread = unreadCount(ctx);
  return {
    key: KEY.helper,
    title: "prifly Helper connected",
    detail: `${unread} unread · ${chip.details[0] ?? ""}`,
    tone: unread > 0 ? "info" : "muted",
    group: "prifly",
  };
}

export function choices(ctx: Ctx, query: string): LaunchChoice[] | LaunchBoard {
  const rows = notReadyRows(ctx);
  if (rows !== null) return rows;
  const words = query.trim().toLowerCase();
  const items = cachedConversations(ctx)
    .filter((each) => matches(each, words))
    .sort((a, b) => b.lastAt - a.lastAt)
    .map((each) => cardOf(ctx, each));
  return {
    columns: COLUMNS.map(({ id, name }) => ({ id, name })),
    items,
    actions: [
      helperRow(ctx),
      { key: KEY.check, title: "Check for new messages now", group: "prifly", tone: "muted" },
      {
        key: KEY.messaging,
        title: "Open LinkedIn messaging in the browser",
        group: "prifly",
        tone: "muted",
      },
    ],
  };
}

/** One thread, read whole: the person and the messages. */
export async function open(ctx: Ctx, key: string): Promise<LaunchItem> {
  const conversation = await requireConversation(ctx, key);
  const client = ctx.client;
  if (client === null) throw new Error(HELPER_LINES["not-installed"]);
  const messages = await messagesOf(ctx, client, conversation);
  const column = columnOf(conversation, ctx.now());
  const person = conversation.people[0];
  return {
    title: titleOf(namesOf(conversation), person?.headline ?? ""),
    url: threadUrl(conversation.threadId),
    column,
    columnName: COLUMNS.find((each) => each.id === column)?.name ?? "",
    people: conversation.people.map((each) => each.name),
    markdown: person?.headline ?? "",
    notes: messages.ok
      ? messages.value.map((m) => ({
          by: m.fromMe ? `${m.from} (you)` : m.from,
          at: new Date(m.at).toISOString(),
          text: m.text,
        }))
      : [{ by: "prifly", text: `Could not read the messages: ${messages.message}` }],
  };
}

async function requireConversation(ctx: Ctx, key: string): Promise<Conversation> {
  if (ctx.client === null) throw new Error(HELPER_LINES["not-installed"]);
  const found = await conversationOf(ctx, ctx.client, key);
  if (!found.ok) throw new Error(found.message);
  return found.value;
}

/** Opens a page in the reader's browser through the Helper; false when it cannot. */
async function openInBrowser(ctx: Ctx, url: string): Promise<boolean> {
  if (ctx.helper === null || helperState(ctx) !== "connected") return false;
  try {
    await ctx.helper.tab(url, { match: "exact", active: true, site: SITE });
    return true;
  } catch {
    return false;
  }
}

async function runRow(ctx: Ctx, key: string): Promise<Launch | null> {
  if (key === KEY.helper) {
    const state = helperState(ctx);
    return {
      prompt: "",
      message:
        state === "connected"
          ? `The Helper is connected. ${statusChip(ctx).details.join(" ")}`
          : HELPER_LINES[state],
    };
  }
  if (key === KEY.signIn) {
    const back = await recoverNow(ctx);
    return {
      prompt: "",
      message: back
        ? "Signed in again: LinkedIn is back."
        : `Still signed out. ${SIGN_IN} (${LOGIN_URL}), then pick this again.`,
    };
  }
  if (key === KEY.check) {
    const done = await pollNow(ctx, { force: true });
    if (!done.ran) return { prompt: "", message: `Not checked: ${done.reason}` };
    const unread = cachedConversations(ctx).filter((each) => each.unread > 0).length;
    return {
      prompt: "",
      message: `Checked ${done.conversations} conversations; ${unread} unread.`,
    };
  }
  if (key === KEY.messaging) {
    const opened = await openInBrowser(ctx, MESSAGING_URL);
    return {
      prompt: "",
      message: opened
        ? "Opened LinkedIn messaging in your browser."
        : `Open ${MESSAGING_URL} in your browser.`,
    };
  }
  return null;
}

/** The session a picked thread starts, or the step a board row takes. */
export async function launch(
  ctx: Ctx,
  key: string,
  input: string,
  how?: { again: boolean },
): Promise<Launch> {
  const row = await runRow(ctx, key);
  if (row !== null) return row;
  const conversation = await requireConversation(ctx, key);
  const already = sessionOf(ctx, conversation.threadId);
  if (already !== null && input === "" && how?.again !== true) {
    return {
      prompt: "",
      message: `“${clip(namesOf(conversation), 60)}” is already a session: “${already.title}”. Pick it on the board and type “again” to start another one anyway.`,
    };
  }
  if (ctx.client === null) throw new Error(HELPER_LINES["not-installed"]);
  const messages = await messagesOf(ctx, ctx.client, conversation);
  if (!messages.ok) throw new Error(messages.message);
  return { prompt: launchPrompt(conversation, messages.value), name: sessionName(conversation) };
}

/** Which session a thread became, and that it has been given everything up to now. */
export function launched(ctx: Ctx, key: string, sessionId: string): void {
  const conversation = cachedConversations(ctx).find((each) => each.threadId === key);
  ctx.store.update("sessions", (all) => ({ ...all, [key]: sessionId }));
  markSeen(ctx, key, conversation === undefined ? undefined : namesOf(conversation));
  refresh(ctx);
}

/** A session chip's menu. Thread chips are keyed by the thread id. */
export async function action(
  ctx: Ctx,
  key: string,
  actionId: string,
  _picked?: ActionPicked,
): Promise<string | undefined> {
  if (actionId === "open-thread") {
    const url = threadUrl(key);
    return (await openInBrowser(ctx, url))
      ? "Opened the thread in your browser."
      : `Open ${url} in your browser.`;
  }
  if (actionId === "bring-new") return bringNew(ctx, key);
  return undefined;
}

async function bringNew(ctx: Ctx, key: string): Promise<string> {
  const sessionId = ctx.store.read("sessions")[key];
  const conversation = cachedConversations(ctx).find((each) => each.threadId === key);
  if (sessionId === undefined || conversation === undefined || ctx.client === null) {
    return "This thread is not followed by a session any more.";
  }
  const fresh = await ctx.client.thread(key);
  if (fresh.ok) {
    ctx.store.update("threads", (all) => {
      const entry = all[key];
      return entry === undefined
        ? all
        : { ...all, [key]: { ...entry, messages: fresh.value.messages } };
    });
  }
  const unseen = newMessages(ctx, key);
  if (unseen.length === 0) return "Nothing new in that thread.";
  const lines = unseen.map((m) => `${m.from}: ${m.text === "" ? "(no text)" : m.text}`).join("\n");
  const sent = await ctx.api.prompt(
    sessionId,
    `${unseen.length} new LinkedIn message${unseen.length === 1 ? "" : "s"} in this thread:\n\n${lines}\n\n${SEND_RULE}`,
  );
  if (!sent.delivered) return "The session did not take the messages.";
  markSeen(ctx, key);
  refresh(ctx);
  return `Brought ${unseen.length} new message${unseen.length === 1 ? "" : "s"} into the session.`;
}
