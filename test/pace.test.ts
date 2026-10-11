import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allow, dayOf, inActiveHours, remaining, setupPacing } from "../pace";
import { StateStore, storeIn } from "../state";
import { fakeHelper } from "./fake-helper";
import { freshIds, NOON, rig, tempStore } from "./util";

test("setupPacing sets the linkedin lane: 25 s apart, 20% jitter, 60 an hour", () => {
  const fake = fakeHelper();
  setupPacing(fake.api);
  expect(fake.paced).toEqual([
    { site: "linkedin", options: { gapMs: 25000, jitter: 0.2, maxPerHour: 60 } },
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
  expect(store.read("ledger").counts).toEqual({ profile: 1, search: 0, send: 0 });
});

test("the client stops the 11th profile view of a day, with no eleventh fetch", async () => {
  const made = rig();
  freshIds(made.store);
  for (let n = 1; n <= 10; n++) {
    expect(await made.client.profile(`someone-${n}`)).toMatchObject({
      ok: true,
      value: { name: "Elin Sjöberg", source: "graphql" },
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
  expect(profileFetches()[0]?.options?.referer).toBe("https://www.linkedin.com/in/someone-1/");
});

test("the client stops the 21st search of a day, and a second one within 60 s", async () => {
  const made = rig();
  freshIds(made.store);
  expect(await made.client.searchPeople("engineer")).toMatchObject({
    ok: true,
    value: [{ name: "Elin Sjöberg" }, { name: "Mikael Dahl" }, { name: "Hanna Wiik" }],
  });
  expect(made.fake.voyager()[0]?.options?.referer).toBe(
    "https://www.linkedin.com/search/results/people/",
  );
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

test("inActiveHours: 08 to 22 by default, wrapping past midnight when from > to", () => {
  const at = (hour: number) => new Date(2026, 9, 12, hour, 30);
  expect([7, 8, 15, 21, 22, 23].map((hour) => inActiveHours(at(hour)))).toEqual([
    false,
    true,
    true,
    true,
    false,
    false,
  ]);
  expect([6, 12, 23, 3].map((hour) => inActiveHours(at(hour), 6, 4))).toEqual([
    true,
    true,
    true,
    true,
  ]);
  expect([4, 5].map((hour) => inActiveHours(at(hour), 6, 4))).toEqual([false, false]);
  expect(inActiveHours(at(9), 10, 12)).toBe(false);
});

test("state: files are written whole through a rename, and unreadable ones read as defaults", () => {
  const dir = mkdtempSync(join(tmpdir(), "linkedin-atomic-"));
  const store = new StateStore(dir);
  expect(store.read("session")).toEqual({});
  store.write("session", { dead: { at: 1, status: 999 } });
  expect(readdirSync(dir)).toEqual(["session.json"]);
  expect(store.read("session")).toEqual({ dead: { at: 1, status: 999 } });
  writeFileSync(join(dir, "ledger.json"), "{ not json");
  expect(store.read("ledger").counts).toEqual({ profile: 0, search: 0, send: 0 });
  writeFileSync(join(dir, "sessions.json"), "[1,2]");
  expect(store.read("sessions")).toEqual({});
  // An older file gains the fields added since.
  writeFileSync(join(dir, "cache.json"), '{"fetchedAt": 5}');
  expect(store.read("cache")).toEqual({ fetchedAt: 5, conversations: [] });
});

test("storeIn keeps its files under <folder>/state/", () => {
  const folder = mkdtempSync(join(tmpdir(), "linkedin-folder-"));
  storeIn(folder).write("sessions", { "2-t": "session-1" });
  expect(existsSync(join(folder, "state", "sessions.json"))).toBe(true);
  expect(storeIn(folder).read("sessions")).toEqual({ "2-t": "session-1" });
});
