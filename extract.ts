/**
 * Plain types out of LinkedIn's normalized JSON (`included[]` entities,
 * referenced by `*field` urns), ported from ODI's `extractors/conversation.py`
 * and `message.py`. Tolerant on purpose: LinkedIn changes shapes without
 * notice, so a missing field is an empty value and an unknown `$type` is
 * skipped; nothing here throws on a reply it does not understand.
 *
 * Both reply shapes ODI knows are read: the live one (`data.data.<query>` with
 * `*elements` references into `included[]`) and the older one (`data.<query>`
 * with the entities inline under `elements`).
 *
 * Notifications and the feed are read in `extract-feed.ts`, the flagship-web
 * (RSC) answers in `rsc.ts`.
 */

import {
  collectionOf,
  elementsOf,
  includedOf,
  isRecord,
  lookupOf,
  type Rec,
  recordAt,
  records,
  resolve,
  str,
  textOf,
  typeIs,
  vanityOf,
} from "./json";

export { isRecord };

export type Person = { name: string; headline: string; vanity: string; urn: string };

export type Conversation = {
  /** The full `urn:li:msg_conversation:(<mailbox>,<threadId>)`. */
  urn: string;
  threadId: string;
  /** Everyone but the signed-in member. */
  people: Person[];
  /** Unread messages, 0 when read. */
  unread: number;
  /** Epoch ms of the last activity. */
  lastAt: number;
  lastFromMe: boolean;
  snippet: string;
  inmail: boolean;
};

export type Message = { from: string; fromMe: boolean; at: number; text: string };

export type Me = {
  name: string;
  headline: string;
  vanity: string;
  /** `urn:li:fsd_profile:<id>`. */
  profileUrn: string;
  /** What the messaging calls take as `mailboxUrn`: the same urn. */
  mailboxUrn: string;
};

export type SearchPerson = Person & { location: string; url: string };

export type ProfileCard = {
  vanity: string;
  urn: string;
  name: string;
  headline: string;
  location: string;
  about: string;
  experience: string[];
  education: string[];
  /** What the member shares with the reader; absent on a card kept by an older version. */
  contact?: Contact;
};

export type Contact = { email: string; phones: string[]; websites: string[] };

function cursorOf(body: unknown, key: string): string | null {
  const value = recordAt(collectionOf(body), "metadata")?.[key];
  return typeof value === "string" && value !== "" ? value : null;
}

/** A MessagingParticipant (a member, else an organisation) as a Person. */
function personOf(participant: Rec | null): Person {
  if (participant === null) return { name: "", headline: "", vanity: "", urn: "" };
  const type = recordAt(participant, "participantType");
  const member = recordAt(type, "member");
  const organization = recordAt(type, "organization");
  const memberName = `${textOf(member?.["firstName"])} ${textOf(member?.["lastName"])}`.trim();
  return {
    name: memberName !== "" ? memberName : textOf(organization?.["name"]),
    headline: textOf(member?.["headline"]),
    vanity: vanityOf(str(member?.["profileUrl"])),
    urn: str(participant["hostIdentityUrn"]),
  };
}

function senderOf(message: Rec, lookup: Map<string, Rec>): Rec | null {
  const embedded = recordAt(message, "sender") ?? recordAt(message, "actor");
  if (embedded !== null) return embedded;
  const ref = message["*sender"] ?? message["*actor"];
  return typeof ref === "string" ? (lookup.get(ref) ?? null) : null;
}

/** `urn:li:fsd_profile:<id>` out of a conversation or message `entityUrn`. */
function mailboxFrom(entityUrn: string): string {
  return /\((urn:li:fsd_profile:[^,)]+),/.exec(entityUrn)?.[1] ?? "";
}

function threadIdFrom(entityUrn: string): string {
  return /,([^,)]+)\)$/.exec(entityUrn)?.[1] ?? "";
}

function deliveredAt(message: Rec): number | null {
  const at = message["deliveredAt"];
  return typeof at === "number" ? at : null;
}

function isInmail(conversation: Rec, last: Rec | null): boolean {
  const categories = Array.isArray(conversation["categories"]) ? conversation["categories"] : [];
  if (categories.includes("INMAIL")) return true;
  const content = records(last?.["renderContent"])[0];
  return str(recordAt(content, "hostUrnData")?.["type"]).includes("INMAIL");
}

function embeddedMessages(conversation: Rec, lookup: Map<string, Rec>): Rec[] {
  const messages = recordAt(conversation, "messages");
  const found = [...resolve(messages?.["*elements"], lookup), ...records(messages?.["elements"])];
  return found.filter((message) => deliveredAt(message) !== null);
}

function latestOf(messages: Rec[]): Rec | null {
  let latest: Rec | null = null;
  for (const message of messages) {
    if (latest === null || (deliveredAt(message) ?? 0) >= (deliveredAt(latest) ?? 0))
      latest = message;
  }
  return latest;
}

function participantsOf(conversation: Rec, lookup: Map<string, Rec>): Person[] {
  const referenced = resolve(conversation["*conversationParticipants"], lookup);
  const inline = records(conversation["conversationParticipants"]);
  return [...referenced, ...inline].map(personOf);
}

function conversationOf(entity: Rec, lookup: Map<string, Rec>): Conversation | null {
  const lastAt = entity["lastActivityAt"];
  if (typeof lastAt !== "number" || lastAt === 0) return null;
  const urn = str(entity["entityUrn"]);
  const mailbox = mailboxFrom(urn);
  const last = latestOf(embeddedMessages(entity, lookup));
  const unreadCount = entity["unreadCount"];
  const unread = typeof unreadCount === "number" ? unreadCount : entity["read"] === false ? 1 : 0;
  const lastSender = last === null ? null : personOf(senderOf(last, lookup));
  return {
    urn,
    threadId: threadIdFrom(urn),
    people: participantsOf(entity, lookup).filter((person) => person.urn !== mailbox),
    unread,
    lastAt,
    lastFromMe: lastSender !== null && lastSender.urn !== "" && lastSender.urn === mailbox,
    snippet: textOf(last?.["body"]).slice(0, 200),
    inmail: isInmail(entity, last),
  };
}

/** A page of the inbox, newest first, and the cursor for the next page (null at the end). */
export function parseConversations(body: unknown): {
  conversations: Conversation[];
  nextCursor: string | null;
} {
  const lookup = lookupOf(includedOf(body));
  const conversations: Conversation[] = [];
  for (const entity of elementsOf(body, ".Conversation")) {
    const conversation = conversationOf(entity, lookup);
    if (conversation !== null) conversations.push(conversation);
  }
  conversations.sort((a, b) => b.lastAt - a.lastAt);
  return { conversations, nextCursor: cursorOf(body, "nextCursor") };
}

function messageOf(entity: Rec, lookup: Map<string, Rec>, mailbox: string): Message | null {
  const at = deliveredAt(entity);
  if (at === null) return null;
  const sender = personOf(senderOf(entity, lookup));
  const own = mailbox !== "" ? mailbox : mailboxFrom(str(entity["entityUrn"]));
  const text = textOf(entity["body"]);
  return {
    from: sender.name,
    fromMe: sender.urn !== "" && sender.urn === own,
    at,
    text: text !== "" ? text : str(entity["renderContentFallbackText"]),
  };
}

/**
 * The messages of a thread, oldest first, and the prevCursor for going
 * further back (null at the start). `mailboxUrn` says whose messages are
 * "mine"; left out it is read from the messages' own urns.
 */
export function parseMessages(
  body: unknown,
  mailboxUrn = "",
): { messages: Message[]; prevCursor: string | null } {
  const lookup = lookupOf(includedOf(body));
  const messages: Message[] = [];
  for (const entity of elementsOf(body, ".Message")) {
    const message = messageOf(entity, lookup, mailboxUrn);
    if (message !== null) messages.push(message);
  }
  messages.sort((a, b) => a.at - b.at);
  return { messages, prevCursor: cursorOf(body, "prevCursor") };
}

function miniProfileOf(body: unknown): Rec | null {
  const direct = recordAt(body, "miniProfile");
  if (direct !== null) return direct;
  const included = includedOf(body);
  const ref = str(recordAt(body, "data")?.["*miniProfile"]);
  return (
    included.find((each) => str(each["entityUrn"]) === ref) ??
    included.find((each) => typeIs(each, ".MiniProfile")) ??
    null
  );
}

/** `/voyager/api/me`: the signed-in member, from the plain reply or the normalized one. */
export function parseMe(body: unknown): Me | null {
  const mini = miniProfileOf(body);
  const id = /(?:fs_miniProfile|fsd_profile):([^,)]+)$/.exec(str(mini?.["entityUrn"]))?.[1];
  if (mini === null || id === undefined) return null;
  const urn = `urn:li:fsd_profile:${id}`;
  return {
    name: `${str(mini["firstName"])} ${str(mini["lastName"])}`.trim(),
    headline: str(mini["occupation"]),
    vanity: str(mini["publicIdentifier"]),
    profileUrn: urn,
    mailboxUrn: urn,
  };
}

function profileUrnFrom(url: string): string {
  const raw = /miniProfileUrn=([^&]+)/.exec(url)?.[1] ?? "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** People search results: profile hits only; companies and unknown entity types are skipped. */
export function parsePeople(body: unknown): SearchPerson[] {
  const people: SearchPerson[] = [];
  for (const entity of includedOf(body)) {
    if (!typeIs(entity, ".EntityResultViewModel")) continue;
    const url = str(entity["navigationUrl"]);
    const vanity = vanityOf(url);
    const name = textOf(entity["title"]);
    if (vanity === "" || name === "") continue;
    people.push({
      name,
      headline: textOf(entity["primarySubtitle"]),
      location: textOf(entity["secondarySubtitle"]),
      vanity,
      urn: profileUrnFrom(url),
      url: `https://www.linkedin.com/in/${vanity}/`,
    });
  }
  return people;
}

function lineOf(entity: Rec, first: string, second: string): string {
  return [str(entity[first]), str(entity[second])].filter((part) => part !== "").join(", ");
}

function locationOf(profile: Rec, included: Rec[], lookup: Map<string, Rec>): string {
  const direct = str(profile["locationName"]) || str(profile["geoLocationName"]);
  if (direct !== "") return direct;
  const geo =
    lookup.get(str(profile["*geoLocation"])) ?? included.find((each) => typeIs(each, ".Geo"));
  return str(geo?.["defaultLocalizedName"]);
}

function contactOf(profile: Rec): Contact {
  const email = str(recordAt(profile, "emailAddress")?.["emailAddress"]);
  const phones = records(profile["phoneNumbers"])
    .map((each) => str(recordAt(each, "phoneNumber")?.["number"]))
    .filter((each) => each !== "");
  const websites = records(profile["websites"])
    .map((each) => str(each["url"]))
    .filter((each) => each !== "");
  return { email, phones, websites };
}

/**
 * The profile card (name, headline, place, About, top roles and schools) and
 * the contact info the member shares with the reader. With several profiles in
 * the answer (the reader's own comes along), the one named `vanity` wins, then
 * the one that carries contact fields, as ODI's `contactinfo.py` picks it.
 */
export function parseProfile(body: unknown, vanity = ""): ProfileCard | null {
  const included = includedOf(body);
  const profiles = included.filter(
    (entity) => typeIs(entity, ".Profile") && str(entity["publicIdentifier"]) !== "",
  );
  const profile =
    profiles.find((each) => vanity !== "" && str(each["publicIdentifier"]) === vanity) ??
    profiles.find((each) => "phoneNumbers" in each || "emailAddress" in each) ??
    profiles[0];
  if (profile === undefined) return null;
  return {
    vanity: str(profile["publicIdentifier"]),
    urn: str(profile["entityUrn"]),
    name: `${str(profile["firstName"])} ${str(profile["lastName"])}`.trim(),
    headline: textOf(profile["headline"]),
    location: locationOf(profile, included, lookupOf(included)),
    about: textOf(profile["summary"]),
    experience: included
      .filter((each) => typeIs(each, ".Position"))
      .map((each) => lineOf(each, "title", "companyName")),
    education: included
      .filter((each) => typeIs(each, ".Education"))
      .map((each) => lineOf(each, "schoolName", "degreeName")),
    contact: contactOf(profile),
  };
}

/** The urn a send returned for the new message, if the reply names one. */
export function parseSent(body: unknown): string {
  const value = recordAt(body, "value");
  return str(value?.["backendUrn"]) || str(value?.["entityUrn"]);
}
