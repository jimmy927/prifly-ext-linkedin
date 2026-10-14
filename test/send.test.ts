import { expect, test } from "bun:test";
import { GUARD_WINDOW_MS, normalise, sendHash } from "../guard";
import { DEFAULT_ROUTES, FAKE_CSRF, fakeHelper, type Route, UNKNOWN } from "./fake-helper";
import { rig } from "./util";

const THREAD = "2-FakeBlob0001AAAAAAAAAAAAAAAAAAAAAAAA";
const MAILBOX = "urn:li:fsd_profile:ACoAAFakeProfile0001AAAAAAAAAAAAAAAAAAA";
const SOFIA = "urn:li:fsd_profile:ACoAAFakeProfile0020AAAAAAAAAAAAAAAAAAA";
const isSend = (url: string) => url.includes("action=createMessage");

test("send posts the message with ODI's headers, retry never, and records it as sent", async () => {
  const { client, fake, store } = rig();
  const result = await client.send({ thread: THREAD, text: "Hello Sofia" });
  expect(result).toEqual({
    ok: true,
    value: { messageUrn: "urn:li:messagingMessage:2-FakeSent0001" },
  });
  const sends = fake.fetches.filter((each) => isSend(each.request.url));
  expect(sends).toHaveLength(1);
  const [sent] = sends;
  expect(sent?.request.method).toBe("POST");
  expect(sent?.request.headers).toEqual({
    "Content-Type": "text/plain;charset=UTF-8",
    Accept: "application/json",
    "x-restli-protocol-version": "2.0.0",
    "csrf-token": FAKE_CSRF,
  });
  expect(sent?.options).toEqual({ site: "linkedin", cookies: ["JSESSIONID"], retry: "never" });
  expect(sent?.request.origin).toBe("https://www.linkedin.com");
  expect(sent?.request.referer).toBe("https://www.linkedin.com/");
  const body = JSON.parse(sent?.request.body ?? "{}");
  // A 1:1 reply is ODI's form: the other person's profile urn in hostRecipientUrns.
  expect(body.message.conversationUrn).toBeUndefined();
  expect(body.hostRecipientUrns).toEqual([SOFIA]);
  expect(body.message.body.text).toBe("Hello Sofia");
  expect(body.mailboxUrn).toBe(MAILBOX);
  expect(store.read("sent").entries).toMatchObject([
    {
      hash: sendHash("Hello Sofia", THREAD),
      state: "sent",
      detail: "urn:li:messagingMessage:2-FakeSent0001",
    },
  ]);
});

test("a 1:1 reply produces ODI's exact body (recipes/message.py, MESSAGE)", async () => {
  const { client, fake } = rig();
  await client.send({ thread: THREAD, text: "Hello Sofia" });
  const sent = fake.fetches.find((each) => isSend(each.request.url));
  expect(JSON.parse(sent?.request.body ?? "{}")).toEqual({
    message: {
      body: { attributes: [], text: "Hello Sofia" },
      originToken: "aaaaaaaa-0000-4000-8000-000000000000",
      renderContentUnions: [],
    },
    mailboxUrn: MAILBOX,
    trackingId: "bbbbbbbb-0000-40",
    dedupeByClientGeneratedToken: false,
    hostRecipientUrns: [SOFIA],
  });
});

test("send to a profile addresses hostRecipientUrns", async () => {
  const { client, fake } = rig();
  await client.send({
    profileUrn: "urn:li:fsd_profile:ACoAAFakeSearch0001AAAAAAAAAAAAAAAAAAA",
    text: "Hi",
  });
  const body = JSON.parse(
    fake.fetches.find((each) => isSend(each.request.url))?.request.body ?? "{}",
  );
  expect(body.hostRecipientUrns).toEqual([
    "urn:li:fsd_profile:ACoAAFakeSearch0001AAAAAAAAAAAAAAAAAAA",
  ]);
  expect(body.message.conversationUrn).toBeUndefined();
});

test("pending is written before the fetch", async () => {
  const seen: string[][] = [];
  let store: ReturnType<typeof rig>["store"] | undefined;
  const spy: Route = {
    when: (request) => isSend(request.url),
    reply: () => {
      seen.push(store?.read("sent").entries.map((entry) => entry.state) ?? []);
      return { body: { value: { backendUrn: "urn:li:messagingMessage:2-x" } } };
    },
  };
  const made = rig({}, fakeHelper({ routes: [spy, ...DEFAULT_ROUTES] }));
  store = made.store;
  await made.client.send({ thread: THREAD, text: "Hello" });
  expect(seen).toEqual([["pending"]]);
  expect(made.store.read("sent").entries.map((entry) => entry.state)).toEqual(["sent"]);
});

test("the same text to the same thread is refused for 12 hours, with no fetch", async () => {
  const { client, fake, time } = rig();
  expect(await client.send({ thread: THREAD, text: "Are you free on Thursday?" })).toMatchObject({
    ok: true,
  });
  const before = fake.fetches.length;
  time.advance(61_000);
  // Case and spacing do not make it a different message.
  const again = await client.send({ thread: THREAD, text: "  are you FREE on   thursday? " });
  expect(again).toMatchObject({ ok: false, reason: "duplicate" });
  expect(fake.fetches).toHaveLength(before);
  // Another thread, or another text, is fine.
  time.advance(61_000);
  expect(
    await client.send({
      thread: "2-FakeBlob0002AAAAAAAAAAAAAAAAAAAAAAAA",
      text: "Are you free on Thursday?",
    }),
  ).toMatchObject({ ok: true });
  time.advance(61_000);
  expect(await client.send({ thread: THREAD, text: "Or Friday?" })).toMatchObject({ ok: true });
  // After the window it may go again.
  time.advance(GUARD_WINDOW_MS);
  expect(await client.send({ thread: THREAD, text: "Are you free on Thursday?" })).toMatchObject({
    ok: true,
  });
});

test("sendRefusal tells the tool about a duplicate before it shows a draft", async () => {
  const { client } = rig();
  expect(client.sendRefusal({ thread: THREAD, text: "Hello" })).toBeNull();
  await client.send({ thread: THREAD, text: "Hello" });
  expect(client.sendRefusal({ thread: THREAD, text: "hello" })).toMatchObject({
    reason: "duplicate",
  });
  expect(client.sendRefusal({ text: "hello" })).toMatchObject({ reason: "error" });
});

test("an unknown answer is recorded as unknown and never retried", async () => {
  const { client, fake, store, time } = rig();
  await client.conversations();
  fake.queue(UNKNOWN, 3);
  const result = await client.send({ thread: THREAD, text: "Hello" });
  expect(result).toMatchObject({ ok: false, reason: "unknown" });
  expect(result.ok ? "" : result.message).toContain("Unknown whether it was sent");
  expect(fake.fetches.filter((each) => isSend(each.request.url))).toHaveLength(1);
  expect(store.read("sent").entries).toMatchObject([{ state: "unknown" }]);
  // It counts as maybe sent: the same text is refused, and nothing is fetched.
  time.advance(61_000);
  expect(await client.send({ thread: THREAD, text: "Hello" })).toMatchObject({
    ok: false,
    reason: "duplicate",
  });
  expect(fake.fetches.filter((each) => isSend(each.request.url))).toHaveLength(1);
});

test("a send whose Helper call throws is unknown too", async () => {
  const { client, fake, store } = rig();
  await client.conversations();
  fake.queue({ throws: "socket closed" });
  expect(await client.send({ thread: THREAD, text: "Hello" })).toMatchObject({
    ok: false,
    reason: "unknown",
  });
  expect(store.read("sent").entries).toMatchObject([{ state: "unknown" }]);
});

test("a send LinkedIn refused is failed, and may be tried again", async () => {
  const { client, fake, store, time } = rig();
  await client.conversations();
  fake.queue({ status: 500, body: "" });
  expect(await client.send({ thread: THREAD, text: "Hello" })).toMatchObject({
    ok: false,
    reason: "error",
    status: 500,
  });
  expect(store.read("sent").entries).toMatchObject([{ state: "failed" }]);
  time.advance(61_000);
  expect(await client.send({ thread: THREAD, text: "Hello" })).toMatchObject({ ok: true });
});

test("a dead session sends nothing", async () => {
  const { client, fake, store } = rig();
  store.write("session", { dead: { at: 1, status: 999 } });
  expect(await client.send({ thread: THREAD, text: "Hello" })).toMatchObject({
    ok: false,
    reason: "dead",
  });
  expect(fake.fetches).toHaveLength(0);
  expect(store.read("sent").entries).toEqual([]);
});

test("sends are limited to 30 a day and 60 s apart", async () => {
  const { client, fake, time } = rig();
  expect(await client.send({ thread: THREAD, text: "one" })).toMatchObject({ ok: true });
  time.advance(30_000);
  expect(await client.send({ thread: THREAD, text: "two" })).toMatchObject({
    ok: false,
    reason: "too-soon",
  });
  for (let n = 2; n <= 30; n++) {
    time.advance(61_000);
    expect(await client.send({ thread: THREAD, text: `message ${n}` })).toMatchObject({ ok: true });
  }
  time.advance(61_000);
  expect(await client.send({ thread: THREAD, text: "message 31" })).toMatchObject({
    ok: false,
    reason: "capped",
  });
  expect(fake.fetches.filter((each) => isSend(each.request.url))).toHaveLength(30);
});

test("normalise folds case, spacing and width", () => {
  expect(normalise("  Hello \n\t World ")).toBe("hello world");
  expect(sendHash("Hello", "t")).toBe(sendHash(" HELLO ", "t"));
  expect(sendHash("Hello", "t")).not.toBe(sendHash("Hello", "u"));
});
