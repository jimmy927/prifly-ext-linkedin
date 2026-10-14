# LinkedIn's internal requests, as this plugin makes them

Every request goes through the prifly Helper's `helper.fetch` in the reader's
own browser, with the browser's cookies. No tab is opened and no page script
runs. What every call carries:

- `csrf-token`: the `JSESSIONID` cookie without its quotes (`"ajax:123…"` →
  `ajax:123…`). The cookie comes back with the first answer
  (`cookies: ["JSESSIONID"]` on a `GET /robots.txt`), and is kept in memory
  only (ODI: `executors/plugin_executor.py`).
- `Origin: https://www.linkedin.com` and `Referer: https://www.linkedin.com/`,
  ODI's Chrome plugin rule (`chrome_plugin/src/background.ts:154-199`).
- ODI's header preset for the kind of call (`header_presets.py`):

| Kind | Headers |
|---|---|
| me | none |
| graphql (a read) | `accept: application/vnd.linkedin.normalized+json+2.1`, `x-restli-protocol-version: 2.0.0`, `x-li-lang: en_US` |
| graphql-post | the graphql preset plus `Content-Type: application/json` |
| message | `Content-Type: text/plain;charset=UTF-8`, `Accept: application/json`, `x-restli-protocol-version: 2.0.0` |
| rest | `Content-Type: application/json` |
| rsc (flagship-web) | `Content-Type: application/json`, `Accept: text/x-rsc`, `x-li-rsc-stream: true` |

A 401, 403 or 999, a 200 whose JSON says `status: 403`, or a final url on
`/login`, `/checkpoint`, `/authwall` or `/uas/` stops every call until a
`/voyager/api/me` succeeds (`linkedin_me`, or the status line's check every
15 minutes). A 429 pauses everything for 12 hours.

## Where each request comes from

| Request | Source | Checked |
|---|---|---|
| me, conversations, messages, send message | ODI recipes (`conversation.py`, `message.py`, `profile.py`), live in ODI | ODI, in production |
| people search, profile + contact info | ODI recipes (`search.py`, `contactinfo.py`); query ids rotate | ODI, in production |
| connection count | Voyager `relationships/connectionsSummary` | verified live 2026-10-14 |
| connection list | ODI `connection.py` (RSC) | ODI, in production |
| invitations received, send invitation | ODI `invitation.py`, `invite.py` | ODI, in production |
| notifications | recorded web-client call, ODI `docs/linkedin-page-load/calls/0026_…NotificationCards.json` | recorded 2025-10-18; verified live 2026-10-14 (empty-state answer, see below) |
| feed | recorded web-client call, ODI `docs/linkedin-page-load/calls/26_GET_voyagerFeedDashMainFeed….json` | recorded 2025-10-18; not run by this plugin live |
| image upload slot, upload PUT | LinkedIn's bundle (`vector/utils/media-upload-metadata-request`), ODI `media_upload.py` for the message form | **unverified** |
| create post | LinkedIn's bundle (`sharing-shared/utils/share-create-request`, `graphql-queries/mutations/sharing/post-create.graphql`) | **unverified** |

The notifications and connection-count reads were run live on 2026-10-14
through `linkedin_api` (GETs only). The upload and the post have not been
sent live: a post must not be published to find out.

## Query ids

LinkedIn rotates GraphQL query ids with its builds. Each is declared in its
script bundles as

    e.default=n(!0,{kind:"query",id:"voyagerFeedDashMainFeed.55182db30ea9496ed9853e2ec11209cc",typeName:"com.linkedin.953b…",name:"relevance-feed"})

which is what ODI's lic-key extractor (`executors/lic_keys_extractor.py`)
matches. This plugin:

1. tries the stored id (first the one shipped, ODI's lic keys of 2025-10-13);
2. on a 400 for it, `GET https://www.linkedin.com/feed/` (signed in, the
   `linkedin` lane), takes the `<script src>` on `static.licdn.com` without
   `/assets/`, and fetches them on their own lane (`licdn`, 1 s apart,
   `credentials: omit`) until every wanted name is found (at most 40);
3. stores what it found in `state/query-ids.json` and repeats a read once
   with the new id. A write is not repeated. The bundles are read at most
   every 10 minutes.

| Kind | Module | Name | Shipped id |
|---|---|---|---|
| search | `voyagerSearchDashClusters` | `search-cluster-collection` | `15c671c3162c043443995439a3d3b6dd` |
| profile | `voyagerIdentityDashProfiles` | `profile-contact-info-finder` | `c7452e58fa37646d09dae4920fc5b4b9` |
| feed | `voyagerFeedDashMainFeed` | `relevance-feed` | `55182db30ea9496ed9853e2ec11209cc` |
| post | `voyagerContentcreationDashShares` | `post-create` | `12edc89bf35c59e5b05ae2eb5f51fd28` |

The messaging ids (`messengerConversations.9501…`, `messengerMessages.…`) do
not rotate this way and stay hardcoded, as in ODI.

## Notifications

Recorded 2025-10-18 from the web client (ODI `docs/linkedin-page-load`);
verified live 2026-10-14.

    GET /voyager/api/voyagerIdentityDashNotificationCards
        ?decorationId=com.linkedin.voyager.dash.deco.identity.notifications.CardsCollectionWithInjectionsNoPills-24
        &count=10&q=filterVanityName&filterVanityName=all[&start=10]

- Headers: the graphql preset, plus `x-li-deco-include-micro-schema: true`
  (the web client also sent `x-li-track` and `x-li-page-instance`, left out).
- No rotating query id; the decoration's `-24` may move with a build.
  `filterVanityName` is the pill: `all` (what the plugin asks), `my_posts_all`,
  …; without it LinkedIn answers the `all` filter too.
- Answer (normalized JSON): `data.metadata.numUnseen`, `data.metadata.nextStart`,
  `data["*elements"]` → `included[]` of `$type`
  `com.linkedin.voyager.dash.identity.notifications.Card`, each with
  `headline.text`, `contentPrimaryText` (a list of texts in this decoration,
  often null), `publishedAt` (epoch ms), `read`, `cardAction.actionTarget` (a
  path such as `/feed/?highlightedUpdateUrn=…`), `entityUrn`
  `urn:li:fsd_notificationCard:(<KIND>,urn:li:uniqueSuffix:(…))` with kinds
  like `BIRTHDAY_PROP`, `REACTIONS_BY_YOUR_NETWORK`, `JOB_CHANGE_PROP`.
- Nothing to show (live 2026-10-14): HTTP 200, `data.elements: []`,
  `metadata.numUnseen: 0`, `metadata["*emptySectionCard"]` =
  `urn:li:fsd_notificationCard:(emptySectionCard,empty_section_card)`, and in
  `included[]` that empty-state `Card` (`headline` "No notifications yet",
  `publishedAt: null`, `read: null`, action "Build your network" →
  `/mynetwork/`), a `NotificationBanner` collection (the Windows-app banner)
  and the `NotificationFilter` (`vanityName: "all"`). The plugin never counts
  the empty-state card, or any card without `publishedAt`, as a notification;
  it quotes its headline instead.
- The web client's notifications page is now a flagship-web SDUI screen
  (`GET /flagship-web/notifications/`, RSC or server-rendered HTML,
  500–700 kB, screen `com.linkedin.sdui.flagshipnav.notifications.Notifications`).
  On 2026-10-14 its server-rendered HTML showed the same empty state for the
  same session ("0 notifications", "No notifications yet" under All), so
  the REST call above answers what LinkedIn's own page shows; the plugin
  keeps it. The `my_posts_all` filter answered its own empty state
  ("No new post activities") the same day.

## Feed

Recorded 2025-10-18 from the web client.

    GET /voyager/api/graphql?includeWebMetadata=true
        &variables=(start:0,count:3,sortOrder:MEMBER_SETTING)
        &queryId=voyagerFeedDashMainFeed.<id>

- Headers: the graphql preset.
- Answer: `data.data.feedDashMainFeedByMainFeed` with
  `metadata.paginationToken`, `paging.total`, `*elements` →
  `included[]` `com.linkedin.voyager.dash.feed.Update`:
  `actor.name.text`, `actor.description.text` (headline or followers),
  `actor.subDescription.text` (`"15h •   "`, `"Promoted"`),
  `header.text.text` (`"<Name> loves this"`), `commentary.text.text`,
  `metadata.backendUrn` (`urn:li:activity:…`), `socialContent.shareUrl`,
  `*socialDetail` → `SocialDetail.*totalSocialActivityCounts` →
  `SocialActivityCounts.numLikes`, `numComments`, `numShares`. A sponsored
  update's `entityUrn` holds `sponsoredContentV2`.
- A later page: `variables=(start:10,count:10,paginationToken:<token>,sortOrder:MEMBER_SETTING)`
  — **unverified**, the recorded call is a first page.

## Create a post (unverified)

Read from LinkedIn's bundle of 2025-10-03 (`static.licdn.com/aero-v1/sc/h/47d899hpmpdv2vglsvz8t8z92`,
captured by ODI). The web client's GraphQL adapter sends a mutation as
`executeMutation`: `POST`, `queryParams.action = "execute"`, and the body
`{ variables, queryId, includeWebMetadata: true }`, with the query id also in
the url.

    POST /voyager/api/graphql?action=execute&queryId=voyagerContentcreationDashShares.<id>
    Content-Type: application/json   (+ the graphql preset)

    {
      "variables": {
        "post": {
          "allowedCommentersScope": "ALL",
          "intendedShareLifeCycleState": "PUBLISHED",
          "paidEndorsement": false,
          "origin": "FEED",
          "visibilityDataUnion": { "visibilityType": "ANYONE" | "CONNECTIONS_ONLY" },
          "commentary": { "text": "<the post>", "attributesV2": [] },
          "media": { "category": "IMAGE", "mediaUrn": "urn:li:digitalmediaAsset:…" }   // with an image only
        }
      },
      "queryId": "voyagerContentcreationDashShares.<id>",
      "includeWebMetadata": true
    }

The field names and values are the bundle's own: `share-create-request`
builds `{allowedCommentersScope, intendedShareLifeCycleState, paidEndorsement,
origin, visibilityDataUnion, commentary, media}`; `POST_STATES.PUBLISHED`,
`SHARE_ORIGIN.FEED`, `VALID_COMMENT_RESTRICTION_TYPES.ALL`,
`VALID_VISIBILITY_TYPES` `ANYONE` / `CONNECTIONS_ONLY`; commentary is
`TextViewModel {text, attributesV2: []}`; an image is
`ShareMedia {mediaUrn, category: "IMAGE"}`. Answer shape unknown; the plugin
reports any `urn:li:share|ugcPost|activity:…` it finds in it.

## Upload one image (unverified)

From the bundle's `vector/utils/media-upload-metadata-request`
(`vectorUploadRequest`) and ODI's `recipes/media_upload.py`, which makes the
same call for a message document (recorded live by ODI on 2026-09-20).

1. `POST /voyager/api/voyagerVideoDashMediaUploadMetadata?action=upload`,
   graphql preset + `Content-Type: application/json`, body
   `{"mediaUploadType": "IMAGE_SHARING", "fileSize": <bytes>, "filename": "<name>"}`.
   Answer (ODI's document form): `data.value.urn`, `data.value.singleUploadUrl`
   (on `https://www.linkedin.com/dms-uploads/…`), `data.value.singleUploadHeaders`.
2. `PUT <singleUploadUrl>` with exactly `singleUploadHeaders` and the bytes
   (`bodyBase64`). ODI saw `201` and an empty body for a document.
3. The post names `data.value.urn` as `media.mediaUrn`.

The plugin refuses an upload url that is not on www.linkedin.com.

## The rest, from ODI

| Call | Request |
|---|---|
| me | `GET /voyager/api/me` |
| conversations | `GET /voyager/api/voyagerMessagingGraphQL/graphql?queryId=messengerConversations.9501074288a12f3ae9e3c7ea243bccbf&variables=(query:(predicateUnions:List((conversationCategoryPredicate:(category:PRIMARY_INBOX)))),count:20,mailboxUrn:<quoted urn>)` |
| messages | `…graphql?queryId=messengerMessages.5846eeb71c981f11e0134cb6626cc314&variables=(conversationUrn:<quoted urn>)`; before a time: `messengerMessages.d8ea76885a52fd5dc5c317078ab7c977` with `(deliveredAt:<ms>,conversationUrn:…,countBefore:20,countAfter:0)` |
| send message | `POST /voyager/api/voyagerMessagingDashMessengerMessages?action=createMessage`, body `{message:{body:{attributes:[],text},originToken,renderContentUnions:[]},mailboxUrn,trackingId,dedupeByClientGeneratedToken:false,hostRecipientUrns:[<profile urn>]}` |
| people search | `GET /voyager/api/graphql?includeWebMetadata=true&variables=(start:<n>,count:10,query:(keywords:<quoted>,flagshipSearchIntent:SEARCH_SRP,queryParameters:List((key:resultType,value:List(PEOPLE)))))&queryId=voyagerSearchDashClusters.<id>` |
| profile + contact info | `GET /voyager/api/graphql?includeWebMetadata=true&variables=(memberIdentity:<vanity>)&queryId=voyagerIdentityDashProfiles.<id>`; the target's `Profile` in `included[]` carries `emailAddress.emailAddress`, `phoneNumbers[].phoneNumber.number`, `websites[].url` |
| connection count (not ODI's; verified live 2026-10-14) | `GET /voyager/api/relationships/connectionsSummary`, graphql preset; answer `{ data: { numConnections: <n>, $type: …ConnectionsSummary, entityUrn: "urn:li:fs_relConnectionsSummary:<profile id>", …Facets: null }, included: [] }`. It replaces ODI's `POST /flagship-web/mynetwork/invite-connect/connections` (rsc), whose answer held no `totalConnectionsCount` for the plugin on 2026-10-14. |
| connections | `POST /flagship-web/rsc-action/actions/pagination?sduiid=com.linkedin.sdui.pagers.mynetwork.connectionsList` (rsc without `x-li-rsc-stream`), ODI's pagination body with `startIndex`; answer: RSC lines with vanity names, names, "Connected on …" |
| invitations received | `POST /flagship-web/mynetwork/invitation-manager/received` (rsc), body `NavigateToScreen … InvitationManagerReceived`; answer: RSC lines, each accept button's payload (`invitationUrn.invitationId`, `profileUrn.profileId`, `firstName`, `lastName`) |
| send invitation | `POST /voyager/api/voyagerRelationshipsDashMemberRelationships?action=verifyQuotaAndCreateV2`, rest preset + `x-li-page-instance: urn:li:page:d_flagship3_profile_view_base;<ms>`, body `{invitee:{inviteeUnion:{memberProfile:"urn:li:fsd_profile:<id>"}}, customMessage?}` (note ≤ 200 characters, no key without a note); answer `value.invitationUrn` |
