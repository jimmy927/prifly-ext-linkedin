/**
 * Who a send is addressed to. A reply in a 1:1 thread goes to the other
 * person's profile urn in `hostRecipientUrns`, ODI's proven form, which
 * LinkedIn files into the existing conversation. Only a group thread (more
 * than one other person) uses `conversationUrn` in the message, a form that
 * is UNVERIFIED against LinkedIn: ODI never sent it.
 */

import type { Conversation } from "./extract";
import type { SendTarget } from "./voyager";

export type TargetLookup = { kind: "target"; target: SendTarget } | { kind: "missing" };

/** The target for `threadId` among `conversations`, or `missing` when the thread is not among them. */
export function targetFor(
  threadId: string,
  conversations: readonly Conversation[],
  conversationUrn: string,
): TargetLookup {
  const found = conversations.find((each) => each.threadId === threadId || each.urn === threadId);
  const [only, ...others] = found?.people ?? [];
  if (only === undefined) return { kind: "missing" };
  if (others.length === 0 && only.urn !== "") {
    return { kind: "target", target: { recipientProfileUrn: only.urn } };
  }
  // Group thread: unverified against LinkedIn (see above).
  return { kind: "target", target: { conversationUrn } };
}
