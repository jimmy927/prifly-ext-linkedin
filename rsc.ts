/**
 * LinkedIn's flagship-web answers are React Server Components streams: one
 * value per line, `<id>:<json>` (`2:I[…]` for a component). These read the
 * three ODI reads out of them, ported from ODI's `extractors/connection.py`,
 * `extractors/invitation.py` and `odi_linkedin_api/rsc_connection_parser.py`
 * (English dates only; a line that is not JSON is skipped).
 */

import { isRecord, type Rec, str } from "./json";

/** The JSON value of each line that has one. */
export function rscValues(body: string): unknown[] {
  const values: unknown[] = [];
  for (const line of body.split("\n")) {
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    let payload = line.slice(colon + 1);
    if (payload.startsWith("I[")) payload = payload.slice(1);
    try {
      values.push(JSON.parse(payload));
    } catch {
      // A text chunk or a partial line: not JSON.
    }
  }
  return values;
}

/** Calls `visit` on every object in `value`, depth first; `visit` answering true stops the descent there. */
function walk(value: unknown, visit: (record: Rec) => boolean): void {
  if (Array.isArray(value)) {
    for (const each of value) walk(each, visit);
    return;
  }
  if (!isRecord(value) || visit(value)) return;
  for (const each of Object.values(value)) walk(each, visit);
}

/** ODI's `extract_connection_count`: the `totalConnectionsCount` state's int value. */
export function parseConnectionCount(body: string): number | null {
  let found: number | null = null;
  for (const value of rscValues(body)) {
    walk(value, (record) => {
      const key = record["key"];
      const given = record["value"];
      if (
        found === null &&
        isRecord(key) &&
        key["value"] === "totalConnectionsCount" &&
        isRecord(given) &&
        given["$case"] === "intValue" &&
        typeof given["intValue"] === "number"
      ) {
        found = given["intValue"];
      }
      return found !== null;
    });
    if (found !== null) return found;
  }
  return null;
}

export type Connection = {
  name: string;
  vanity: string;
  headline: string;
  /** As LinkedIn writes it: "Connected on October 3, 2026", without the prefix. */
  connectedOn: string;
};

const PICTURE = [/^(.+?)[’']s? profile picture$/, /^(.+?) is open to work/];
const NOT_A_HEADLINE = /message|remove|more|connection|show more/i;

type Found = { people: Connection[]; names: string[]; dates: string[]; headlines: string[] };

function vanityIn(url: string): string {
  const raw = /linkedin\.com\/in\/([^/?#]+)/.exec(url)?.[1] ?? "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function add(found: Found, vanity: string, name: string): void {
  if (vanity === "") return;
  const known = found.people.find((each) => each.vanity === vanity);
  if (known === undefined) found.people.push({ name, vanity, headline: "", connectedOn: "" });
  else if (known.name === "") known.name = name;
}

function nameInChildren(record: Rec): string {
  const children = Array.isArray(record["children"]) ? record["children"] : [];
  const name = children.find(
    (child): child is string =>
      typeof child === "string" &&
      child.trim().length > 3 &&
      !/message|remove|connected on|more|connection|show|actions/i.test(child),
  );
  return name?.trim() ?? "";
}

const fullName = (record: Rec): string =>
  `${str(record["firstName"])} ${str(record["lastName"])}`.trim();

/** ODI's methods 1, 2 and 4: a person named in an action's payload or in the record itself. */
function personIn(found: Found, record: Rec): void {
  const args = record["requestedArguments"];
  const payload = isRecord(args) && isRecord(args["payload"]) ? args["payload"] : null;
  if (payload !== null && typeof payload["vanityName"] === "string") {
    add(found, payload["vanityName"], fullName(payload));
  } else if (payload !== null && typeof payload["disconnectVanityName"] === "string") {
    add(found, payload["disconnectVanityName"], "");
  } else if (typeof record["vanityName"] === "string" && "firstName" in record) {
    add(found, record["vanityName"], fullName(record));
  }
}

/** ODI's method 3 and the picture labels: a profile link with a name, or a name on a picture. */
function namesIn(found: Found, record: Rec): void {
  const vanity = vanityIn(str(record["url"]) || str(record["href"]));
  const childName = vanity === "" ? "" : nameInChildren(record);
  if (childName !== "" || found.people.some((each) => each.vanity === vanity)) {
    add(found, vanity, childName);
  }
  const label = str(record["a11yText"]) || str(record["aria-label"]);
  const name = PICTURE.map((pattern) => pattern.exec(label)?.[1]?.trim()).find(
    (each) => each !== undefined && each.length > 1,
  );
  if (name !== undefined) found.names.push(name);
}

/** "Connected on …" dates and headline-like lines among a record's text children. */
function linesIn(found: Found, record: Rec): void {
  const children = Array.isArray(record["children"]) ? record["children"] : [];
  for (const child of children) {
    if (typeof child !== "string") continue;
    if (child.startsWith("Connected on ")) found.dates.push(child.slice("Connected on ".length));
    else if (child.length > 20 && !NOT_A_HEADLINE.test(child) && !found.headlines.includes(child))
      found.headlines.push(child);
  }
}

function visitConnection(found: Found, record: Rec): void {
  personIn(found, record);
  namesIn(found, record);
  linesIn(found, record);
}

/**
 * One page of the connection list: people by vanity name, their names (from
 * the payloads, a link's text or the picture's label), headlines and
 * "Connected on" dates, matched by order as ODI does.
 */
export function parseConnections(body: string): Connection[] {
  const found: Found = { people: [], names: [], dates: [], headlines: [] };
  for (const value of rscValues(body)) {
    walk(value, (record) => {
      visitConnection(found, record);
      return false;
    });
  }
  const names = found.people.map((each) => each.name);
  const headlines = found.headlines.filter((line) => !names.includes(line));
  let nameAt = 0;
  return found.people.map((person, index) => ({
    ...person,
    name: person.name !== "" ? person.name : (found.names[nameAt++] ?? ""),
    headline: headlines[index] ?? "",
    connectedOn: found.dates[index] ?? "",
  }));
}

export type Invitation = {
  invitationId: string;
  /** The sender's profile id (`ACoAA…`). */
  profileId: string;
  name: string;
};

/** ODI's `extract_received_invitations_from_rsc`: each accept button's payload, one per invitation. */
export function parseInvitations(body: string): Invitation[] {
  const invitations: Invitation[] = [];
  for (const value of rscValues(body)) {
    walk(value, (record) => {
      const payload = record["payload"];
      if (!isRecord(payload) || !str(payload["inviteeActionType"]).startsWith("InviteeActionType_"))
        return false;
      const invitationId = str(
        isRecord(payload["invitationUrn"]) ? payload["invitationUrn"]["invitationId"] : "",
      );
      if (invitationId !== "" && !invitations.some((each) => each.invitationId === invitationId)) {
        invitations.push({
          invitationId,
          profileId: str(isRecord(payload["profileUrn"]) ? payload["profileUrn"]["profileId"] : ""),
          name: `${str(payload["firstName"])} ${str(payload["lastName"])}`.trim(),
        });
      }
      return true;
    });
  }
  return invitations;
}
