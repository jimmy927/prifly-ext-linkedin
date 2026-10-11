/** Pure helpers for the ids that LinkedIn's urls and threads carry. */

import type { Me } from "./extract";

/** A vanity name out of a profile url, or the text as given. */
export function vanityFrom(urlOrVanity: string): string {
  const match = /\/in\/([^/?#]+)/.exec(urlOrVanity);
  const raw = (match?.[1] ?? urlOrVanity).trim();
  try {
    return decodeURIComponent(raw);
  } catch {
    // A malformed %-escape: keep the text as it is, the way extract.ts does.
    return raw;
  }
}

/** The bare thread id of a thread id or a full `urn:li:msg_conversation:(<mailbox>,<id>)`. */
export function threadIdOf(thread: string): string {
  return /^urn:li:msg_conversation:\(.*,([^,)]+)\)$/.exec(thread)?.[1] ?? thread;
}

/** The full conversation urn of a thread id; a full urn is passed through. */
export function conversationUrn(me: Me, threadId: string): string {
  return threadId.startsWith("urn:li:msg_conversation:")
    ? threadId
    : `urn:li:msg_conversation:(${me.mailboxUrn},${threadId})`;
}

/** What a send's duplicate guard hashes: the bare thread id, so a thread id and its full urn are one recipient. */
export function recipientOf(args: { thread?: string; profileUrn?: string }): string {
  return args.thread !== undefined ? threadIdOf(args.thread) : (args.profileUrn ?? "");
}
