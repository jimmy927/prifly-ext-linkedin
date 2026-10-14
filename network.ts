/**
 * The reader's network through the client: the connection count and list,
 * received invitations, and sending an invitation (ODI's recipes, see
 * `recipes-network.ts`). Each returns a plain value or a `Failure`.
 */

import { jsonBody, type LinkedIn } from "./client";
import { fail, type Result } from "./failure";
import { bodyText } from "./helper";
import { isRecord, num, recordAt } from "./json";
import * as network from "./recipes-network";
import { type Connection, type Invitation, parseConnections, parseInvitations } from "./rsc";

/** The `numConnections` of a `connectionsSummary` answer: under `data` (normalized JSON) or at the top. */
export function parseConnectionsSummary(body: unknown): number | null {
  const summary = recordAt(body, "data") ?? (isRecord(body) ? body : null);
  return num(summary?.["numConnections"]);
}

/** How many connections the reader has; kept in `status.json` for the status line. */
export async function connectionCount(client: LinkedIn): Promise<Result<number>> {
  const read = await client.call(network.connectionCount());
  if (!read.ok) return read;
  const count = parseConnectionsSummary(jsonBody(read.value));
  if (count === null) return fail("error", "LinkedIn's reply held no connection count.");
  client.store.update("status", (status) => ({
    ...status,
    connections: count,
    connectionsAt: client.now(),
  }));
  return { ok: true, value: count };
}

/** Ten connections from `start`, newest first. */
export async function connections(client: LinkedIn, start: number): Promise<Result<Connection[]>> {
  const read = await client.call(network.connections(start));
  return read.ok ? { ok: true, value: parseConnections(bodyText(read.value)) } : read;
}

/** The invitations waiting in the reader's invitation manager. */
export async function invitations(client: LinkedIn): Promise<Result<Invitation[]>> {
  const read = await client.call(network.invitationsReceived());
  return read.ok ? { ok: true, value: parseInvitations(bodyText(read.value)) } : read;
}

/**
 * Sends a connection invitation to `profileId` (`ACoAA…`), with an optional
 * note. Counted against the day's invitations before it goes; never retried.
 */
export async function sendInvitation(
  client: LinkedIn,
  profileId: string,
  note: string,
): Promise<Result<{ invitationUrn: string }>> {
  if (note.length > network.INVITE_NOTE_MAX) {
    return fail(
      "error",
      `The note is ${note.length} characters; LinkedIn takes at most ${network.INVITE_NOTE_MAX}.`,
    );
  }
  const gate = client.gate("invite");
  if (gate !== null) return gate;
  const sent = await client.call(network.sendInvite(profileId, note, client.now()));
  if (!sent.ok) return sent;
  const value = jsonBody(sent.value) as { value?: { invitationUrn?: unknown } } | null;
  const urn = value?.value?.invitationUrn;
  return { ok: true, value: { invitationUrn: typeof urn === "string" ? urn : "" } };
}
