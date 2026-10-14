/**
 * Notifications, feed updates and the answers of the posting calls, out of
 * LinkedIn's normalized JSON. The field paths are those of the recorded
 * calls written up in `docs/page-notes.md`; like `extract.ts`, a missing
 * field is an empty value and nothing here throws.
 */

import {
  collectionOf,
  elementsOf,
  includedOf,
  lookupOf,
  num,
  type Rec,
  recordAt,
  str,
  textOf,
} from "./json";
import { ORIGIN } from "./voyager";

export type Notification = {
  /** What LinkedIn shows as the card's line. */
  text: string;
  /** Epoch ms. */
  at: number;
  read: boolean;
  /** The kind in the card's urn: BIRTHDAY_PROP, REACTIONS_BY_YOUR_NETWORK, … */
  kind: string;
  /** Where the card leads, absolute. */
  url: string;
};

/** A link LinkedIn gives as a path, made absolute. */
function absolute(target: string): string {
  if (target === "" || /^https?:\/\//.test(target)) return target;
  return `${ORIGIN}${target.startsWith("/") ? "" : "/"}${target}`;
}

function notificationOf(card: Rec): Notification | null {
  const text = [textOf(card["headline"]), textOf(card["contentPrimaryText"])]
    .filter((part) => part !== "")
    .join(" — ");
  if (text === "") return null;
  return {
    text,
    at: num(card["publishedAt"]) ?? 0,
    read: card["read"] === true,
    kind: /^urn:li:fsd_notificationCard:\(([A-Z_]+),/.exec(str(card["entityUrn"]))?.[1] ?? "",
    url: absolute(str(recordAt(card, "cardAction")?.["actionTarget"])),
  };
}

/** A page of notifications, newest first, and how many LinkedIn counts as unseen. */
export function parseNotifications(body: unknown): {
  notifications: Notification[];
  unseen: number | null;
  nextStart: number | null;
} {
  const notifications: Notification[] = [];
  for (const card of elementsOf(body, ".notifications.Card")) {
    const notification = notificationOf(card);
    if (notification !== null) notifications.push(notification);
  }
  notifications.sort((a, b) => b.at - a.at);
  const metadata = recordAt(collectionOf(body), "metadata");
  return {
    notifications,
    unseen: num(metadata?.["numUnseen"]),
    nextStart: num(metadata?.["nextStart"]),
  };
}

export type FeedUpdate = {
  author: string;
  /** The author's headline or follower count. */
  authorLine: string;
  /** "15h", "1d" — LinkedIn's own age text. */
  age: string;
  /** Why it is in the feed: "Name loves this", or "". */
  reason: string;
  text: string;
  url: string;
  /** `urn:li:activity:…`. */
  urn: string;
  promoted: boolean;
  likes: number | null;
  comments: number | null;
};

function countsOf(update: Rec, lookup: Map<string, Rec>): Rec | null {
  const detail = lookup.get(str(update["*socialDetail"]));
  return lookup.get(str(detail?.["*totalSocialActivityCounts"])) ?? null;
}

function updateOf(update: Rec, lookup: Map<string, Rec>): FeedUpdate {
  const actor = recordAt(update, "actor");
  const age = textOf(actor?.["subDescription"])
    .replace(/[•\s]+$/u, "")
    .trim();
  const counts = countsOf(update, lookup);
  return {
    author: textOf(actor?.["name"]),
    authorLine: textOf(actor?.["description"]),
    age,
    reason: textOf(recordAt(update, "header")?.["text"]),
    text: textOf(recordAt(update, "commentary")?.["text"]),
    url: str(recordAt(update, "socialContent")?.["shareUrl"]),
    urn: str(recordAt(update, "metadata")?.["backendUrn"]),
    promoted: str(update["entityUrn"]).includes("sponsoredContent") || /^Promoted/.test(age),
    likes: num(counts?.["numLikes"]),
    comments: num(counts?.["numComments"]),
  };
}

/** A page of the home feed in LinkedIn's order, and the token for the next page. */
export function parseFeed(body: unknown): { updates: FeedUpdate[]; token: string | null } {
  const lookup = lookupOf(includedOf(body));
  const updates = elementsOf(body, ".feed.Update").map((each) => updateOf(each, lookup));
  const token = str(recordAt(collectionOf(body), "metadata")?.["paginationToken"]);
  return { updates, token: token === "" ? null : token };
}

export type UploadSlot = { urn: string; url: string; headers: Record<string, string> };

/** The upload slot's asset urn, single-use url and the headers its PUT must send. */
export function parseUploadSlot(body: unknown): UploadSlot | null {
  const value = recordAt(recordAt(body, "data") ?? body, "value");
  const urn = str(value?.["urn"]);
  const url = str(value?.["singleUploadUrl"]);
  if (urn === "" || url === "") return null;
  const headers: Record<string, string> = {};
  for (const [name, given] of Object.entries(recordAt(value, "singleUploadHeaders") ?? {})) {
    if (typeof given === "string") headers[name] = given;
  }
  return { urn, url, headers };
}

/** The new post's urn or link, if the create answer names one. */
export function parseCreatedPost(body: unknown): string {
  const found = JSON.stringify(body ?? null).match(
    /urn:li:(?:share|ugcPost|activity):\d+|https:\/\/www\.linkedin\.com\/feed\/update\/[^"]+/,
  );
  return found?.[0] ?? "";
}
