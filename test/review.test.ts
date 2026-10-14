import { expect, test } from "bun:test";
import { vanityFrom } from "../client";
import { UNKNOWN_READ } from "../failure";
import { BUNDLE_PAGE } from "../query-ids";
import { targetFor } from "../send-target";
import { RATE_LIMIT_PAUSE_MS } from "../session";
import {
  DEAD_999,
  DEFAULT_ROUTES,
  fakeHelper,
  PRIME_URL,
  type Route,
  UNKNOWN,
} from "./fake-helper";
import { rig } from "./util";

const THREAD = "2-FakeBlob0001AAAAAAAAAAAAAAAAAAAAAAAA";
const MAILBOX = "urn:li:fsd_profile:ACoAAFakeProfile0001AAAAAAAAAAAAAAAAAAA";
const isSend = (url: string) => url.includes("action=createMessage");

test("recover() during a 429 pause sends nothing, although the session is also dead", async () => {
  const { client, fake, store, time } = rig();
  store.write("session", {
    dead: { at: time.now(), status: 999 },
    pausedUntil: time.now() + RATE_LIMIT_PAUSE_MS,
  });
  expect(await client.recover()).toMatchObject({ ok: false, reason: "rate-limited" });
  expect(fake.fetches).toHaveLength(0);
});

test("an unknown answer to a read says to try again, not that something may have been sent", async () => {
  const { client, fake } = rig();
  fake.queue(UNKNOWN);
  const result = await client.me();
  expect(result).toMatchObject({ ok: false, reason: "unknown", message: UNKNOWN_READ });
  expect(result.ok ? "" : result.message).not.toContain("sent");
});

test("a bare thread id and its full conversation urn are one recipient for the 12 h guard", async () => {
  const { client, fake, time } = rig();
  expect(await client.send({ thread: THREAD, text: "Hello" })).toMatchObject({ ok: true });
  const before = fake.fetches.length;
  time.advance(61_000);
  const full = `urn:li:msg_conversation:(${MAILBOX},${THREAD})`;
  expect(client.sendRefusal({ thread: full, text: "Hello" })).toMatchObject({
    reason: "duplicate",
  });
  expect(await client.send({ thread: full, text: "Hello" })).toMatchObject({
    reason: "duplicate",
  });
  expect(fake.fetches).toHaveLength(before);
});

test("vanityFrom never throws on a malformed %-escape", () => {
  expect(vanityFrom("https://www.linkedin.com/in/elin%20s/")).toBe("elin s");
  expect(vanityFrom("https://www.linkedin.com/in/bad%E0%A4%A/")).toBe("bad%E0%A4%A");
  expect(vanityFrom("100%")).toBe("100%");
});

test("profile() with a malformed vanity returns a result instead of throwing", async () => {
  const { client } = rig();
  const result = await client.profile("https://www.linkedin.com/in/bad%E0%A4%A/");
  expect(typeof result.ok).toBe("boolean");
});

test("searchPeople and profile: an offline Helper is offline, with nothing fetched and not counted", async () => {
  const { client, fake, store } = rig();
  fake.setStatus({ state: "offline" });
  expect(await client.searchPeople("engineer")).toMatchObject({ ok: false, reason: "offline" });
  expect(await client.profile("someone")).toMatchObject({ ok: false, reason: "offline" });
  expect(fake.fetches).toHaveLength(0);
  expect(store.read("ledger").counts.search).toBe(0);
  expect(store.read("ledger").counts.profile).toBe(0);
});

test("searchPeople and profile: a capped reader fetches nothing", async () => {
  const { client, fake } = rig({
    settings: () => ({ profileViewsPerDay: 1, searchesPerDay: 1 }),
  });
  expect(await client.profile("one")).toMatchObject({ ok: true });
  const before = fake.fetches.length;
  expect(await client.profile("two")).toMatchObject({ ok: false, reason: "capped" });
  expect(fake.fetches).toHaveLength(before);
});

test("the bundle page landing on a sign-in page marks the session dead", async () => {
  const signIn: Route = {
    when: (request) => request.url === BUNDLE_PAGE,
    reply: { status: 200, url: "https://www.linkedin.com/uas/login?x=1", body: "<html></html>" },
  };
  const always400: Route = {
    when: (request) => request.url.includes("voyagerSearch"),
    reply: { status: 400 },
  };
  const { client } = rig({}, fakeHelper({ routes: [signIn, always400, ...DEFAULT_ROUTES] }));
  await client.searchPeople("engineer");
  expect(client.blocked()).toMatchObject({ reason: "dead" });
});

test("a 999 on the robots.txt priming request marks the session dead and stops the call", async () => {
  const priming = {
    when: (request: { url: string }) => request.url === PRIME_URL,
    reply: DEAD_999,
  };
  const { client, fake } = rig({}, fakeHelper({ routes: [priming, ...DEFAULT_ROUTES] }));
  expect(await client.me()).toMatchObject({ ok: false, reason: "dead", status: 999 });
  expect(client.blocked()).toMatchObject({ reason: "dead" });
  expect(fake.voyager()).toHaveLength(0);
});

test("a group thread uses conversationUrn; a 1:1 thread uses the other person's profile urn", () => {
  const person = (n: number) => ({
    name: "",
    headline: "",
    vanity: "",
    urn: `urn:li:fsd_profile:Fake${n}`,
  });
  const urn = `urn:li:msg_conversation:(${MAILBOX},${THREAD})`;
  const conversation = (people: ReturnType<typeof person>[]) =>
    [{ urn, threadId: THREAD, people }] as never;
  expect(targetFor(THREAD, conversation([person(1)]), urn)).toEqual({
    kind: "target",
    target: { recipientProfileUrn: "urn:li:fsd_profile:Fake1" },
  });
  expect(targetFor(THREAD, conversation([person(1), person(2)]), urn)).toEqual({
    kind: "target",
    target: { conversationUrn: urn },
  });
  expect(targetFor("2-other", conversation([person(1)]), urn)).toEqual({ kind: "missing" });
});

test("a send to an unlisted thread sends nothing", async () => {
  const { client, fake } = rig();
  const result = await client.send({ thread: "2-NotInTheInbox", text: "Hi" });
  expect(result).toMatchObject({ ok: false, reason: "error" });
  expect(fake.fetches.filter((each) => isSend(each.request.url))).toHaveLength(0);
});
