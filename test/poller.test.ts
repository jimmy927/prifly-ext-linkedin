import { expect, test } from "bun:test";
import { pollNow, RECOVER_MS, tick } from "../poller";
import { extRig, HOUR, MINUTE } from "./ext-rig";
import { DEAD_999 } from "./fake-helper";

const isThread = (url: string) => url.includes("queryId=messengerMessages");
const isInbox = (url: string) => url.includes("queryId=messengerConversations");
const urls = (r: ReturnType<typeof extRig>) => r.helper.voyager().map((f) => f.request.url);

test("a poll reads one inbox page and the messages of at most 10 changed threads", async () => {
  const r = extRig();
  const result = await pollNow(r.ctx);
  expect(result).toEqual({ ran: true, conversations: 20, threads: 10, waiting: 10 });
  expect(urls(r).filter(isInbox)).toHaveLength(1);
  expect(urls(r).filter(isThread)).toHaveLength(10);
  // The newest ten were read.
  const cached = Object.keys(r.ctx.store.read("threads"));
  expect(cached).toHaveLength(10);
  expect(cached).toContain("2-FakeBlob0001AAAAAAAAAAAAAAAAAAAAAAAA");
  expect(cached).not.toContain("2-FakeBlob0020AAAAAAAAAAAAAAAAAAAAAAAA");
});

test("the next poll reads the ten that waited, and the one after that reads no thread at all", async () => {
  const r = extRig();
  await pollNow(r.ctx);
  expect(await pollNow(r.ctx)).toEqual({ ran: true, conversations: 20, threads: 10, waiting: 0 });
  expect(urls(r).filter(isThread)).toHaveLength(20);
  const third = await pollNow(r.ctx);
  expect(third).toEqual({ ran: true, conversations: 20, threads: 0, waiting: 0 });
  expect(urls(r).filter(isThread)).toHaveLength(20);
  expect(urls(r).filter(isInbox)).toHaveLength(3);
});

test("only a thread whose last activity changed is read again", async () => {
  const r = extRig();
  await pollNow(r.ctx);
  await pollNow(r.ctx);
  r.ctx.store.update("threads", (all) => ({
    ...all,
    "2-FakeBlob0005AAAAAAAAAAAAAAAAAAAAAAAA": {
      ...(all["2-FakeBlob0005AAAAAAAAAAAAAAAAAAAAAAAA"] ?? { messages: [] }),
      at: 1,
    },
  }));
  const before = urls(r).filter(isThread).length;
  expect(await pollNow(r.ctx)).toMatchObject({ threads: 1 });
  expect(urls(r).filter(isThread)).toHaveLength(before + 1);
  expect(urls(r).at(-1)).toContain("FakeBlob0005");
});

test("a poll fills the cache the board reads", async () => {
  const r = extRig();
  await pollNow(r.ctx);
  expect(r.ctx.store.read("cache").conversations).toHaveLength(20);
  expect(r.ctx.store.read("cache").fetchedAt).toBe(r.time.now());
});

test("outside the active hours nothing is fetched, and “Check now” overrides that", async () => {
  const r = extRig();
  r.time.set(new Date(2026, 9, 12, 3, 0, 0).getTime());
  expect(await pollNow(r.ctx)).toEqual({ ran: false, reason: "outside the active hours" });
  await tick(r.ctx);
  expect(r.helper.fetches).toHaveLength(0);
  expect(await pollNow(r.ctx, { force: true })).toMatchObject({ ran: true });
});

test("the active hours are the settings", async () => {
  const r = extRig({ settings: { activeFrom: 13, activeTo: 17 } });
  // Noon is before 13.
  expect(await pollNow(r.ctx)).toMatchObject({ ran: false });
  r.time.advance(HOUR + 1);
  expect(await pollNow(r.ctx)).toMatchObject({ ran: true });
});

test("with the Helper away nothing is fetched", async () => {
  for (const state of ["offline", "needs-pairing", "not-installed"] as const) {
    const r = extRig({ status: { state } });
    expect(await pollNow(r.ctx)).toMatchObject({ ran: false });
    await tick(r.ctx);
    expect(r.helper.fetches).toHaveLength(0);
  }
});

test("with a dead session a poll and a tick fetch nothing before the 30-minute check", async () => {
  const r = extRig();
  r.helper.queue(DEAD_999);
  await pollNow(r.ctx);
  expect(r.ctx.client?.blocked()).toMatchObject({ reason: "dead" });
  const calls = r.helper.fetches.length;
  expect(await pollNow(r.ctx)).toMatchObject({ ran: false });
  r.time.advance(10 * MINUTE);
  await tick(r.ctx);
  expect(r.helper.fetches).toHaveLength(calls);
});

test("a dead session is checked with /me every 30 minutes, and a good answer brings it back", async () => {
  const r = extRig();
  r.helper.queue(DEAD_999);
  await pollNow(r.ctx);
  r.time.advance(RECOVER_MS);
  await tick(r.ctx);
  expect(r.ctx.client?.blocked()).toBeNull();
  expect(urls(r).filter((url) => url.includes("/voyager/api/me"))).toHaveLength(2);

  // Dead again: the next check waits for the 30 minutes.
  r.helper.queue(DEAD_999);
  await r.ctx.client?.me();
  expect(r.ctx.client?.blocked()).toMatchObject({ reason: "dead" });
  const calls = r.helper.fetches.length;
  r.time.advance(RECOVER_MS - 1);
  await tick(r.ctx);
  expect(r.helper.fetches).toHaveLength(calls);
  r.time.advance(2);
  await tick(r.ctx);
  expect(r.ctx.client?.blocked()).toBeNull();
});

test("the timer polls when pollMinutes have passed, not before", async () => {
  const r = extRig({ settings: { pollMinutes: 7 } });
  await tick(r.ctx);
  const inboxReads = () => urls(r).filter(isInbox).length;
  expect(inboxReads()).toBe(1);
  r.time.advance(6 * MINUTE);
  await tick(r.ctx);
  expect(inboxReads()).toBe(1);
  r.time.advance(MINUTE);
  await tick(r.ctx);
  expect(inboxReads()).toBe(2);
});

test("pollMinutes cannot go below 5", async () => {
  const r = extRig({ settings: { pollMinutes: 1 } });
  await tick(r.ctx);
  r.time.advance(4 * MINUTE);
  await tick(r.ctx);
  expect(urls(r).filter(isInbox)).toHaveLength(1);
});

test("a poll already running is joined, not repeated", async () => {
  const r = extRig();
  const [a, b] = await Promise.all([pollNow(r.ctx), pollNow(r.ctx)]);
  expect(a).toEqual(b);
  expect(urls(r).filter(isInbox)).toHaveLength(1);
});
