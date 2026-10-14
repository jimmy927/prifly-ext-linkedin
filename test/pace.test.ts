import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allow, dayOf, remaining, setupPacing } from "../pace";
import { NO_COUNTS, StateStore, storeIn } from "../state";
import { fakeHelper } from "./fake-helper";
import { freshIds, NOON, rig, tempStore } from "./util";

test("setupPacing: the linkedin lane 25 s apart, 20% jitter, 60 an hour; the script lane a second apart", () => {
  const fake = fakeHelper();
  setupPacing(fake.api);
  expect(fake.paced).toEqual([
    { site: "linkedin", options: { gapMs: 25000, jitter: 0.2, maxPerHour: 60 } },
    { site: "licdn", options: { gapMs: 1000, jitter: 0.2, maxPerHour: 120 } },
  ]);
});

test("allow: profile views stop at 10 a day, and the counter is on disk before the call", () => {
  const store = tempStore();
  for (let n = 1; n <= 10; n++) {
    expect(allow("profile", {}, store, NOON + n)).toEqual({ ok: true });
    expect(store.read("ledger").counts.profile).toBe(n);
  }
  expect(allow("profile", {}, store, NOON + 11)).toMatchObject({ ok: false, reason: "cap" });
  expect(store.read("ledger").counts.profile).toBe(10);
  expect(remaining("profile", {}, store, NOON)).toBe(0);
});

test("allow: searches stop at 20 a day and need 60 s between them", () => {
  const store = tempStore();
  expect(allow("search", {}, store, NOON)).toEqual({ ok: true });
  expect(allow("search", {}, store, NOON + 59_000)).toMatchObject({
    ok: false,
    reason: "gap",
    retryAfterMs: 1000,
  });
  for (let n = 1; n < 20; n++)
    expect(allow("search", {}, store, NOON + n * 60_000)).toEqual({ ok: true });
  expect(allow("search", {}, store, NOON + 20 * 60_000)).toMatchObject({
    ok: false,
    reason: "cap",
  });
});

test("allow: the day caps of the writes — 30 messages, 15 invitations, 5 posts, 20 linkedin_api writes", () => {
  const caps = { send: 30, invite: 15, post: 5, write: 20 } as const;
  for (const [kind, cap] of Object.entries(caps) as [keyof typeof caps, number][]) {
    const store = tempStore();
    for (let n = 0; n < cap; n++) {
      expect(allow(kind, {}, store, NOON + n * 60_000)).toEqual({ ok: true });
    }
    expect(allow(kind, {}, store, NOON + cap * 60_000)).toMatchObject({ ok: false, reason: "cap" });
  }
});

test("allow: the settings change the caps; a new day resets the counters", () => {
  const store = tempStore();
  const settings = { profileViewsPerDay: 2, searchesPerDay: 1 };
  expect(allow("profile", settings, store, NOON)).toEqual({ ok: true });
  expect(allow("profile", settings, store, NOON)).toEqual({ ok: true });
  expect(allow("profile", settings, store, NOON)).toMatchObject({ ok: false, reason: "cap" });
  expect(allow("search", settings, store, NOON)).toEqual({ ok: true });
  expect(allow("search", settings, store, NOON + 120_000)).toMatchObject({
    ok: false,
    reason: "cap",
  });
  const tomorrow = NOON + 24 * 3_600_000;
  expect(dayOf(tomorrow)).not.toBe(dayOf(NOON));
  expect(allow("profile", settings, store, tomorrow)).toEqual({ ok: true });
  expect(store.read("ledger").counts).toEqual({ ...NO_COUNTS, profile: 1 });
});

test("a ledger written before the write kinds existed still counts", () => {
  const store = tempStore();
  store.write("ledger", {
    day: dayOf(NOON),
    counts: { profile: 3, search: 1, send: 2 } as never,
    lastAt: {},
  });
  expect(allow("post", {}, store, NOON)).toEqual({ ok: true });
  expect(store.read("ledger").counts).toEqual({
    ...NO_COUNTS,
    profile: 3,
    search: 1,
    send: 2,
    post: 1,
  });
});

test("the client stops the 11th profile view of a day, with no eleventh fetch", async () => {
  const made = rig();
  freshIds(made.store);
  for (let n = 1; n <= 10; n++) {
    expect(await made.client.profile(`someone-${n}`)).toMatchObject({
      ok: true,
      value: { name: "Elin Sjöberg" },
    });
  }
  const profileFetches = () =>
    made.fake.voyager().filter((each) => each.request.url.includes("voyagerIdentityDashProfiles"));
  expect(profileFetches()).toHaveLength(10);
  expect(await made.client.profile("someone-11")).toMatchObject({ ok: false, reason: "capped" });
  expect(profileFetches()).toHaveLength(10);
  expect(profileFetches()[0]?.request.url).toBe(
    `https://www.linkedin.com/voyager/api/graphql?includeWebMetadata=true&variables=(memberIdentity:someone-1)&queryId=voyagerIdentityDashProfiles.${"b".repeat(32)}`,
  );
});

test("the client stops the 21st search of a day, and a second one within 60 s", async () => {
  const made = rig();
  freshIds(made.store);
  expect(await made.client.searchPeople("engineer")).toMatchObject({
    ok: true,
    value: [{ name: "Elin Sjöberg" }, { name: "Mikael Dahl" }, { name: "Hanna Wiik" }],
  });
  made.time.advance(10_000);
  expect(await made.client.searchPeople("engineer")).toMatchObject({
    ok: false,
    reason: "too-soon",
  });
  for (let n = 2; n <= 20; n++) {
    made.time.advance(61_000);
    expect(await made.client.searchPeople(`engineer ${n}`, n)).toMatchObject({ ok: true });
  }
  made.time.advance(61_000);
  expect(await made.client.searchPeople("engineer 21")).toMatchObject({
    ok: false,
    reason: "capped",
  });
  const searches = made.fake
    .voyager()
    .filter((each) => each.request.url.includes("voyagerSearchDashClusters"));
  expect(searches).toHaveLength(20);
  expect(searches[1]?.request.url).toContain("start:20,count:10");
});

test("state: files are written whole through a rename, and unreadable ones read as defaults", () => {
  const dir = mkdtempSync(join(tmpdir(), "linkedin-atomic-"));
  const store = new StateStore(dir);
  expect(store.read("session")).toEqual({});
  store.write("session", { dead: { at: 1, status: 999 } });
  expect(readdirSync(dir)).toEqual(["session.json"]);
  expect(store.read("session")).toEqual({ dead: { at: 1, status: 999 } });
  writeFileSync(join(dir, "ledger.json"), "{ not json");
  expect(store.read("ledger").counts).toEqual(NO_COUNTS);
  writeFileSync(join(dir, "profiles.json"), "[1,2]");
  expect(store.read("profiles")).toEqual({});
  // An older file gains the fields added since.
  writeFileSync(join(dir, "cache.json"), '{"fetchedAt": 5}');
  expect(store.read("cache")).toEqual({ fetchedAt: 5, conversations: [] });
});

test("storeIn keeps its files under <folder>/state/", () => {
  const folder = mkdtempSync(join(tmpdir(), "linkedin-folder-"));
  storeIn(folder).write("status", { connections: 5 });
  expect(existsSync(join(folder, "state", "status.json"))).toBe(true);
  expect(storeIn(folder).read("status")).toEqual({ connections: 5 });
});
