/**
 * Notifications and the feed, from invented replies in the shape of the
 * recorded calls in `docs/page-notes.md` (no real person in them).
 */

import { expect, test } from "bun:test";
import { parseCreatedPost, parseFeed, parseNotifications, parseUploadSlot } from "../extract-feed";
import { extRig } from "./ext-rig";
import { DEFAULT_ROUTES, includes } from "./fake-helper";
import { freshIds } from "./util";

const CARD = "com.linkedin.voyager.dash.identity.notifications.Card";

const NOTIFICATIONS = {
  data: {
    metadata: {
      numUnseen: 3,
      nextStart: 2,
      $type: "com.linkedin.voyager.dash.identity.notifications.NotificationsMetadata",
    },
    paging: { start: 0, count: 2 },
    "*elements": [
      "urn:li:fsd_notificationCard:(BIRTHDAY_PROP,urn:li:uniqueSuffix:(urn:li:none,a))",
      "urn:li:fsd_notificationCard:(REACTIONS_BY_YOUR_NETWORK,urn:li:uniqueSuffix:(urn:li:none,b))",
    ],
  },
  included: [
    {
      $type: CARD,
      entityUrn: "urn:li:fsd_notificationCard:(BIRTHDAY_PROP,urn:li:uniqueSuffix:(urn:li:none,a))",
      headline: { text: "Wish Maja Berg a happy birthday." },
      publishedAt: 1760000000000,
      read: false,
      cardAction: { actionTarget: "/mynetwork/catch-up/all" },
    },
    {
      $type: CARD,
      entityUrn:
        "urn:li:fsd_notificationCard:(REACTIONS_BY_YOUR_NETWORK,urn:li:uniqueSuffix:(urn:li:none,b))",
      headline: { text: "Oskar Falk reacted to your post." },
      contentPrimaryText: { text: "Our new office" },
      publishedAt: 1760100000000,
      read: true,
      cardAction: { actionTarget: "https://www.linkedin.com/feed/update/urn:li:activity:1/" },
    },
  ],
};

const UPDATE = "com.linkedin.voyager.dash.feed.Update";
const COUNTS = "com.linkedin.voyager.dash.feed.SocialActivityCounts";
const DETAIL = "com.linkedin.voyager.dash.social.SocialDetail";

const FEED = {
  data: {
    data: {
      feedDashMainFeedByMainFeed: {
        metadata: { paginationToken: "881-1760797459289-abc" },
        "*elements": ["urn:li:fsd_update:(urn:li:activity:11,MAIN_FEED,EMPTY,DEFAULT,false)"],
      },
    },
  },
  included: [
    {
      $type: UPDATE,
      entityUrn: "urn:li:fsd_update:(urn:li:activity:11,MAIN_FEED,EMPTY,DEFAULT,false)",
      actor: {
        name: { text: "Priya Rao" },
        description: { text: "Data analyst at Brännö Energy" },
        subDescription: { text: "15h •   " },
      },
      header: { text: { text: "Linnea Wiik loves this" } },
      commentary: { text: { text: "We shipped the new dashboard today." } },
      metadata: { backendUrn: "urn:li:activity:11" },
      socialContent: { shareUrl: "https://www.linkedin.com/posts/priya_activity-11" },
      "*socialDetail":
        "urn:li:fsd_socialDetail:(urn:li:activity:11,urn:li:activity:11,urn:li:highlightedReply:-)",
    },
    {
      $type: DETAIL,
      entityUrn:
        "urn:li:fsd_socialDetail:(urn:li:activity:11,urn:li:activity:11,urn:li:highlightedReply:-)",
      "*totalSocialActivityCounts": "urn:li:fsd_socialActivityCounts:urn:li:activity:11",
    },
    {
      $type: COUNTS,
      entityUrn: "urn:li:fsd_socialActivityCounts:urn:li:activity:11",
      numLikes: 42,
      numComments: 7,
    },
  ],
};

test("notifications: newest first, unseen count, kind, absolute link", () => {
  expect(parseNotifications(NOTIFICATIONS)).toEqual({
    notifications: [
      {
        text: "Oskar Falk reacted to your post. — Our new office",
        at: 1760100000000,
        read: true,
        kind: "REACTIONS_BY_YOUR_NETWORK",
        url: "https://www.linkedin.com/feed/update/urn:li:activity:1/",
      },
      {
        text: "Wish Maja Berg a happy birthday.",
        at: 1760000000000,
        read: false,
        kind: "BIRTHDAY_PROP",
        url: "https://www.linkedin.com/mynetwork/catch-up/all",
      },
    ],
    unseen: 3,
    nextStart: 2,
  });
  expect(parseNotifications("nonsense")).toEqual({
    notifications: [],
    unseen: null,
    nextStart: null,
  });
});

test("feed: author, age, why it is shown, text, counts and link", () => {
  expect(parseFeed(FEED)).toEqual({
    updates: [
      {
        author: "Priya Rao",
        authorLine: "Data analyst at Brännö Energy",
        age: "15h",
        reason: "Linnea Wiik loves this",
        text: "We shipped the new dashboard today.",
        url: "https://www.linkedin.com/posts/priya_activity-11",
        urn: "urn:li:activity:11",
        promoted: false,
        likes: 42,
        comments: 7,
      },
    ],
    token: "881-1760797459289-abc",
  });
  expect(parseFeed(null)).toEqual({ updates: [], token: null });
});

test("the upload slot and the created post are read from their answers", () => {
  expect(
    parseUploadSlot({
      data: {
        value: {
          urn: "urn:li:digitalmediaAsset:A",
          singleUploadUrl: "https://www.linkedin.com/dms-uploads/a",
          singleUploadHeaders: { "media-type-family": "STILLIMAGE", n: 1 },
        },
      },
    }),
  ).toEqual({
    urn: "urn:li:digitalmediaAsset:A",
    url: "https://www.linkedin.com/dms-uploads/a",
    headers: { "media-type-family": "STILLIMAGE" },
  });
  expect(parseUploadSlot({ value: {} })).toBeNull();
  expect(parseCreatedPost({ data: { x: { entityUrn: "urn:li:share:123" } } })).toBe(
    "urn:li:share:123",
  );
  expect(parseCreatedPost({})).toBe("");
});

test("linkedin_notifications and linkedin_feed answer in plain lines", async () => {
  const r = extRig({
    routes: [
      { when: includes("voyagerIdentityDashNotificationCards"), reply: { body: NOTIFICATIONS } },
      { when: includes("voyagerFeedDashMainFeed"), reply: { body: FEED } },
      ...DEFAULT_ROUTES,
    ],
  });
  freshIds(r.ctx.store);
  const notes = await r.tool("linkedin_notifications");
  expect(notes.split("\n")[0]).toBe("2 notifications (3 unseen), newest first:");
  expect(notes).toContain("- NEW Wish Maja Berg a happy birthday. |");
  expect(notes).toContain("More: start=2.");
  const feed = await r.tool("linkedin_feed", { count: 5 });
  expect(feed).toStartWith(
    "# LinkedIn feed\n\n## 1. Priya Rao · 15h\nData analyst at Brännö Energy\n(Linnea Wiik loves this)\nWe shipped the new dashboard today.\n42 reactions, 7 comments",
  );
  expect(feed).toContain("More: start=5, token=881-1760797459289-abc");
  const asked = r.helper.fetches.find((f) => f.request.url.includes("voyagerFeedDashMainFeed"));
  expect(asked?.request.url).toContain(
    `variables=(start:0,count:5,sortOrder:MEMBER_SETTING)&queryId=voyagerFeedDashMainFeed.${"c".repeat(32)}`,
  );
  expect(r.fake.confirms).toHaveLength(0);
});
