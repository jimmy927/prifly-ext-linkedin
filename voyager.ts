/**
 * LinkedIn's Voyager requests, ported from ODI (`core/odi_linkedin_api2/
 * recipes/` and `header_presets.py`). Each recipe is a pure function from
 * arguments to a request description; nothing here touches the network, so
 * the URLs, encodings and bodies can be tested as strings.
 *
 * Origin and Referer are not headers a page script may set: a recipe names
 * its `referer`, and the client passes it (and `ORIGIN`) to the Helper's
 * fetch, which applies them as a header rule.
 */

export const ORIGIN = "https://www.linkedin.com";
const API = `${ORIGIN}/voyager/api`;
const MESSAGING_GRAPHQL = `${API}/voyagerMessagingGraphQL/graphql`;

/** The messaging query ids, hardcoded as in ODI's `recipes/conversation.py`. */
export const MESSAGING_QUERY_IDS = {
  conversations: "messengerConversations.9501074288a12f3ae9e3c7ea243bccbf",
  messagesLatest: "messengerMessages.5846eeb71c981f11e0134cb6626cc314",
  messagesBefore: "messengerMessages.d8ea76885a52fd5dc5c317078ab7c977",
  messagesPage: "messengerMessages.1561582483b8a511147478d8c099b03d",
} as const;

/** `me` is a plain REST read, `graphql` a normalized-JSON read, `message` a send. */
export type RecipeKind = "me" | "graphql" | "message";

export type Recipe = {
  url: string;
  method: "GET" | "POST";
  /** The kind's preset, without the CSRF token: see `headersFor`. */
  headers: Record<string, string>;
  body?: string;
  kind: RecipeKind;
  referer: string;
};

const MESSAGING_REFERER = `${ORIGIN}/messaging/`;

/** ODI's `VOYAGER_GRAPHQL` (+ `x-li-lang`, which ODI's compose-option call also sends). */
const GRAPHQL_PRESET: Record<string, string> = {
  accept: "application/vnd.linkedin.normalized+json+2.1",
  "x-restli-protocol-version": "2.0.0",
  "x-li-lang": "en_US",
};

/** ODI's `VOYAGER_MESSAGE`. */
const MESSAGE_PRESET: Record<string, string> = {
  "Content-Type": "text/plain;charset=UTF-8",
  Accept: "application/json",
  "x-restli-protocol-version": "2.0.0",
};

function presetFor(kind: RecipeKind): Record<string, string> {
  if (kind === "graphql") return { ...GRAPHQL_PRESET };
  if (kind === "message") return { ...MESSAGE_PRESET };
  return {}; // ODI's `fetch_me_profile` sends no headers of its own.
}

/** The headers for one call: the kind's preset plus the CSRF token (JSESSIONID, unquoted). */
export function headersFor(kind: RecipeKind, csrf: string): Record<string, string> {
  return { ...presetFor(kind), "csrf-token": csrf };
}

/** Python's `urllib.parse.quote(text, safe="")`: only letters, digits and `_.-~` stay. */
export function quote(text: string): string {
  return encodeURIComponent(text).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function graphql(url: string, referer = MESSAGING_REFERER): Recipe {
  return { url, method: "GET", headers: presetFor("graphql"), kind: "graphql", referer };
}

/** `GET /voyager/api/me`: the signed-in member, and so the mailbox urn. */
export function me(): Recipe {
  return {
    url: `${API}/me`,
    method: "GET",
    headers: presetFor("me"),
    kind: "me",
    referer: MESSAGING_REFERER,
  };
}

const CONVERSATION_QUERY =
  "query:(predicateUnions:List((conversationCategoryPredicate:(category:PRIMARY_INBOX))))";

/** One page of the primary inbox, 20 conversations, each with its latest message. */
export function conversations(mailboxUrn: string, cursor?: string): Recipe {
  const mailbox = quote(mailboxUrn);
  const next = cursor === undefined || cursor === "" ? "" : `,nextCursor:${quote(cursor)}`;
  const variables = `(${CONVERSATION_QUERY},count:20,mailboxUrn:${mailbox}${next})`;
  return graphql(
    `${MESSAGING_GRAPHQL}?queryId=${MESSAGING_QUERY_IDS.conversations}&variables=${variables}`,
  );
}

/** The latest ~20 messages of a conversation (`urn:li:msg_conversation:(...)`). */
export function messagesLatest(conversationUrn: string): Recipe {
  const variables = `(conversationUrn:${quote(conversationUrn)})`;
  return graphql(
    `${MESSAGING_GRAPHQL}?queryId=${MESSAGING_QUERY_IDS.messagesLatest}&variables=${variables}`,
  );
}

/** Up to 20 messages delivered before `anchorMs` (the oldest one already read), and a prevCursor. */
export function messagesBefore(conversationUrn: string, anchorMs: number): Recipe {
  // ODI: "Parameter order MUST match LinkedIn's format — deliveredAt FIRST".
  const variables = `(deliveredAt:${anchorMs},conversationUrn:${quote(conversationUrn)},countBefore:20,countAfter:0)`;
  return graphql(
    `${MESSAGING_GRAPHQL}?queryId=${MESSAGING_QUERY_IDS.messagesBefore}&variables=${variables}`,
  );
}

/** Further back, by the prevCursor an earlier page gave. */
export function messagesPage(conversationUrn: string, prevCursor: string, count = 20): Recipe {
  const variables = `(conversationUrn:${quote(conversationUrn)},count:${count},prevCursor:${quote(prevCursor)})`;
  return graphql(
    `${MESSAGING_GRAPHQL}?queryId=${MESSAGING_QUERY_IDS.messagesPage}&variables=${variables}`,
  );
}

export type SendTarget =
  | { conversationUrn: string; recipientProfileUrn?: never }
  | { recipientProfileUrn: string; conversationUrn?: never };

export type SendArgs = SendTarget & {
  text: string;
  /** The sender's `urn:li:fsd_profile:...`, `Me.mailboxUrn`. */
  mailboxUrn: string;
};

/**
 * `POST voyagerMessagingDashMessengerMessages?action=createMessage`, a plain
 * MESSAGE: no InMail, no attachments. To a profile it is ODI's body
 * (`recipes/message.py`) with `hostRecipientUrns`, also for a reply in a 1:1
 * thread; into a group thread, which ODI never sends to, the same `message`
 * carries `conversationUrn` (unverified) and there is no `hostRecipientUrns`.
 */
export function sendMessage(
  args: SendArgs,
  newId: () => string = () => crypto.randomUUID(),
): Recipe {
  const message: Record<string, unknown> = {
    body: { attributes: [], text: args.text },
    originToken: newId(),
    renderContentUnions: [],
  };
  const payload: Record<string, unknown> = {
    message,
    mailboxUrn: args.mailboxUrn,
    trackingId: newId().slice(0, 16),
    dedupeByClientGeneratedToken: false,
  };
  if (args.conversationUrn === undefined) {
    payload["hostRecipientUrns"] = [args.recipientProfileUrn];
  } else {
    // UNVERIFIED against LinkedIn: ODI never sends this form. Used only for
    // group threads (see send-target.ts); a 1:1 reply uses hostRecipientUrns.
    message["conversationUrn"] = args.conversationUrn;
  }
  return {
    url: `${API}/voyagerMessagingDashMessengerMessages?action=createMessage`,
    method: "POST",
    headers: presetFor("message"),
    body: JSON.stringify(payload),
    kind: "message",
    referer: MESSAGING_REFERER,
  };
}

/** Search filters, as ODI's `search_people` writes them: raw `(key:...,value:List(...))` pieces. */
export type SearchFilters = {
  regions?: string[];
  industries?: string[];
  profileLanguages?: string[];
};

function filterPieces(filters: SearchFilters): string[] {
  const pieces: string[] = [];
  if (filters.regions?.length) pieces.push(`(key:geoUrn,value:List(${filters.regions.join(",")}))`);
  if (filters.industries?.length)
    pieces.push(`(key:industry,value:List(${filters.industries.join(",")}))`);
  if (filters.profileLanguages?.length) {
    pieces.push(`(key:profileLanguage,value:List(${filters.profileLanguages.join(",")}))`);
  }
  return pieces;
}

/**
 * `GET /voyager/api/graphql` for `voyagerSearchDashClusters`, people only,
 * ten per page. `queryId` is the 32-hex id (see `query-ids.ts`). ODI joins
 * the filters with commas in front of `(key:resultType,...)` even when there
 * are none, which leaves `List(,(key:...`; with none this writes the form the
 * browser sends, `List((key:resultType,...`.
 */
export function searchPeople(
  keywords: string,
  start: number,
  queryId: string,
  filters: SearchFilters = {},
): Recipe {
  const pieces = [...filterPieces(filters), "(key:resultType,value:List(PEOPLE))"];
  const variables =
    `(start:${start},count:10,query:(keywords:${quote(keywords)},flagshipSearchIntent:SEARCH_SRP,` +
    `queryParameters:List(${pieces.join(",")})))`;
  const url = `${API}/graphql?includeWebMetadata=true&variables=${variables}&queryId=voyagerSearchDashClusters.${queryId}`;
  return graphql(url, `${ORIGIN}/search/results/people/`);
}

/** The main profile card by vanity name (ODI's `contactinfo.py`); never the paged sections. */
export function profile(vanity: string, queryId: string): Recipe {
  const url =
    `${API}/graphql?includeWebMetadata=true&variables=(memberIdentity:${quote(vanity)})` +
    `&queryId=voyagerIdentityDashProfiles.${queryId}`;
  return graphql(url, `${ORIGIN}/in/${quote(vanity)}/`);
}
