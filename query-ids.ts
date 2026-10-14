/**
 * The GraphQL query ids LinkedIn rotates with its front-end builds. Each is
 * declared in LinkedIn's own script bundles as
 * `id:"<module>.<32 hex>",typeName:"…",name:"<query name>"`, the line ODI's
 * lic-key extractor (`executors/lic_keys_extractor.py`) matches. So the ids
 * are found the way ODI finds them, without opening a tab: one signed-in
 * page is fetched for its `<script src>` list, then the bundles, until every
 * wanted name is found. The ids are kept in `state/query-ids.json`; a call
 * LinkedIn answers 400 refreshes them once (see the client).
 *
 * The messaging query ids do not rotate this way and stay hardcoded in
 * `voyager.ts`, as in ODI.
 */

import type { IdKind, QueryIdEntry, QueryIdsFile, StateStore } from "./state";

export type { IdKind, QueryIdEntry, QueryIdsFile };

/** Each kind's module and query name, as the bundles declare them (ODI's lic keys). */
export const WANTED: Record<IdKind, { module: string; name: string }> = {
  search: { module: "voyagerSearchDashClusters", name: "search-cluster-collection" },
  profile: { module: "voyagerIdentityDashProfiles", name: "profile-contact-info-finder" },
  feed: { module: "voyagerFeedDashMainFeed", name: "relevance-feed" },
  postCreate: { module: "voyagerContentcreationDashShares", name: "post-create" },
};

export const ID_KINDS = Object.keys(WANTED) as IdKind[];

/**
 * The ids as last seen: ODI's lic keys of 2025-10-13
 * (`scripts_claude/voyager_urls/lic_keys_mapping.json`), the same as in its
 * captured bundle of 2025-10-03. Tried first until the bundles are read.
 */
export const SHIPPED: Record<IdKind, QueryIdEntry> = {
  search: { id: "15c671c3162c043443995439a3d3b6dd", foundAt: "2025-10-13", source: "odi" },
  profile: { id: "c7452e58fa37646d09dae4920fc5b4b9", foundAt: "2025-10-13", source: "odi" },
  feed: { id: "55182db30ea9496ed9853e2ec11209cc", foundAt: "2025-10-13", source: "odi" },
  postCreate: { id: "12edc89bf35c59e5b05ae2eb5f51fd28", foundAt: "2025-10-13", source: "odi" },
};

/** The page whose scripts are read: the home feed, which loads the main web client. */
export const BUNDLE_PAGE = "https://www.linkedin.com/feed/";

/** The most bundles one refresh reads, so a changed page cannot make it read hundreds. */
export const MAX_BUNDLES = 40;

/** Least time between two refreshes, so a run of 400s does not read the bundles each time. */
export const REFRESH_GAP_MS = 10 * 60_000;

const DECLARED = /id:"(voyager[A-Za-z]+)\.([a-f0-9]{32})"[^}]*?name:"([\w-]+)"/g;

/** The ids a bundle declares for the wanted queries. */
export function idsInBundle(text: string): Partial<Record<IdKind, string>> {
  const found: Partial<Record<IdKind, string>> = {};
  for (const [, module, hash, name] of text.matchAll(DECLARED)) {
    const kind = ID_KINDS.find(
      (each) => WANTED[each].module === module && WANTED[each].name === name,
    );
    if (kind !== undefined && hash !== undefined) found[kind] ??= hash;
  }
  return found;
}

/**
 * The script bundles a page loads from static.licdn.com, as ODI picks them:
 * `<script src>` on `.licdn.com/`, leaving out `/assets/` (images, fonts and
 * the signed-out page's small chunks).
 */
export function bundleUrls(html: string): string[] {
  const urls: string[] = [];
  for (const [, src] of html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)) {
    const url = (src ?? "").replace(/&amp;/g, "&");
    if (!url.startsWith("https://static.licdn.com/") || url.includes("/assets/")) continue;
    if (!urls.includes(url)) urls.push(url);
  }
  return urls;
}

/** The stored ids, falling back to the shipped ones for a kind never found. */
export function loadIds(store: StateStore): Record<IdKind, QueryIdEntry> {
  const stored = store.read("query-ids").ids ?? {};
  return { ...SHIPPED, ...stored };
}

export function idOf(store: StateStore, kind: IdKind): string {
  return loadIds(store)[kind].id;
}

/** Whether a refresh may run now: not within `REFRESH_GAP_MS` of the last one. */
export function mayRefresh(store: StateStore, now: number): boolean {
  return now - (store.read("query-ids").refreshedAt ?? 0) >= REFRESH_GAP_MS;
}

/** How the refresh reaches the network: the client gives these, so nothing here fetches itself. */
export type BundleReader = {
  /** The page's HTML, or why it could not be read. */
  page: (url: string) => Promise<{ ok: true; html: string } | { ok: false; message: string }>;
  /** A bundle's text, or null when it could not be read. */
  bundle: (url: string) => Promise<string | null>;
};

export type Refreshed = { found: Partial<Record<IdKind, string>>; error: string | null };

/**
 * Reads the page's bundles until every wanted id is found (or `MAX_BUNDLES`
 * are read) and saves what was found; a kind not found keeps its last id.
 */
export async function refreshIds(
  reader: BundleReader,
  store: StateStore,
  now: number,
): Promise<Refreshed> {
  const found: Partial<Record<IdKind, string>> = {};
  let error: string | null = null;
  const page = await reader.page(BUNDLE_PAGE);
  if (!page.ok) error = page.message;
  else {
    const urls = bundleUrls(page.html).slice(0, MAX_BUNDLES);
    if (urls.length === 0) error = "the page listed no script bundles";
    for (const url of urls) {
      if (ID_KINDS.every((kind) => found[kind] !== undefined)) break;
      const text = await reader.bundle(url);
      if (text !== null) Object.assign(found, { ...idsInBundle(text), ...found });
    }
    if (error === null && Object.keys(found).length === 0) error = "no query id in the bundles";
  }
  saveFound(store, found, now, error);
  return { found, error };
}

function saveFound(
  store: StateStore,
  found: Partial<Record<IdKind, string>>,
  now: number,
  error: string | null,
): void {
  const foundAt = new Date(now).toISOString().slice(0, 10);
  store.update("query-ids", (file) => {
    const ids = { ...file.ids };
    for (const kind of ID_KINDS) {
      const id = found[kind];
      if (id !== undefined) ids[kind] = { id, foundAt, source: "LinkedIn's script bundles" };
    }
    const next: QueryIdsFile = { ids, refreshedAt: now };
    if (error !== null) next.refreshError = error;
    return next;
  });
}
