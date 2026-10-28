/**
 * `linkedin_send_message`: the session writes the text; prifly's confirm card
 * shows the reader exactly that text and who it goes to; only on Confirm is
 * it sent, through the client's guarded `send` (12 h duplicate refusal,
 * `pending` written before the fetch, an unknown answer never retried).
 */

import type { ExtensionTool } from "@prifly/extension-api";
import type { LinkedIn, SendArgs } from "./client";
import type { Ctx } from "./context";
import type { Message } from "./extract";
import { clip, namesOf, stamp } from "./format";
import { conversationOf, messagesOf } from "./inbox";
import { profileOf } from "./profiles";
import { CANCELLED, confirmedText, text, tool } from "./tool-kit";

export { CANCELLED };

type Target = { send: Pick<SendArgs, "thread" | "profileUrn">; name: string; context: string };
type Resolved = { ok: true; target: Target } | { ok: false; message: string };

/** The ids a message goes to, for the card's Details. */
function targetIds(send: Target["send"]): string {
  return send.thread === undefined ? `Profile: ${send.profileUrn}` : `Thread: ${send.thread}`;
}

/** The last three messages, for the card. */
function lastThree(messages: Message[]): string {
  return messages
    .slice(-3)
    .map(
      (m) =>
        `${m.fromMe ? "You" : m.from} (${stamp(m.at)}): ${m.text === "" ? "(no text)" : clip(m.text, 300)}`,
    )
    .join("\n");
}

async function resolveThread(ctx: Ctx, client: LinkedIn, thread: string): Promise<Resolved> {
  const found = await conversationOf(ctx, client, thread);
  if (!found.ok) return { ok: false, message: `Not sent: ${found.message}` };
  const read = await messagesOf(ctx, client, found.value);
  const context = read.ok
    ? lastThree(read.value)
    : `Last message: ${clip(found.value.snippet, 300)}`;
  return {
    ok: true,
    target: { send: { thread: found.value.threadId }, name: namesOf(found.value), context },
  };
}

async function resolveProfile(ctx: Ctx, client: LinkedIn, profile: string): Promise<Resolved> {
  const read = await profileOf(ctx, client, profile);
  if (!read.ok) return { ok: false, message: `Not sent: ${read.message}` };
  if (!read.card.urn.startsWith("urn:li:fsd_profile:")) {
    return { ok: false, message: "Not sent: that profile gave no id to message." };
  }
  return {
    ok: true,
    target: {
      send: { profileUrn: read.card.urn },
      name: read.card.name,
      context: "A new conversation: there are no earlier messages.",
    },
  };
}

/** The recipient: a thread when given, else a profile. */
function resolve(ctx: Ctx, client: LinkedIn, thread: string, profile: string): Promise<Resolved> {
  if (thread !== "") return resolveThread(ctx, client, thread);
  if (profile !== "") return resolveProfile(ctx, client, profile);
  return Promise.resolve({ ok: false, message: "Not sent: say which thread or profileUrl." });
}

export function sendTool(ctx: Ctx): ExtensionTool {
  return tool(
    ctx,
    {
      name: "linkedin_send_message",
      description:
        "Send a LinkedIn message. The reader is first shown the exact text and the recipient on a confirm card, where they may edit the text; nothing is sent unless they confirm, and what they confirm is what goes out. Reply in a thread with `thread`, or start a conversation with `profileUrl`. The same text to the same person is refused for 12 hours.",
      properties: {
        thread: { type: "string", description: "The thread id from linkedin_my_conversations." },
        profileUrl: { type: "string", description: "A linkedin.com/in/… url, to message first." },
        text: { type: "string", description: "The message, exactly as it should go." },
      },
      required: ["text"],
    },
    async (client, args) => {
      const draft = text(args, "text");
      if (draft === "") return "Not sent: there is no text.";
      const resolved = await resolve(ctx, client, text(args, "thread"), text(args, "profileUrl"));
      if (!resolved.ok) return resolved.message;
      const { send, name, context } = resolved.target;
      const refused = client.sendRefusal({ ...send, text: draft });
      if (refused !== null) return `Not sent: ${refused.message}`;
      const title = "Send a LinkedIn message";
      const summary = `Send a LinkedIn message to ${name}.`;
      const answered = await confirmedText(
        ctx,
        {
          title,
          summary,
          content: `To: ${name}\n\n${draft}\n\nEarlier in the conversation:\n${context}`,
          details: targetIds(send),
        },
        {
          title,
          summary,
          details: `${targetIds(send)}\n\nEarlier in the conversation:\n${context}`,
        },
        draft,
      );
      if (answered === null) return CANCELLED;
      const final = answered.trim();
      if (final === "") return "Not sent: you emptied the text, so there is nothing to send.";
      // `send` runs the guards (12 h duplicate, limits) on the text that goes out: the edited one.
      const sent = await client.send({ ...send, text: final });
      if (!sent.ok) return sent.reason === "unknown" ? sent.message : `Not sent: ${sent.message}`;
      return sentAnswer(name, draft, final);
    },
  );
}

/** What a sent message answers: the text, and that the reader changed it when they did. */
function sentAnswer(name: string, draft: string, final: string): string {
  if (final === draft) return `Sent to ${name} on LinkedIn:\n\n${draft}`;
  return `Sent to ${name} on LinkedIn. The reader edited the text on the card; this is what went out:\n\n${final}`;
}
