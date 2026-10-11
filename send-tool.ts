/**
 * `linkedin_send_message`: draft first. The session proposes a text; prifly's
 * dialog shows it to the reader, who may edit it; only the confirmed text is
 * sent, through the client's guarded `send` (12 h duplicate refusal, `pending`
 * written before the fetch, an unknown answer never retried).
 */

import type { ExtensionTool } from "@prifly/extension-api";
import type { LinkedIn, SendArgs } from "./client";
import type { Ctx } from "./context";
import type { Message } from "./extract";
import { clip, namesOf, stamp } from "./format";
import { conversationOf, messagesOf } from "./inbox";
import { profileOf } from "./profiles";
import { text, tool } from "./tool-kit";

export const CANCELLED = "Not sent: the reader cancelled";

type Target = { send: Pick<SendArgs, "thread" | "profileUrn">; name: string; context: string };
type Resolved = { ok: true; target: Target } | { ok: false; message: string };

/** The last three messages, as the dialog's description. */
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
      context: `${read.card.headline}\nA new conversation: there are no earlier messages.`,
    },
  };
}

/** Sends what the reader confirmed, and says what went out. */
async function sendConfirmed(
  client: LinkedIn,
  args: SendArgs,
  name: string,
  draft: string,
): Promise<string> {
  if (args.text === "") return "Not sent: the reader emptied the text.";
  const sent = await client.send(args);
  if (!sent.ok) return sent.reason === "unknown" ? sent.message : `Not sent: ${sent.message}`;
  const changed =
    args.text === draft ? "" : "\n\nThe reader edited your draft; this is the text that went out.";
  return `Sent to ${name} on LinkedIn:\n\n${args.text}${changed}`;
}

export function sendTool(ctx: Ctx): ExtensionTool {
  return tool(
    ctx,
    {
      name: "linkedin_send_message",
      description:
        "Propose a LinkedIn message. The reader is shown the draft in a dialog and may edit it; nothing is sent unless they confirm, and what they confirmed is what goes. Reply in a thread with `thread`, or start a conversation with `profileUrl`. The same text to the same person is refused for 12 hours.",
      properties: {
        thread: { type: "string", description: "The thread id from linkedin_my_conversations." },
        profileUrl: { type: "string", description: "A linkedin.com/in/… url, to message first." },
        text: { type: "string", description: "The message, as you propose to send it." },
      },
      required: ["text"],
    },
    async (client, args, tctx) => {
      const draft = text(args, "text");
      const thread = text(args, "thread");
      const profile = text(args, "profileUrl");
      if (draft === "") return "Not sent: there is no text.";
      if (thread === "" && profile === "") return "Not sent: say which thread or profileUrl.";
      const resolved =
        thread !== ""
          ? await resolveThread(ctx, client, thread)
          : await resolveProfile(ctx, client, profile);
      if (!resolved.ok) return resolved.message;
      const { send, name, context } = resolved.target;
      const refused = client.sendRefusal({ ...send, text: draft });
      if (refused !== null) return `Not sent: ${refused.message}`;
      const edited = await ctx.api.dialog({
        sessionId: tctx.session,
        title: `Send on LinkedIn to ${name}`,
        description: context,
        text: draft,
        rows: 8,
        confirm: "Send on LinkedIn",
      });
      if (edited === null) return CANCELLED;
      return sendConfirmed(client, { ...send, text: edited.trim() }, name, draft);
    },
  );
}
