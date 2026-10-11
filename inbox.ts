/**
 * The inbox as the extension has it in hand: the conversations the poller
 * last read, and for each the messages it fetched when the thread changed.
 * The board answers from here and never from the network; a tool or a launch
 * that needs a thread's messages asks `messagesOf`, which fetches only when
 * the cached ones are older than the conversation's last activity.
 */

import type { LinkedIn } from "./client";
import type { Ctx } from "./context";
import type { Conversation, Message } from "./extract";
import type { Result } from "./failure";
import { threadIdOf } from "./ids";
import type { ThreadEntry } from "./state";

export function cachedConversations(ctx: Ctx): Conversation[] {
  return ctx.store.read("cache").conversations;
}

/** A conversation in the cache by thread id or full urn. */
export function findCached(ctx: Ctx, thread: string): Conversation | undefined {
  const id = threadIdOf(thread);
  return cachedConversations(ctx).find((each) => each.threadId === id);
}

/** A conversation by thread id: from the cache, else after one fresh read of the inbox. */
export async function conversationOf(
  ctx: Ctx,
  client: LinkedIn,
  thread: string,
): Promise<Result<Conversation>> {
  const known = findCached(ctx, thread);
  if (known !== undefined) return { ok: true, value: known };
  const listed = await client.conversations();
  if (!listed.ok) return listed;
  const found = findCached(ctx, thread);
  if (found !== undefined) return { ok: true, value: found };
  return {
    ok: false,
    reason: "error",
    message: "That thread is not in the inbox: take its id from linkedin_my_conversations.",
  };
}

export function threadEntry(ctx: Ctx, threadId: string): ThreadEntry | undefined {
  return ctx.store.read("threads")[threadId];
}

/** Keeps a thread's messages as of the conversation's `lastAt`; the session's marks stay. */
export function saveThread(ctx: Ctx, conversation: Conversation, messages: Message[]): void {
  ctx.store.update("threads", (threads) => ({
    ...threads,
    [conversation.threadId]: {
      ...threads[conversation.threadId],
      at: conversation.lastAt,
      messages,
    },
  }));
}

/** The latest messages of a conversation: the cached ones while they are current, else fetched. */
export async function messagesOf(
  ctx: Ctx,
  client: LinkedIn,
  conversation: Conversation,
): Promise<Result<Message[]>> {
  const entry = threadEntry(ctx, conversation.threadId);
  if (entry !== undefined && entry.at === conversation.lastAt) {
    return { ok: true, value: entry.messages };
  }
  const read = await client.thread(conversation.threadId);
  if (!read.ok) return read;
  saveThread(ctx, conversation, read.value.messages);
  return { ok: true, value: read.value.messages };
}

/** The messages from the other side that arrived after the last one a session was given. */
export function newMessages(ctx: Ctx, threadId: string): Message[] {
  const entry = threadEntry(ctx, threadId);
  if (entry === undefined || entry.seenAt === undefined) return [];
  const seenAt = entry.seenAt;
  return entry.messages.filter((message) => !message.fromMe && message.at > seenAt);
}

/** Records that a session has been given everything up to the thread's latest message. */
export function markSeen(ctx: Ctx, threadId: string, name?: string): void {
  ctx.store.update("threads", (threads) => {
    const entry = threads[threadId];
    if (entry === undefined) return threads;
    const latest = entry.messages.reduce((most, message) => Math.max(most, message.at), 0);
    return {
      ...threads,
      [threadId]: { ...entry, seenAt: latest, ...(name === undefined ? {} : { name }) },
    };
  });
}
