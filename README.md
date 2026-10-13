# prifly-ext-linkedin

Your LinkedIn inbox in prifly. It reads your own LinkedIn (messages, the people
in them, their profiles) through your signed-in browser, and sends a reply only
after you approve the draft.

**It needs the prifly Helper**, the browser extension that runs this plugin's
requests inside your own signed-in browser. Install it and pair it with prifly
in Settings → Browser Helper. Without it the launcher shows one row, "Set up
the prifly Helper" whose line says what is missing. The status bar is never
used.
There is no LinkedIn app to register and no password or token to give anyone.

## What you get

- **A launcher, "From a LinkedIn conversation…"**: your inbox as a board with
  the columns Unread, Your turn, Their turn and Older (no activity in 14 days).
  Picking a thread fills the New session form with the whole conversation, who
  it is with and the thread's address. The session carries a chip,
  "LinkedIn: Name · N new", whose menu opens the thread in your browser and,
  only when you pick it, brings the new messages into the session.
- **Six tools** for every session: `linkedin_me`, `linkedin_my_conversations`,
  `linkedin_thread`, `linkedin_search_people`, `linkedin_profile` and
  `linkedin_send_message`. A send shows you the draft in a dialog, which you
  may edit; nothing goes until you confirm. The same text to the same person
  is refused for 12 hours.
- **The Helper's state on the board**, not in the status bar: a "prifly Helper
  connected · N unread" row and "Check for new messages now" under the board,
  or one row saying what is missing ("Helper offline", "needs pairing", "not
  installed", "Sign in to LinkedIn in your browser").

## Staying on the safe side of LinkedIn

One LinkedIn call at a time, at least 25 s apart and at most 60 an hour. The
inbox is read every 5 minutes (setting), only between your active hours and
only one page, plus the threads that changed (at most 10 a poll). Profile
views (10 a day) and searches (20 a day) are capped by settings. The first
sign-out answer (401, 403, 999 or a redirect to a login or checkpoint page)
stops every call until a `/me` check succeeds; it is repeated every 30
minutes, or when you pick the sign-in row on the board.

## Where things are

| File | What it is |
|---|---|
| `prifly-extension.json` | Manifest: the Helper site, the launcher, the settings |
| `index.ts` | What prifly imports: `activate` and the launcher hooks |
| `runtime.ts`, `context.ts` | Wiring, and what the parts share (api, client, store, settings, clock) |
| `tools.ts`, `send-tool.ts`, `tool-kit.ts` | The six tools |
| `poller.ts` | The timed inbox read, `pollNow()` and the dead-session re-check |
| `board.ts`, `launch-prompt.ts` | The board, a thread opened whole, the launch prompt |
| `chips.ts` | The session chips, and the Helper-state text the board shows |
| `inbox.ts`, `profiles.ts`, `format.ts` | The cached inbox and threads, kept profiles, plain formatting |
| `client.ts` and its neighbours | The LinkedIn client: recipes, parsing, pacing, the dead-session rule, the send guard |
| `helper.ts` | The only module that touches `api.helper` |

## Checks

`bun test test/`, `bun run typecheck` and `bun run check`. The tests run
against a fake Helper (`test/fake-helper.ts`) that answers from scrubbed
recordings in `test/replies/`, and a fake api (`test/fake-api.ts`).

## License and contributing

Source-available under the Functional Source License 1.1 with an Apache 2.0 future license (`LICENSE.md`): use it, change it and fix it freely, but not to offer a competing product. Each version becomes Apache 2.0 two years after its release.

Pull requests are welcome. Before one can be merged, its author signs the contributor agreement (`CLA.md`), which assigns the copyright in the contribution to The Startup Factory AB; the CLA bot asks for it on the pull request.
