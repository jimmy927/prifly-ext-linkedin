import { expect, test } from "bun:test";
import * as feed from "../recipes-feed";
import * as network from "../recipes-network";
import * as voyager from "../voyager";

// Every expected string below was produced by running ODI's Python recipes
// (core/odi_linkedin_api2/recipes) on the same arguments.
const MAILBOX = "urn:li:fsd_profile:ACoAAFAKEMAILBOX0000000000000000000001";
const CONVERSATION = `urn:li:msg_conversation:(${MAILBOX},2-RkFLRVRIUkVBRDAwMDE=)`;
const GRAPHQL = "https://www.linkedin.com/voyager/api/voyagerMessagingGraphQL/graphql";
const ENCODED_CONVERSATION =
  "urn%3Ali%3Amsg_conversation%3A%28urn%3Ali%3Afsd_profile%3AACoAAFAKEMAILBOX0000000000000000000001%2C2-RkFLRVRIUkVBRDAwMDE%3D%29";

test("me is a plain GET with no headers of its own", () => {
  expect(voyager.me()).toMatchObject({
    url: "https://www.linkedin.com/voyager/api/me",
    method: "GET",
    headers: {},
    kind: "me",
  });
});

test("conversations: ODI's list_conversations url, with and without a cursor", () => {
  const first = `${GRAPHQL}?queryId=messengerConversations.9501074288a12f3ae9e3c7ea243bccbf&variables=(query:(predicateUnions:List((conversationCategoryPredicate:(category:PRIMARY_INBOX)))),count:20,mailboxUrn:urn%3Ali%3Afsd_profile%3AACoAAFAKEMAILBOX0000000000000000000001)`;
  expect(voyager.conversations(MAILBOX).url).toBe(first);
  expect(voyager.conversations(MAILBOX, "Q3Vyc29y/+==").url).toBe(
    first.replace(/\)$/, ",nextCursor:Q3Vyc29y%2F%2B%3D%3D)"),
  );
});

test("messagesLatest, messagesBefore and messagesPage: ODI's urls", () => {
  expect(voyager.messagesLatest(CONVERSATION).url).toBe(
    `${GRAPHQL}?queryId=messengerMessages.5846eeb71c981f11e0134cb6626cc314&variables=(conversationUrn:${ENCODED_CONVERSATION})`,
  );
  // deliveredAt comes first: ODI says LinkedIn requires that order.
  expect(voyager.messagesBefore(CONVERSATION, 1763718447893).url).toBe(
    `${GRAPHQL}?queryId=messengerMessages.d8ea76885a52fd5dc5c317078ab7c977&variables=(deliveredAt:1763718447893,conversationUrn:${ENCODED_CONVERSATION},countBefore:20,countAfter:0)`,
  );
  expect(voyager.messagesPage(CONVERSATION, "UFJFVi9DVVJTT1I=").url).toBe(
    `${GRAPHQL}?queryId=messengerMessages.1561582483b8a511147478d8c099b03d&variables=(conversationUrn:${ENCODED_CONVERSATION},count:20,prevCursor:UFJFVi9DVVJTT1I%3D)`,
  );
});

test("a recorded ODI request url is reproduced by messagesPage", () => {
  // From core/tests/fixtures/conversations/messages_by_conversation.json (its profile id, thread id and cursor are replaced here by invented values of the same shape; the url is hand-encoded with Python's quote semantics).
  const urn =
    "urn:li:msg_conversation:(urn:li:fsd_profile:ACoAAFakeProfile0099AAAAAAAAAAAAAAAAAAA,2-MDAwMDAwMDAtMDAwMC00MDAwLTgwMDAtMDAwMDAwMDAwMDAwXzAxMw==)";
  expect(
    voyager.messagesPage(
      urn,
      "REVTQ0VORElORyYxNzAwMDAwMDAwMDAwJjItTURBd01EQXdNREF0TURBd01DMDBNREF3TFRnd01EQXRNREF3TURBd01EQXdNREF3WHpBeE13PT0=",
    ).url,
  ).toBe(
    `${GRAPHQL}?queryId=messengerMessages.1561582483b8a511147478d8c099b03d&variables=(conversationUrn:urn%3Ali%3Amsg_conversation%3A%28urn%3Ali%3Afsd_profile%3AACoAAFakeProfile0099AAAAAAAAAAAAAAAAAAA%2C2-MDAwMDAwMDAtMDAwMC00MDAwLTgwMDAtMDAwMDAwMDAwMDAwXzAxMw%3D%3D%29,count:20,prevCursor:REVTQ0VORElORyYxNzAwMDAwMDAwMDAwJjItTURBd01EQXdNREF0TURBd01DMDBNREF3TFRnd01EQXRNREF3TURBd01EQXdNREF3WHpBeE13PT0%3D)`,
  );
});

test("searchPeople: ODI's search_people url (filters as ODI writes them)", () => {
  const recipe = voyager.searchPeople("senior engineer", 10, "15c671c3162c043443995439a3d3b6dd", {
    regions: ["urn:li:fsd_geo:103644278", "urn:li:fsd_geo:102257491"],
    industries: ["96"],
    profileLanguages: ["sv"],
  });
  expect(recipe.url).toBe(
    "https://www.linkedin.com/voyager/api/graphql?includeWebMetadata=true&variables=(start:10,count:10,query:(keywords:senior%20engineer,flagshipSearchIntent:SEARCH_SRP,queryParameters:List((key:geoUrn,value:List(urn:li:fsd_geo:103644278,urn:li:fsd_geo:102257491)),(key:industry,value:List(96)),(key:profileLanguage,value:List(sv)),(key:resultType,value:List(PEOPLE)))))&queryId=voyagerSearchDashClusters.15c671c3162c043443995439a3d3b6dd",
  );
});

test("searchPeople without filters writes no empty first parameter", () => {
  // ODI would write List(,(key:resultType... here; the browser's form has no comma.
  expect(voyager.searchPeople("senior engineer", 0, "abc").url).toContain(
    "queryParameters:List((key:resultType,value:List(PEOPLE)))",
  );
});

test("profile: ODI's fetch_contactinfo url", () => {
  expect(voyager.profile("fake-vanity", "c7452e58fa37646d09dae4920fc5b4b9").url).toBe(
    "https://www.linkedin.com/voyager/api/graphql?includeWebMetadata=true&variables=(memberIdentity:fake-vanity)&queryId=voyagerIdentityDashProfiles.c7452e58fa37646d09dae4920fc5b4b9",
  );
});

test("quote leaves what Python's quote leaves, and encodes the rest", () => {
  expect(voyager.quote("a b/c(d)!'*~_.-é")).toBe("a%20b%2Fc%28d%29%21%27%2A~_.-%C3%A9");
});

test("headersFor: ODI's presets plus the csrf token", () => {
  expect(voyager.headersFor("graphql", "ajax:1")).toEqual({
    accept: "application/vnd.linkedin.normalized+json+2.1",
    "x-restli-protocol-version": "2.0.0",
    "x-li-lang": "en_US",
    "csrf-token": "ajax:1",
  });
  expect(voyager.headersFor("message", "ajax:1")).toEqual({
    "Content-Type": "text/plain;charset=UTF-8",
    Accept: "application/json",
    "x-restli-protocol-version": "2.0.0",
    "csrf-token": "ajax:1",
  });
  expect(voyager.headersFor("me", "ajax:1")).toEqual({ "csrf-token": "ajax:1" });
});

test("no recipe carries Origin, Referer or a csrf token as a header: the client adds them", () => {
  const recipes = [
    voyager.me(),
    voyager.conversations(MAILBOX),
    voyager.messagesLatest(CONVERSATION),
    voyager.searchPeople("x", 0, "abc"),
    voyager.profile("x", "abc"),
    voyager.sendMessage({ conversationUrn: CONVERSATION, text: "hi", mailboxUrn: MAILBOX }),
    network.connectionCount(),
    network.connections(0),
    network.invitationsReceived(),
    network.sendInvite("ACoAAFake", "", 1),
    feed.notifications(0, 10),
    feed.feed(0, 10, "abc"),
    feed.imageUploadSlot("a.png", 10),
    feed.createPost({ text: "hi", visibility: "ANYONE" }, "abc"),
  ];
  for (const recipe of recipes) {
    const names = Object.keys(recipe.headers).map((name) => name.toLowerCase());
    expect(names).not.toContain("origin");
    expect(names).not.toContain("referer");
    expect(names).not.toContain("csrf-token");
    expect(recipe.url.startsWith("https://www.linkedin.com/")).toBe(true);
  }
  expect(voyager.REFERER).toBe("https://www.linkedin.com/");
});

test("ODI's network recipes: connection count, connections, invitations, invite", () => {
  expect(network.connectionCount()).toEqual({
    url: "https://www.linkedin.com/voyager/api/relationships/connectionsSummary",
    method: "GET",
    headers: {
      accept: "application/vnd.linkedin.normalized+json+2.1",
      "x-restli-protocol-version": "2.0.0",
      "x-li-lang": "en_US",
    },
    kind: "graphql",
  });
  const page = network.connections(20);
  expect(page.url).toBe(
    "https://www.linkedin.com/flagship-web/rsc-action/actions/pagination?sduiid=com.linkedin.sdui.pagers.mynetwork.connectionsList",
  );
  expect(page.headers).toEqual({ "Content-Type": "application/json", Accept: "text/x-rsc" });
  expect(JSON.parse(page.body ?? "").paginationRequest.requestedArguments.payload.startIndex).toBe(
    20,
  );
  expect(network.invitationsReceived().url).toBe(
    "https://www.linkedin.com/flagship-web/mynetwork/invitation-manager/received",
  );
  const invite = network.sendInvite("ACoAAFake", "Hello", 1700000000000);
  expect(invite.url).toBe(
    "https://www.linkedin.com/voyager/api/voyagerRelationshipsDashMemberRelationships?action=verifyQuotaAndCreateV2",
  );
  expect(invite.headers).toEqual({
    "Content-Type": "application/json",
    "x-li-page-instance": "urn:li:page:d_flagship3_profile_view_base;1700000000000",
  });
  expect(JSON.parse(invite.body ?? "")).toEqual({
    invitee: { inviteeUnion: { memberProfile: "urn:li:fsd_profile:ACoAAFake" } },
    customMessage: "Hello",
  });
  // No note: no customMessage key at all, as the web client sends it.
  expect(JSON.parse(network.sendInvite("ACoAAFake", "", 1).body ?? "")).not.toHaveProperty(
    "customMessage",
  );
});

test("feed and posting recipes: notifications, the main feed, the upload slot and post-create", () => {
  expect(feed.notifications(0, 10).url).toBe(
    "https://www.linkedin.com/voyager/api/voyagerIdentityDashNotificationCards?decorationId=com.linkedin.voyager.dash.deco.identity.notifications.CardsCollectionWithInjectionsNoPills-24&count=10&q=filterVanityName&filterVanityName=all",
  );
  expect(feed.feed(0, 3, "55182db30ea9496ed9853e2ec11209cc").url).toBe(
    "https://www.linkedin.com/voyager/api/graphql?includeWebMetadata=true&variables=(start:0,count:3,sortOrder:MEMBER_SETTING)&queryId=voyagerFeedDashMainFeed.55182db30ea9496ed9853e2ec11209cc",
  );
  expect(JSON.parse(feed.imageUploadSlot("cat.jpg", 1234).body ?? "")).toEqual({
    mediaUploadType: "IMAGE_SHARING",
    fileSize: 1234,
    filename: "cat.jpg",
  });
  const post = feed.createPost(
    { text: "Hello", visibility: "CONNECTIONS_ONLY", imageUrn: "urn:li:digitalmediaAsset:X" },
    "12edc89bf35c59e5b05ae2eb5f51fd28",
  );
  expect(post.url).toBe(
    "https://www.linkedin.com/voyager/api/graphql?action=execute&queryId=voyagerContentcreationDashShares.12edc89bf35c59e5b05ae2eb5f51fd28",
  );
  expect(JSON.parse(post.body ?? "")).toEqual({
    variables: {
      post: {
        allowedCommentersScope: "ALL",
        intendedShareLifeCycleState: "PUBLISHED",
        paidEndorsement: false,
        origin: "FEED",
        visibilityDataUnion: { visibilityType: "CONNECTIONS_ONLY" },
        commentary: { text: "Hello", attributesV2: [] },
        media: { category: "IMAGE", mediaUrn: "urn:li:digitalmediaAsset:X" },
      },
    },
    queryId: "voyagerContentcreationDashShares.12edc89bf35c59e5b05ae2eb5f51fd28",
    includeWebMetadata: true,
  });
});

test("sendMessage to a profile: ODI's body", () => {
  const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
  const recipe = voyager.sendMessage(
    {
      recipientProfileUrn: "urn:li:fsd_profile:ACoAAFAKERECIPIENT00000000000000000001",
      text: "Hello there",
      mailboxUrn: MAILBOX,
    },
    () => ids.shift() ?? "",
  );
  expect(recipe).toMatchObject({
    url: "https://www.linkedin.com/voyager/api/voyagerMessagingDashMessengerMessages?action=createMessage",
    method: "POST",
    kind: "message",
  });
  expect(JSON.parse(recipe.body ?? "")).toEqual({
    message: {
      body: { attributes: [], text: "Hello there" },
      originToken: "11111111-1111-4111-8111-111111111111",
      renderContentUnions: [],
    },
    mailboxUrn: MAILBOX,
    trackingId: "22222222-2222-42",
    dedupeByClientGeneratedToken: false,
    hostRecipientUrns: ["urn:li:fsd_profile:ACoAAFAKERECIPIENT00000000000000000001"],
  });
});

test("sendMessage into a conversation puts conversationUrn in the message and no recipients", () => {
  const body = JSON.parse(
    voyager.sendMessage({ conversationUrn: CONVERSATION, text: "Hi", mailboxUrn: MAILBOX }).body ??
      "",
  );
  expect(body.message.conversationUrn).toBe(CONVERSATION);
  expect(body.hostRecipientUrns).toBeUndefined();
  expect(body.message.body.text).toBe("Hi");
});
