import { expect, test } from "bun:test";
import {
  BUNDLE_PAGE,
  bundleUrls,
  idOf,
  idsInBundle,
  loadIds,
  REFRESH_GAP_MS,
  SHIPPED,
} from "../query-ids";
import { DEFAULT_ROUTES, fakeHelper, includes, type Route } from "./fake-helper";
import { rig } from "./util";

const NEW_SEARCH = "1".repeat(32);
const NEW_PROFILE = "2".repeat(32);
const NEW_FEED = "3".repeat(32);
const NEW_POST = "4".repeat(32);

// The way LinkedIn's bundle declares a query (copied in form from its 2025-10-03 bundle).
const declare = (module: string, hash: string, name: string, kind = "query") =>
  `define("graphql-queries/x/${name}.graphql",["exports","@linkedin/ember-restli-graphql/-private/query"],(function(e,t){"use strict"\ne.__esModule=!0\nconst n=t.register\ne.default=n(!0,{kind:"${kind}",id:"${module}.${hash}",typeName:"com.linkedin.0123456789abcdef0123456789abcdef",name:"${name}"})}))\n`;

const BUNDLE_ONE =
  declare("voyagerSearchDashClusters", "9".repeat(32), "search-cluster-collection-additional") +
  declare("voyagerSearchDashClusters", NEW_SEARCH, "search-cluster-collection") +
  declare("voyagerIdentityDashProfiles", NEW_PROFILE, "profile-contact-info-finder");
const BUNDLE_TWO =
  declare("voyagerFeedDashMainFeed", NEW_FEED, "relevance-feed") +
  declare("voyagerContentcreationDashShares", NEW_POST, "post-create", "mutation");

const FEED_HTML = `<!DOCTYPE html><html><head>
<script src="https://static.licdn.com/aero-v1/sc/h/assets/small.js"></script>
<script defer src="https://static.licdn.com/aero-v1/sc/h/bundleone"></script>
<script src="https://static.licdn.com/aero-v1/sc/h/bundletwo"></script>
<script src="https://static.licdn.com/aero-v1/sc/h/bundlethree"></script>
<script src="https://www.example.com/other.js"></script>
</head><body></body></html>`;

/** Routes for the refresh: the feed page, the bundles, and the default answers. */
function bundleRoutes(extra: Route[] = []): Route[] {
  return [
    ...extra,
    { when: (request) => request.url === BUNDLE_PAGE, reply: { body: FEED_HTML } },
    { when: includes("/bundleone"), reply: { body: BUNDLE_ONE } },
    { when: includes("/bundletwo"), reply: { body: BUNDLE_TWO } },
    { when: includes("/bundlethree"), reply: { body: "nothing here" } },
    ...DEFAULT_ROUTES,
  ];
}

test("the shipped ids are ODI's lic keys", () => {
  expect(SHIPPED.search.id).toBe("15c671c3162c043443995439a3d3b6dd");
  expect(SHIPPED.profile.id).toBe("c7452e58fa37646d09dae4920fc5b4b9");
  expect(SHIPPED.feed.id).toBe("55182db30ea9496ed9853e2ec11209cc");
  expect(SHIPPED.postCreate.id).toBe("12edc89bf35c59e5b05ae2eb5f51fd28");
});

test("idsInBundle matches the module and the query name, as ODI's lic keys do", () => {
  expect(idsInBundle(BUNDLE_ONE + BUNDLE_TWO)).toEqual({
    search: NEW_SEARCH,
    profile: NEW_PROFILE,
    feed: NEW_FEED,
    postCreate: NEW_POST,
  });
  expect(idsInBundle("no declarations")).toEqual({});
});

test("bundleUrls: the static.licdn.com scripts, without /assets/ and other hosts", () => {
  expect(bundleUrls(FEED_HTML)).toEqual([
    "https://static.licdn.com/aero-v1/sc/h/bundleone",
    "https://static.licdn.com/aero-v1/sc/h/bundletwo",
    "https://static.licdn.com/aero-v1/sc/h/bundlethree",
  ]);
});

test("a refresh reads the page with the session, the bundles on their own lane without cookies, and stops when all are found", async () => {
  const { client, fake, store, time } = rig({}, fakeHelper({ routes: bundleRoutes() }));
  await client.refreshIds();
  expect(loadIds(store)).toMatchObject({
    search: { id: NEW_SEARCH },
    profile: { id: NEW_PROFILE },
    feed: { id: NEW_FEED },
    postCreate: { id: NEW_POST },
  });
  expect(store.read("query-ids").refreshedAt).toBe(time.now());
  const page = fake.fetches.find((each) => each.request.url === BUNDLE_PAGE);
  expect(page?.options).toMatchObject({ site: "linkedin" });
  expect(page?.request.headers?.["csrf-token"]).toBe("ajax:7000000000000001");
  const bundles = fake.fetches.filter((each) => each.request.url.includes("static.licdn.com"));
  expect(bundles.map((each) => each.request.url)).toEqual([
    "https://static.licdn.com/aero-v1/sc/h/bundleone",
    "https://static.licdn.com/aero-v1/sc/h/bundletwo",
  ]);
  for (const each of bundles) {
    expect(each.options).toMatchObject({ site: "licdn" });
    expect(each.request.credentials).toBe("omit");
    expect(each.request.headers).toBeUndefined();
  }
  expect(fake.forbidden).toEqual([]);
});

/** A search route that knows only the new id: the old one answers 400, as LinkedIn does. */
const searchKnowsOnlyNew: Route = {
  when: includes("voyagerSearchDashClusters"),
  reply: (request) =>
    request.url.includes(NEW_SEARCH) ? { body: { included: [] } } : { status: 400, body: "" },
};

test("a 400 on a rotated query id refreshes the ids once from the bundles and repeats the read", async () => {
  const { client, fake, store } = rig(
    {},
    fakeHelper({ routes: bundleRoutes([searchKnowsOnlyNew]) }),
  );
  expect(idOf(store, "search")).toBe(SHIPPED.search.id);
  expect(await client.searchPeople("engineer")).toEqual({ ok: true, value: [] });
  const searches = fake.fetches.filter((each) =>
    each.request.url.includes("voyagerSearchDashClusters"),
  );
  expect(searches.map((each) => each.request.url.includes(NEW_SEARCH))).toEqual([false, true]);
  expect(idOf(store, "search")).toBe(NEW_SEARCH);
  expect(fake.fetches.filter((each) => each.request.url === BUNDLE_PAGE)).toHaveLength(1);
});

test("a second 400 within the refresh gap does not read the bundles again", async () => {
  const always400: Route = { when: includes("voyagerSearchDashClusters"), reply: { status: 400 } };
  const { client, fake, time } = rig({}, fakeHelper({ routes: bundleRoutes([always400]) }));
  expect(await client.searchPeople("one")).toMatchObject({ ok: false, status: 400 });
  time.advance(61_000);
  expect(await client.searchPeople("two")).toMatchObject({ ok: false, status: 400 });
  expect(fake.fetches.filter((each) => each.request.url === BUNDLE_PAGE)).toHaveLength(1);
  time.advance(REFRESH_GAP_MS);
  await client.searchPeople("three");
  expect(fake.fetches.filter((each) => each.request.url === BUNDLE_PAGE)).toHaveLength(2);
});

test("a refresh that finds nothing keeps the ids it had and says why", async () => {
  const empty: Route = {
    when: (request) => request.url === BUNDLE_PAGE,
    reply: { body: "<html></html>" },
  };
  const { client, store } = rig({}, fakeHelper({ routes: [empty, ...DEFAULT_ROUTES] }));
  await client.refreshIds();
  expect(idOf(store, "search")).toBe(SHIPPED.search.id);
  expect(store.read("query-ids").refreshError).toBe("the page listed no script bundles");
});
