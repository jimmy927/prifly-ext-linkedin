/**
 * The network tools: the connection count and list, received invitations,
 * and sending an invitation, which the reader confirms on a card first.
 */

import type { ConfirmSpec, ExtensionTool } from "@prifly/extension-api";
import type { LinkedIn } from "./client";
import type { Ctx } from "./context";
import type { ProfileCard } from "./extract";
import { connectionCount, connections, invitations, sendInvitation } from "./network";
import { profileOf, profileUrl } from "./profiles";
import { CONNECTIONS_PAGE, INVITE_NOTE_MAX } from "./recipes-network";
import type { Connection } from "./rsc";
import { CANCELLED, confirmedText, text, tool, whole } from "./tool-kit";

function connectionLine(person: Connection, index: number): string {
  return [
    `${index + 1}. ${person.name === "" ? person.vanity : person.name}`,
    person.headline,
    person.connectedOn === "" ? "" : `connected ${person.connectedOn}`,
    profileUrl(person.vanity),
  ]
    .filter((part) => part !== "")
    .join(" — ");
}

function sendInvitationTool(ctx: Ctx): ExtensionTool {
  return tool(
    ctx,
    {
      name: "linkedin_send_invitation",
      description: `Invite one person to connect on LinkedIn, with an optional note (at most ${INVITE_NOTE_MAX} characters). The reader is first shown who and the exact note on a confirm card, where they may edit the note (emptied means no note); nothing is sent unless they confirm, and what they confirm is what goes out. Limited each day.`,
      properties: {
        profileUrl: { type: "string", description: "A linkedin.com/in/… url, or the vanity name." },
        note: {
          type: "string",
          description: "The note, exactly as it should go; leave out for none.",
        },
      },
      required: ["profileUrl"],
    },
    async (client, args) => {
      const note = text(args, "note");
      const found = await invitee(ctx, client, text(args, "profileUrl"), note);
      if (!found.ok) return `Not sent: ${found.message}`;
      const { card, profileId } = found;
      const answered = await confirmedText(
        ctx,
        invitationCard(card, note),
        editableInvitationCard(card),
        note,
      );
      if (answered === null) return CANCELLED;
      const final = answered.trim();
      if (final.length > INVITE_NOTE_MAX) {
        return `Not sent: the edited note is ${final.length} characters; LinkedIn takes at most ${INVITE_NOTE_MAX}.`;
      }
      const sent = await sendInvitation(client, profileId, final);
      if (!sent.ok) return sent.reason === "unknown" ? sent.message : `Not sent: ${sent.message}`;
      return invitedAnswer(card.name, note, final);
    },
  );
}

/** What a sent invitation answers: the note, and that the reader changed or emptied it when they did. */
function invitedAnswer(name: string, note: string, final: string): string {
  if (final === note)
    return `Invitation sent to ${name}${note === "" ? "." : ` with the note:\n\n${note}`}`;
  if (final === "") {
    return `Invitation sent to ${name}, without a note: the reader emptied the note on the card.`;
  }
  return `Invitation sent to ${name}. The reader edited the note on the card; this is what went out:\n\n${final}`;
}

/** Who the invitation goes to, read before the card, or why it cannot go. */
async function invitee(
  ctx: Ctx,
  client: LinkedIn,
  target: string,
  note: string,
): Promise<{ ok: true; card: ProfileCard; profileId: string } | { ok: false; message: string }> {
  if (target === "") return { ok: false, message: "say which profileUrl." };
  if (note.length > INVITE_NOTE_MAX) {
    return {
      ok: false,
      message: `the note is ${note.length} characters; LinkedIn takes at most ${INVITE_NOTE_MAX}.`,
    };
  }
  const read = await profileOf(ctx, client, target);
  if (!read.ok) return read;
  const profileId = /^urn:li:fsd_profile:(.+)$/.exec(read.card.urn)?.[1];
  if (profileId === undefined) return { ok: false, message: "that profile gave no id to invite." };
  const early = client.refusal("invite");
  if (early !== null) return { ok: false, message: early.message };
  return { ok: true, card: read.card, profileId };
}

function invitationCard(card: ProfileCard, note: string): ConfirmSpec {
  return {
    title: "Send a LinkedIn invitation",
    summary: `Send a LinkedIn invitation to ${card.name}.`,
    content: `To: ${card.name}\n${card.headline}\n\nNote:\n${note === "" ? "(none)" : note}`,
    details: `Profile: ${profileUrl(card.vanity)}\nUrn: ${card.urn}`,
  };
}

/** The same card with the note left to the reader to edit; who it goes to stays under details. */
function editableInvitationCard(card: ProfileCard): Omit<ConfirmSpec, "content"> {
  return {
    title: "Send a LinkedIn invitation",
    summary: `Send a LinkedIn invitation to ${card.name}.`,
    details: `${card.headline}\n\nProfile: ${profileUrl(card.vanity)}\nUrn: ${card.urn}`,
  };
}

export function networkTools(ctx: Ctx): ExtensionTool[] {
  return [
    tool(
      ctx,
      {
        name: "linkedin_connection_count",
        description: "How many connections the reader has on LinkedIn.",
        properties: {},
      },
      async (client) => {
        const read = await connectionCount(client);
        return read.ok ? `You have ${read.value} connections on LinkedIn.` : read.message;
      },
    ),
    tool(
      ctx,
      {
        name: "linkedin_connections",
        description: `The reader's LinkedIn connections, ${CONNECTIONS_PAGE} at a time, most recently added first: name, headline, when connected, profile url.`,
        properties: {
          start: {
            type: "number",
            description: `Index to start from (0, ${CONNECTIONS_PAGE}, …).`,
          },
        },
      },
      async (client, args) => {
        const start = Math.max(0, whole(args, "start") ?? 0);
        const read = await connections(client, start);
        if (!read.ok) return read.message;
        if (read.value.length === 0) return `No connections from ${start} on.`;
        const next = `Next page: start=${start + CONNECTIONS_PAGE}.`;
        return [
          `Connections from ${start}:`,
          ...read.value.map((each, i) => connectionLine(each, start + i)),
          next,
        ].join("\n");
      },
    ),
    tool(
      ctx,
      {
        name: "linkedin_invitations",
        description: "The connection invitations the reader has received and not yet answered.",
        properties: {},
      },
      async (client) => {
        const read = await invitations(client);
        if (!read.ok) return read.message;
        if (read.value.length === 0) return "No invitations waiting.";
        return [
          `${read.value.length} invitation${read.value.length === 1 ? "" : "s"} waiting:`,
          ...read.value.map(
            (each) =>
              `- ${each.name === "" ? "(no name)" : each.name} — profile id ${each.profileId}`,
          ),
        ].join("\n");
      },
    ),
    sendInvitationTool(ctx),
  ];
}
