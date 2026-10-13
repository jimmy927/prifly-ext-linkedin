/**
 * The GraphQL query ids for people search and profiles. LinkedIn rotates
 * them with its front-end builds; ODI's are from 2026-06-13 and stale. So
 * the extension keeps the shipped ids only as a first guess, captures fresh
 * ones from the reader's own browser (two page loads the reader would make
 * anyway) and, when none can be found, reads the rendered page instead.
 *
 * The messaging query ids do not rotate this way and stay hardcoded in
 * `voyager.ts`, as in ODI.
 */

import type { HelperApi, HelperTab } from "./helper";
import { SITE } from "./pace";
import { isDeadUrl } from "./session";
import type { QueryIdEntry, QueryIdsFile, StateStore } from "./state";

export type { QueryIdEntry, QueryIdsFile };

export type IdKind = "search" | "profile";

/** `graphql`: call Voyager with an id; `page`: read the rendered page; `unavailable`: neither works now. */
export type Availability = "graphql" | "page" | "unavailable";

/**
 * Shipped ids, from ODI: the search one is `voyagerSearchDashClusters` /
 * `search-cluster-collection` in `scripts_claude/voyager_urls/lic_keys_mapping.json`,
 * the profile one is the `voyagerIdentityDashProfiles` id hardcoded in
 * `recipes/contactinfo.py`. Both date from ODI's session 182154 (2026-06-13).
 */
export const SHIPPED: QueryIdsFile = {
  search: {
    id: "15c671c3162c043443995439a3d3b6dd",
    capturedAt: "2026-06-13",
    source: "odi session 182154",
    stale: true,
  },
  profile: {
    id: "c7452e58fa37646d09dae4920fc5b4b9",
    capturedAt: "2026-06-13",
    source: "odi session 182154",
    stale: true,
  },
};

export const SEARCH_CAPTURE_URL =
  "https://www.linkedin.com/search/results/people/?keywords=engineer";
export const PROFILE_CAPTURE_URL = "https://www.linkedin.com/in/me/";

/** Between two capture attempts when the last found nothing. */
export const CAPTURE_RETRY_MS = 6 * 60 * 60 * 1000;

/** Names the page's own GraphQL requests, from the browser's resource timing. */
export const RESOURCES_CODE = String.raw`(async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const names = () => performance.getEntriesByType("resource").map((entry) => entry.name).filter((name) => /voyager\/api\/graphql/.test(name));
  for (let i = 0; i < 12 && names().length === 0; i++) await wait(500);
  return { href: window.location.href, names: names() };
})()`;

/**
 * Reads a profile page's rendered DOM: no GraphQL involved. Class names are
 * hashed per build, so it goes by structure: the h1 is the name, the line
 * before "Contact info" is the place, and a section is the one whose h2
 * starts with its title.
 */
export const PROFILE_PAGE_CODE = String.raw`(async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  for (let i = 0; i < 20 && !document.querySelector("main h1"); i++) await wait(250);
  const main = document.querySelector("main") || document.body;
  const lines = (element) => element.innerText.split("\n").map((line) => line.trim()).filter(Boolean);
  const h1 = main.querySelector("h1");
  const name = h1 ? h1.innerText.trim() : "";
  const top = h1 ? h1.closest("section") || main : main;
  const all = lines(top);
  const after = all.slice(all.indexOf(name) + 1).filter((line) => !/^[·•]?\s*(1st|2nd|3rd\+?)$/.test(line) && !/^[·•]$/.test(line));
  const contact = after.findIndex((line) => /^contact info$/i.test(line));
  const place = contact > 0 ? after[contact - 1] : "";
  const section = (title) => {
    const heading = [...main.querySelectorAll("h2")].find((each) => each.innerText.trim().toLowerCase().startsWith(title));
    return heading ? heading.closest("section") : null;
  };
  const items = (found) => found ? [...new Set([...found.querySelectorAll("li")].map((li) => [...new Set(lines(li))].join(" · ")).filter(Boolean))] : [];
  const about = section("about");
  return {
    href: window.location.href,
    name,
    headline: after[0] || "",
    location: place,
    about: about ? lines(about).slice(1).join("\n") : "",
    experience: items(section("experience")),
    education: items(section("education")),
  };
})()`;

/** Reads a people-search results page: one card per distinct profile link, name, headline, place, url. */
export const SEARCH_PAGE_CODE = String.raw`(async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const links = () => document.querySelectorAll('main a[href*="/in/"]');
  for (let i = 0; i < 20 && links().length === 0; i++) await wait(250);
  const skip = (line) => /^[·•]?\s*(1st|2nd|3rd\+?)$/.test(line) || /^[·•]$/.test(line) || /^(Connect|Message|Follow|Pending)$/.test(line) || /^Status is/i.test(line);
  const seen = new Set();
  const results = [];
  for (const link of links()) {
    const url = link.href.split("?")[0];
    const card = link.closest("li");
    if (seen.has(url) || !card) continue;
    const lines = [...new Set(card.innerText.split("\n").map((line) => line.trim()).filter((line) => line && !skip(line)))];
    if (!lines[0]) continue;
    seen.add(url);
    results.push({ name: lines[0].replace(/^View\s+/, ""), headline: lines[1] || "", location: lines[2] || "", url });
  }
  return { href: window.location.href, results: results.slice(0, 10) };
})()`;

const QUERY_ID = /queryId=(voyagerSearchDashClusters|voyagerIdentityDashProfiles)\.([0-9a-f]{32})/;

/** The ids found in a list of request urls (resource timing names), the first of each kind. */
export function parseQueryIds(names: readonly string[]): { search?: string; profile?: string } {
  const found: { search?: string; profile?: string } = {};
  for (const name of names) {
    const [, family, id] = QUERY_ID.exec(name) ?? [];
    if (id === undefined) continue;
    if (family === "voyagerSearchDashClusters") found.search ??= id;
    else found.profile ??= id;
  }
  return found;
}

/** The stored ids, or the shipped ones before the first capture. */
export function loadIds(store: StateStore): QueryIdsFile {
  const stored = store.read("query-ids");
  return stored === null ? { ...SHIPPED } : { ...SHIPPED, ...stored };
}

/** Marks an id stale after LinkedIn answered that it does not know the query. */
export function markStale(store: StateStore, kind: IdKind): void {
  const ids = loadIds(store);
  store.write("query-ids", { ...ids, [kind]: { ...ids[kind], stale: true }, triedAt: 0 });
}

const usable = (entry: QueryIdEntry): boolean => entry.id !== "";

async function namesOn(
  helper: HelperApi,
  url: string,
): Promise<{ names: string[]; signedOut: boolean }> {
  const tab: HelperTab = await helper.tab(url, { match: "exact", active: false, site: SITE });
  const { value } = await helper.run(tab, RESOURCES_CODE, {
    site: SITE,
    waitFor: { selector: "main" },
  });
  const record =
    typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
  const list = Array.isArray(value) ? value : (record as { names?: unknown } | null)?.names;
  const href = (record as { href?: unknown } | null)?.href;
  return {
    names: Array.isArray(list)
      ? list.filter((each): each is string => typeof each === "string")
      : [],
    signedOut: typeof href === "string" && isDeadUrl(href),
  };
}

export type Captured = {
  found: { search?: string; profile?: string };
  error: string | null;
  /** A capture page landed on a sign-in or security page: the session is signed out. */
  signedOut: boolean;
};

/**
 * Opens the people-search page and the reader's own profile in the reader's
 * browser, collects the GraphQL requests each page made and saves the ids
 * found. A page that cannot be read ends the capture with `error`; what was
 * found before it is still saved.
 */
export async function captureIds(
  helper: HelperApi,
  store: StateStore,
  now: number = Date.now(),
): Promise<Captured> {
  const names: string[] = [];
  let error: string | null = null;
  let signedOut = false;
  try {
    for (const url of [SEARCH_CAPTURE_URL, PROFILE_CAPTURE_URL]) {
      const read = await namesOn(helper, url);
      if (read.signedOut) {
        signedOut = true;
        error = "LinkedIn showed a sign-in page instead of the page asked for.";
        break;
      }
      names.push(...read.names);
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }
  const found = parseQueryIds(names);
  const ids = loadIds(store);
  const capturedAt = new Date(now).toISOString().slice(0, 10);
  const fresh = (id: string): QueryIdEntry => ({
    id,
    capturedAt,
    source: "captured from the reader's browser",
    stale: false,
  });
  store.write("query-ids", {
    search: found.search === undefined ? ids.search : fresh(found.search),
    profile: found.profile === undefined ? ids.profile : fresh(found.profile),
    triedAt: now,
    ...(error === null ? {} : { captureError: error }),
  });
  return { found, error, signedOut };
}

/**
 * How `kind` can be read now. A fresh id means GraphQL. A stale or missing
 * one triggers a capture (at most every `CAPTURE_RETRY_MS`); an id that is
 * only stale is still tried, since LinkedIn keeps old ids for a while. With
 * no id at all the rendered page is the way, if the browser lets the Helper
 * run page scripts and the capture's own page reads did not fail.
 */
export async function availability(
  helper: HelperApi,
  store: StateStore,
  kind: IdKind,
  now: number = Date.now(),
  onSignedOut: () => void = () => undefined,
): Promise<Availability> {
  const entry = loadIds(store)[kind];
  if (usable(entry) && !entry.stale) return "graphql";
  if (now - (loadIds(store).triedAt ?? 0) >= CAPTURE_RETRY_MS) {
    const captured = await captureIds(helper, store, now);
    if (captured.signedOut) onSignedOut();
  }
  const after = loadIds(store);
  if (usable(after[kind])) return "graphql";
  return after.captureError !== undefined || !helper.status().userScripts ? "unavailable" : "page";
}
