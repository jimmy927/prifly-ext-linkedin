# prifly-ext-linkedin

Your LinkedIn as tools for any prifly session. Ask in plain words ("what are
the updates today", "who invited me", "reply to Sofia that Thursday works")
and the session answers through the `linkedin_*` tools. There is no board,
chip or launcher.

The tools call LinkedIn's own internal API (Voyager REST and GraphQL, and the
flagship-web calls) with your signed-in browser's session, the way ODI's
Artemis helper does. No LinkedIn tab is opened and no page is read.

**It needs the prifly Helper**, the browser extension that makes this plugin's
requests inside your own signed-in browser. Install it and pair it with prifly
in Settings → Browser Helper. There is no LinkedIn app to register and no
password or token to give anyone.

## The tools

| Tool | What it does |
|---|---|
| `linkedin_me` | Who is signed in; after you sign in again, the check that lets the others run |
| `linkedin_my_conversations`, `linkedin_thread` | Your inbox, and one conversation as Markdown |
| `linkedin_send_message` | A reply in a thread, or a first message to a profile (confirm card) |
| `linkedin_notifications` | Your notifications, newest first |
| `linkedin_feed` | Your home feed: who posted what, reactions, comments, links |
| `linkedin_create_post` | A post, with at most one image (confirm card) |
| `linkedin_search_people`, `linkedin_profile`, `linkedin_contact_info` | People search, a profile card, the email/phones/websites a member shares with you |
| `linkedin_connection_count`, `linkedin_connections` | How many connections you have, and the list ten at a time |
| `linkedin_invitations`, `linkedin_send_invitation` | Invitations waiting for you; inviting someone, with an optional note (confirm card) |
| `linkedin_api` | Any other internal call under `/voyager/api/` or `/flagship-web/`; anything but a GET gets a confirm card |

Every write first shows prifly's confirm card with exactly what will go out
and to whom. Cancel, and the tool answers "Not done: you cancelled" and sends
nothing. On a prifly with the "confirm-edit" feature the message, invitation
note or post text is editable on the card and exactly the edited text goes
out (the answer says it was edited); an emptied message or post, or a note
over 200 characters, is refused. The same message text to the same person is refused for 12 hours.

Settings → Extensions shows one line for the plugin: "Connected through
Chrome · 812 connections · 3 unread · checked 14:02", or what is missing
("prifly Helper offline", "Signed out of LinkedIn"). It is drawn only from
what tool calls already read. The plugin never asks LinkedIn in the
background: no timer, nothing at start-up or when the Helper connects. Until
a session uses a LinkedIn tool it says "Not checked yet". After a sign-out
stop, the next `linkedin_me` call brings it back.

## Staying on the safe side of LinkedIn

One LinkedIn call at a time, at least 25 s apart (±20%) and at most 60 an
hour, as ODI paces its bots. Day caps: 10 profiles and 20 searches (both
settings), 30 messages, 15 invitations, 5 posts and 20 `linkedin_api` writes;
searches and writes also need 60 s between them. The first sign-out answer
(401, 403, 999, or a redirect to a login or checkpoint page) stops every call
until a `/me` check succeeds: sign in to LinkedIn in your browser, then ask the
session to check (`linkedin_me`). A 429 pauses everything for 12 hours.

LinkedIn rotates the ids of some GraphQL queries (search, profile, feed,
posting). The plugin finds the current ones in LinkedIn's own script bundles,
fetched through the Helper, when LinkedIn answers 400 to an old one.
`docs/page-notes.md` lists every request, its answer and what is verified.

## Where things are

| File | What it is |
|---|---|
| `prifly-extension.json` | Manifest: the Helper sites and the settings |
| `index.ts`, `runtime.ts`, `context.ts` | `activate`, the wiring, and what the parts share |
| `tools.ts`, `network-tools.ts`, `feed-tools.ts`, `send-tool.ts`, `api-tool.ts`, `tool-kit.ts` | The tools, and the confirm card every write goes through |
| `status.ts` | The status line |
| `client.ts` | Every LinkedIn call: CSRF token, Origin/Referer, the sign-out stop, query-id refresh |
| `voyager.ts`, `recipes-network.ts`, `recipes-feed.ts` | The requests, as pure functions |
| `extract.ts`, `extract-feed.ts`, `rsc.ts`, `json.ts` | Reading LinkedIn's answers |
| `query-ids.ts` | Finding the current query ids in LinkedIn's bundles |
| `network.ts`, `posts.ts`, `inbox.ts`, `profiles.ts` | The calls behind the network, feed and posting tools; the kept inbox and profiles |
| `pace.ts`, `session.ts`, `guard.ts`, `state.ts` | Pacing and day caps, the sign-out rule, the 12 h send guard, the state files |
| `helper.ts` | The only module that touches `api.helper`, and only its `fetch` |

## Checks

`bun test`, `bun run typecheck` and `bun run check`. The tests run against a
fake Helper (`test/fake-helper.ts`) that answers from scrubbed recordings in
`test/replies/` and invented replies, and a fake api (`test/fake-api.ts`)
whose confirm card can be cancelled.

## License and contributing

Source-available under the Functional Source License 1.1 with an Apache 2.0 future license (`LICENSE.md`): use it, change it and fix it freely, but not to offer a competing product. Each version becomes Apache 2.0 two years after its release.

Pull requests are welcome. Before one can be merged, its author signs the contributor agreement (`CLA.md`), which assigns the copyright in the contribution to The Startup Factory AB; the CLA bot asks for it on the pull request.
