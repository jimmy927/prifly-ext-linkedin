import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { csrfFromCookie, LinkedIn } from "../client";
import { classify, clearDead, isBlocked, RATE_LIMIT_PAUSE_MS } from "../session";
import { StateStore } from "../state";
import * as voyager from "../voyager";
import {
  CHECKPOINT,
  DEAD_401,
  DEAD_999,
  FAKE_CSRF,
  FAKE_JSESSIONID,
  fakeHelper,
  PRIME_URL,
  RATE_LIMITED,
  UNKNOWN,
} from "./fake-helper";
import { rig, tempStore } from "./util";

const MAILBOX = "urn:li:fsd_profile:ACoAAFakeProfile0001AAAAAAAAAAAAAAAAAAA";
const LANE = { site: "linkedin", cookies: ["JSESSIONID"] };
/** ODI's Chrome plugin rule: this Origin and Referer on every LinkedIn call. */
const ODI_RULE = { origin: "https://www.linkedin.com", referer: "https://www.linkedin.com/" };

test("me: the request, its headers, origin, referer, retry and lane", async () => {
  const { client, fake } = rig();
  const result = await client.me();
  expect(result).toMatchObject({
    ok: true,
    value: { name: "Sofia Lindqvist", mailboxUrn: MAILBOX },
  });
  // The CSRF token is read from the cookie of a harmless first request, then sent as a header.
  expect(fake.fetches.map((each) => each.request.url)).toEqual([
    PRIME_URL,
    "https://www.linkedin.com/voyager/api/me",
  ]);
  expect(fake.fetches[1]).toEqual({
    request: {
      url: "https://www.linkedin.com/voyager/api/me",
      method: "GET",
      headers: { "csrf-token": FAKE_CSRF },
      ...ODI_RULE,
    },
    options: { ...LANE, retry: "safe" },
  });
});

test("the csrf-token header is the JSESSIONID cookie without its quotes", async () => {
  const { client, fake } = rig();
  fake.queue({ body: {}, cookies: { JSESSIONID: '"ajax:1234567890"' } });
  await client.me();
  await client.me();
  expect(FAKE_JSESSIONID).toBe(`"${FAKE_CSRF}"`);
  // The priming answer carried the fake browser's JSESSIONID; the first /me answer a new one.
  expect(fake.fetches[1]?.request.headers?.["csrf-token"]).toBe(FAKE_CSRF);
  expect(fake.fetches[2]?.request.headers?.["csrf-token"]).toBe("ajax:1234567890");
  expect(csrfFromCookie('"ajax:42"')).toBe("ajax:42");
  expect(csrfFromCookie("ajax:42")).toBe("ajax:42");
});

test("a header named csrf-token in any case is replaced, never sent twice", () => {
  expect(voyager.withCsrf({ "CSRF-Token": "forged", accept: "x" }, "ajax:1")).toEqual({
    accept: "x",
    "csrf-token": "ajax:1",
  });
});

test("conversations: GraphQL headers, ODI's url, parsed, and kept in cache.json", async () => {
  const { client, fake, store } = rig();
  const result = await client.conversations();
  if (!result.ok) throw new Error(result.message);
  expect(result.value.conversations).toHaveLength(20);
  const sent = fake.voyager().map((each) => each.request);
  expect(sent[1]).toEqual({
    url: voyager.conversations(MAILBOX).url,
    method: "GET",
    headers: voyager.headersFor("graphql", FAKE_CSRF),
    ...ODI_RULE,
  });
  expect(fake.voyager()[1]?.options).toEqual({ ...LANE, retry: "safe" });
  const cache = store.read("cache");
  expect(cache.conversations).toHaveLength(20);
  expect(cache.me?.mailboxUrn).toBe(MAILBOX);
});

test("thread: the latest messages, then those before an anchor", async () => {
  const { client, fake } = rig();
  const latest = await client.thread("2-FakeBlob0001AAAAAAAAAAAAAAAAAAAAAAAA");
  expect(latest).toMatchObject({ ok: true, value: { prevCursor: "FakeCursor0001" } });
  const urn = `urn:li:msg_conversation:(${MAILBOX},2-FakeBlob0001AAAAAAAAAAAAAAAAAAAAAAAA)`;
  expect(fake.voyager().at(-1)?.request.url).toBe(voyager.messagesLatest(urn).url);
  await client.thread("2-FakeBlob0001AAAAAAAAAAAAAAAAAAAAAAAA", 1736324937358);
  expect(fake.voyager().at(-1)?.request.url).toBe(voyager.messagesBefore(urn, 1736324937358).url);
});

test("the CSRF token stays in memory: nothing under state/ holds it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "linkedin-csrf-"));
  const { client } = rig({ store: new StateStore(dir) });
  await client.conversations();
  await client.send({ thread: "2-FakeBlob0001AAAAAAAAAAAAAAAAAAAAAAAA", text: "hello" });
  const files = readdirSync(dir);
  expect(files).toContain("cache.json");
  expect(files).toContain("sent.json");
  for (const file of files)
    expect(readFileSync(join(dir, file), "utf8")).not.toContain("7000000000000001");
  expect(files.some((file) => file.endsWith(".tmp"))).toBe(false);
});

test("a 999 sets dead and blocks the next call without a fetch", async () => {
  const { client, fake, store, time } = rig();
  fake.queue(DEAD_999);
  const first = await client.me();
  expect(first).toMatchObject({ ok: false, reason: "dead", status: 999 });
  expect(store.read("session").dead).toEqual({ at: time.now(), status: 999 });
  const before = fake.fetches.length;
  const second = await client.conversations();
  expect(second).toMatchObject({ ok: false, reason: "dead" });
  expect(fake.fetches).toHaveLength(before);
  // Dead survives a restart: a new client over the same store is blocked too.
  const restarted = new LinkedIn({ helper: fake.api, store });
  expect(await restarted.me()).toMatchObject({ ok: false, reason: "dead" });
  expect(fake.fetches).toHaveLength(before);
});

test("a checkpoint redirect sets dead and blocks the next call without a fetch", async () => {
  const { client, fake, store } = rig();
  fake.queue(CHECKPOINT);
  expect(await client.me()).toMatchObject({ ok: false, reason: "dead" });
  expect(isBlocked(store)).toMatchObject({ reason: "dead", status: 200 });
  const before = fake.fetches.length;
  expect(await client.me()).toMatchObject({ ok: false, reason: "dead" });
  expect(fake.fetches).toHaveLength(before);
});

test("a 401 is dead; a 200 whose JSON says status 403 is dead", async () => {
  const first = rig();
  first.fake.queue(DEAD_401);
  expect(await first.client.me()).toMatchObject({ ok: false, reason: "dead", status: 401 });
  const second = rig();
  second.fake.queue({ status: 200, body: { status: 403, message: "CSRF check failed." } });
  expect(await second.client.me()).toMatchObject({ ok: false, reason: "dead" });
});

test("recover() makes the one /me check that clears dead; then calls go out again", async () => {
  const { client, fake, store } = rig();
  fake.queue(DEAD_999);
  await client.me();
  expect(isBlocked(store)).not.toBeNull();
  const recovered = await client.recover();
  expect(recovered).toMatchObject({ ok: true });
  expect(isBlocked(store)).toBeNull();
  expect(await client.conversations()).toMatchObject({ ok: true });
});

test("recover() that is refused again leaves it dead", async () => {
  const { client, fake, store } = rig();
  fake.queue(DEAD_999, 2);
  await client.me();
  expect(await client.recover()).toMatchObject({ ok: false, reason: "dead" });
  expect(isBlocked(store)).toMatchObject({ reason: "dead" });
});

test("a 429 pauses for 12 hours, without a fetch, then lifts", async () => {
  const { client, fake, store, time } = rig();
  fake.queue(RATE_LIMITED);
  expect(await client.me()).toMatchObject({ ok: false, reason: "rate-limited", status: 429 });
  expect(store.read("session").pausedUntil).toBe(time.now() + RATE_LIMIT_PAUSE_MS);
  expect(RATE_LIMIT_PAUSE_MS).toBe(12 * 60 * 60 * 1000);
  const before = fake.fetches.length;
  time.advance(RATE_LIMIT_PAUSE_MS - 1);
  expect(await client.me()).toMatchObject({ ok: false, reason: "rate-limited" });
  expect(fake.fetches).toHaveLength(before);
  time.advance(2);
  expect(await client.me()).toMatchObject({ ok: true });
});

test("an offline Helper stops the call before any fetch", async () => {
  const { client, fake } = rig();
  fake.setStatus({ state: "offline" });
  expect(await client.me()).toMatchObject({ ok: false, reason: "offline" });
  expect(fake.fetches).toHaveLength(0);
});

test("an unknown answer is reported as unknown, not retried and not dead", async () => {
  const { client, fake, store } = rig();
  fake.queue(UNKNOWN);
  expect(await client.me()).toMatchObject({ ok: false, reason: "unknown" });
  expect(fake.voyager()).toHaveLength(1);
  expect(isBlocked(store)).toBeNull();
});

test("a failing Helper call is an error result, not a throw", async () => {
  const { client, fake } = rig();
  fake.queue({ throws: "timeout" });
  expect(await client.me()).toMatchObject({ ok: false, reason: "error" });
});

test("classify covers each answer", () => {
  const answer = (
    status: number,
    url = "https://www.linkedin.com/voyager/api/me",
    body = "{}",
  ) => ({
    status,
    statusText: "",
    headers: {},
    url,
    body,
  });
  expect(classify(answer(200))).toBe("ok");
  expect(classify(answer(401))).toBe("dead");
  expect(classify(answer(403))).toBe("dead");
  expect(classify(answer(999))).toBe("dead");
  expect(classify(answer(429))).toBe("rate-limited");
  expect(classify(answer(500))).toBe("error");
  expect(classify(answer(404))).toBe("error");
  expect(classify({ state: "unknown", commandId: "c" })).toBe("unknown");
  expect(classify(answer(200, "{}", '{"status":403}'))).toBe("dead");
  for (const path of ["/login", "/checkpoint/challenge/x", "/authwall?trk=1", "/uas/login"]) {
    expect(classify(answer(200, `https://www.linkedin.com${path}`))).toBe("dead");
  }
  expect(classify(answer(200, "https://www.linkedin.com/voyager/api/me?variables=(q:login)"))).toBe(
    "ok",
  );
});

test("clearDead clears only dead", () => {
  const store = tempStore();
  store.write("session", { dead: { at: 1, status: 999 }, pausedUntil: 5 });
  clearDead(store);
  expect(store.read("session")).toEqual({ pausedUntil: 5 });
});

test("a fresh client with a fake helper takes pacing from setupPacing", async () => {
  const { setupPacing } = await import("../pace");
  const fake = fakeHelper();
  setupPacing(fake.api);
  expect(fake.paced).toEqual([
    { site: "linkedin", options: { gapMs: 25000, jitter: 0.2, maxPerHour: 60 } },
    { site: "licdn", options: { gapMs: 1000, jitter: 0.2, maxPerHour: 120 } },
  ]);
});
