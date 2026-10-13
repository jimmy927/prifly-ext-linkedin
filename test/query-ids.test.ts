import { expect, test } from "bun:test";
import {
  availability,
  CAPTURE_RETRY_MS,
  captureIds,
  loadIds,
  PROFILE_CAPTURE_URL,
  PROFILE_PAGE_CODE,
  parseQueryIds,
  RESOURCES_CODE,
  SEARCH_CAPTURE_URL,
  SEARCH_PAGE_CODE,
  SHIPPED,
} from "../query-ids";
import { isDeadUrl } from "../session";
import { fakeHelper } from "./fake-helper";
import { NOON, rig, tempStore } from "./util";

const SEARCH_ID = "0123456789abcdef0123456789abcdef";
const PROFILE_ID = "fedcba9876543210fedcba9876543210";

// What performance.getEntriesByType("resource") names on the two pages.
const SEARCH_PAGE_NAMES = [
  "https://www.linkedin.com/voyager/api/graphql?variables=(a:b)&queryId=voyagerFeedDashBadge.00000000000000000000000000000000",
  `https://www.linkedin.com/voyager/api/graphql?includeWebMetadata=true&variables=(start:0,count:10)&queryId=voyagerSearchDashClusters.${SEARCH_ID}`,
];
const PROFILE_PAGE_NAMES = [
  `https://www.linkedin.com/voyager/api/graphql?includeWebMetadata=true&variables=(memberIdentity:me)&queryId=voyagerIdentityDashProfiles.${PROFILE_ID}`,
];

test("the shipped ids are ODI's, marked stale", () => {
  expect(SHIPPED.search).toEqual({
    id: "15c671c3162c043443995439a3d3b6dd",
    capturedAt: "2026-06-13",
    source: "odi session 182154",
    stale: true,
  });
  expect(SHIPPED.profile).toEqual({
    id: "c7452e58fa37646d09dae4920fc5b4b9",
    capturedAt: "2026-06-13",
    source: "odi session 182154",
    stale: true,
  });
  expect(loadIds(tempStore())).toEqual(SHIPPED);
});

test("parseQueryIds reads a recorded performance list", () => {
  expect(
    parseQueryIds([
      ...SEARCH_PAGE_NAMES,
      ...PROFILE_PAGE_NAMES,
      "https://www.linkedin.com/li/track",
    ]),
  ).toEqual({
    search: SEARCH_ID,
    profile: PROFILE_ID,
  });
  expect(parseQueryIds([])).toEqual({});
  expect(parseQueryIds(["https://x/graphql?queryId=voyagerSearchDashClusters.tooshort"])).toEqual(
    {},
  );
});

function capturingHelper() {
  const fake = fakeHelper();
  fake.onRun((target, code) => {
    expect(code).toBe(RESOURCES_CODE);
    // fakeHelper numbers tabs from 1 in the order they were opened.
    return typeof target === "object" && target.tabId === 1
      ? SEARCH_PAGE_NAMES
      : PROFILE_PAGE_NAMES;
  });
  return fake;
}

test("captureIds opens both pages, reads their GraphQL requests and saves the ids", async () => {
  const fake = capturingHelper();
  const store = tempStore();
  const captured = await captureIds(fake.api, store, NOON);
  expect(captured).toEqual({
    found: { search: SEARCH_ID, profile: PROFILE_ID },
    error: null,
    signedOut: false,
  });
  expect(fake.tabs.map((each) => each.url)).toEqual([SEARCH_CAPTURE_URL, PROFILE_CAPTURE_URL]);
  expect(SEARCH_CAPTURE_URL).toBe(
    "https://www.linkedin.com/search/results/people/?keywords=engineer",
  );
  expect(fake.runs.map((each) => each.options)).toEqual([
    { site: "linkedin", waitFor: { selector: "main" } },
    { site: "linkedin", waitFor: { selector: "main" } },
  ]);
  expect(fake.tabs.map((each) => (each.options as { site?: string }).site)).toEqual([
    "linkedin",
    "linkedin",
  ]);
  const saved = store.read("query-ids");
  expect(saved?.search).toEqual({
    id: SEARCH_ID,
    capturedAt: "2026-10-12",
    source: "captured from the reader's browser",
    stale: false,
  });
  expect(saved?.profile.id).toBe(PROFILE_ID);
  expect(saved?.triedAt).toBe(NOON);
});

test("captureIds keeps what it found when the second page fails", async () => {
  const fake = fakeHelper();
  fake.onRun((target) => {
    if (typeof target === "object" && target.tabId === 2) throw new Error("tab closed");
    return SEARCH_PAGE_NAMES;
  });
  const store = tempStore();
  const captured = await captureIds(fake.api, store, NOON);
  expect(captured).toEqual({ found: { search: SEARCH_ID }, error: "tab closed", signedOut: false });
  expect(store.read("query-ids")?.search.id).toBe(SEARCH_ID);
  expect(store.read("query-ids")?.profile).toEqual(SHIPPED.profile);
});

test("availability: a fresh id means graphql, with no page loaded", async () => {
  const fake = capturingHelper();
  const store = tempStore();
  await captureIds(fake.api, store, NOON);
  fake.tabs.length = 0;
  expect(await availability(fake.api, store, "search", NOON + 1000)).toBe("graphql");
  expect(fake.tabs).toHaveLength(0);
});

test("availability: stale shipped ids are refreshed by a capture", async () => {
  const fake = capturingHelper();
  const store = tempStore();
  expect(await availability(fake.api, store, "profile", NOON)).toBe("graphql");
  expect(fake.tabs).toHaveLength(2);
  expect(store.read("query-ids")?.profile).toMatchObject({ id: PROFILE_ID, stale: false });
});

test("availability: a failed capture is not repeated for six hours; stale ids are still tried", async () => {
  const fake = fakeHelper();
  const store = tempStore();
  expect(await availability(fake.api, store, "search", NOON)).toBe("graphql");
  expect(fake.tabs).toHaveLength(1);
  await availability(fake.api, store, "search", NOON + 1000);
  expect(fake.tabs).toHaveLength(1);
  await availability(fake.api, store, "search", NOON + CAPTURE_RETRY_MS);
  expect(fake.tabs).toHaveLength(2);
});

test("availability falls to unavailable when there are no ids and the page code fails", async () => {
  const fake = fakeHelper(); // run() throws, as with user scripts off
  const store = tempStore();
  store.write("query-ids", {
    search: { id: "", capturedAt: "", source: "", stale: true },
    profile: { id: "", capturedAt: "", source: "", stale: true },
  });
  expect(await availability(fake.api, store, "search", NOON)).toBe("unavailable");
  expect(await availability(fake.api, store, "profile", NOON + 1000)).toBe("unavailable");
});

test("availability: no ids but a browser that runs page scripts means the page", async () => {
  const fake = fakeHelper();
  fake.onRun(() => []); // pages load, but show no GraphQL calls
  const store = tempStore();
  store.write("query-ids", {
    search: { id: "", capturedAt: "", source: "", stale: true },
    profile: { id: "", capturedAt: "", source: "", stale: true },
  });
  expect(await availability(fake.api, store, "search", NOON)).toBe("page");
  fake.setStatus({ userScripts: false });
  expect(await availability(fake.api, store, "search", NOON + 1000)).toBe("unavailable");
});

test("the page code strings are self-contained async expressions", () => {
  for (const code of [PROFILE_PAGE_CODE, SEARCH_PAGE_CODE, RESOURCES_CODE]) {
    expect(code.startsWith("(async () => {")).toBe(true);
    expect(code.endsWith("})()")).toBe(true);
    expect(() => new Function(`return ${code}`)).not.toThrow();
  }
});

const EMPTY = { id: "", capturedAt: "", source: "", stale: true };

test("searchPeople with no id and no page code is unavailable until captured, with no search fetch", async () => {
  const made = rig();
  made.store.write("query-ids", { search: EMPTY, profile: EMPTY });
  const result = await made.client.searchPeople("engineer");
  expect(result).toMatchObject({ ok: false, reason: "unavailable" });
  expect(result.ok ? "" : result.message).toContain("until LinkedIn's query ids are captured");
  expect(made.fake.voyager()).toHaveLength(0);
});

test("searchPeople falls back to reading the results page", async () => {
  const made = rig();
  made.store.write("query-ids", { search: EMPTY, profile: EMPTY, triedAt: NOON });
  made.fake.onRun(() => ({
    href: "https://www.linkedin.com/search/results/people/?keywords=engineer&page=2",
    results: [
      {
        name: "Elin Sjöberg",
        headline: "Staff engineer",
        location: "Gothenburg",
        url: "https://www.linkedin.com/in/elin-sjoberg-demo/",
      },
    ],
  }));
  const result = await made.client.searchPeople("engineer", 1);
  expect(result).toMatchObject({
    ok: true,
    value: [{ name: "Elin Sjöberg", vanity: "elin-sjoberg-demo" }],
  });
  expect(made.fake.runs[0]).toMatchObject({
    target: "https://www.linkedin.com/search/results/people/?keywords=engineer&page=2",
    code: SEARCH_PAGE_CODE,
    options: { waitFor: { selector: "main" } },
  });
});

test("profile falls back to the page, and a sign-in page there marks the session dead", async () => {
  const made = rig();
  made.store.write("query-ids", { search: EMPTY, profile: EMPTY, triedAt: NOON });
  made.fake.onRun(() => ({
    href: "https://www.linkedin.com/in/elin-sjoberg-demo/",
    name: "Elin Sjöberg",
    headline: "Staff engineer",
    location: "Gothenburg",
    about: "",
    experience: [],
    education: [],
  }));
  expect(await made.client.profile("https://www.linkedin.com/in/elin-sjoberg-demo/")).toMatchObject(
    {
      ok: true,
      value: { name: "Elin Sjöberg", source: "page", vanity: "elin-sjoberg-demo" },
    },
  );
  made.fake.onRun(() => ({ href: "https://www.linkedin.com/authwall?trk=x", name: "" }));
  expect(await made.client.profile("someone")).toMatchObject({ ok: false, reason: "dead" });
  expect(made.client.blocked()).toMatchObject({ reason: "dead" });
});

test("a GraphQL 404 marks the id stale and falls back to the page", async () => {
  const made = rig();
  const entry = { id: "c".repeat(32), capturedAt: "2026-10-11", source: "test", stale: false };
  made.store.write("query-ids", { search: entry, profile: entry });
  made.fake.queue({ status: 404, body: "" });
  made.fake.onRun(() => ({ href: "https://www.linkedin.com/search/results/people/", results: [] }));
  const result = await made.client.searchPeople("engineer");
  expect(result).toEqual({ ok: true, value: [] });
  expect(made.store.read("query-ids")?.search.stale).toBe(true);
  expect(isDeadUrl("https://www.linkedin.com/search/results/people/")).toBe(false);
});
