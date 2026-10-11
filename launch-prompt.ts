/** The first prompt of a session started from a LinkedIn conversation. */

import type { Conversation, Message } from "./extract";
import { messagesMarkdown, namesOf, slug, threadUrl } from "./format";
import { profileUrl } from "./profiles";

/** `li-sofia-lindqvist`: the session's name, from the other person's. */
export function sessionName(conversation: Conversation): string {
  const part = slug(namesOf(conversation));
  return part === "" ? "li-conversation" : `li-${part}`;
}

export const SEND_RULE = "Reply only through linkedin_send_message; it shows the reader the draft.";

/**
 * The thread as Markdown, who it is with (name, headline and profile url from
 * the conversation itself, so no profile is fetched), and where it lives.
 */
export function launchPrompt(conversation: Conversation, messages: Message[]): string {
  const people = conversation.people.map((person) => {
    const link = person.vanity === "" ? "" : ` — ${profileUrl(person.vanity)}`;
    return `- ${person.name}${person.headline === "" ? "" : `, ${person.headline}`}${link}`;
  });
  return [
    `This session starts from the reader's LinkedIn conversation with ${namesOf(conversation)}.`,
    "",
    "## Who",
    ...people,
    "",
    `Thread: ${threadUrl(conversation.threadId)} (thread id ${conversation.threadId})`,
    "",
    `## The conversation, oldest first (${messages.length} messages)`,
    "",
    messages.length === 0 ? "(no messages were read)" : messagesMarkdown(messages),
    "",
    "The linkedin_* tools read more of this thread, other threads and profiles when the reader asks.",
    SEND_RULE,
  ].join("\n");
}
