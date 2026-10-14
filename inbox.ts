/**
 * The inbox as the extension has it in hand: the conversations last read, and
 * for each the messages fetched when the thread last changed. A tool that
 * needs a thread's messages asks `messagesOf`, which fetches only when the
 * kept ones are older than the conversation's last activity.
 */

import type { LinkedIn } from "./client";
import type { Ctx } from "./context";
import type { Conversation, Message } from "./extract";
import type { Result } from "./failure";
import { threadIdOf } from "./ids";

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

/** The latest messages of a conversation: the kept ones while they are current, else fetched. */
export async function messagesOf(
  ctx: Ctx,
  client: LinkedIn,
  conversation: Conversation,
): Promise<Result<Message[]>> {
  const entry = ctx.store.read("threads")[conversation.threadId];
  if (entry !== undefined && entry.at === conversation.lastAt) {
    return { ok: true, value: entry.messages };
  }
  const read = await client.thread(conversation.threadId);
  if (!read.ok) return read;
  ctx.store.update("threads", (threads) => ({
    ...threads,
    [conversation.threadId]: { at: conversation.lastAt, messages: read.value.messages },
  }));
  return { ok: true, value: read.value.messages };
}
