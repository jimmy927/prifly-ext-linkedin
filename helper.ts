/**
 * The only module that touches `api.helper`: the prifly Helper, a browser
 * extension that runs a plugin's fetch, tab and page-script commands in the
 * reader's own signed-in browser. Everything else imports its types and
 * `helperOf` from here.
 *
 * The types follow the plan's "3d. The plugin API". @prifly/extension-api
 * v0.1.0 does not ship them yet, so they are written out here; when it does,
 * `HelperApi` becomes a re-export and the cast in `helperOf` goes.
 */

import type { ExtensionApi } from "@prifly/extension-api";

export type HelperState = "not-installed" | "needs-pairing" | "offline" | "connected";

export type HelperStatus = {
  state: HelperState;
  /** Whether the browser lets the Helper run page scripts (`api.helper.run`). */
  userScripts: boolean;
  browser: string;
};

/** What goes to the site. `origin` and `referer` are not headers: see `HelperFetchOptions`. */
export type HelperRequest = {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
};

export type HelperFetchOptions = {
  /** The pace lane: one command in flight per site, spaced as `pace` says. */
  site?: string;
  /** `safe` may be re-run after a dropped socket; `never` answers `{ state: "unknown" }` instead. */
  retry?: "safe" | "never";
  timeoutMs?: number;
  /** Names of cookies whose values come back in `cookies` (e.g. a CSRF token). */
  cookies?: string[];
  /** Applied by the Helper as a header rule, since a page script cannot set it. */
  origin?: string;
  referer?: string;
};

export type HelperResponse = {
  status: number;
  headers: Record<string, string>;
  /** The final url, after redirects. */
  url: string;
  body: string;
  cookies?: Record<string, string>;
};

/** A command whose outcome is not known: the socket dropped while it was in flight. */
export type HelperUnknown = { state: "unknown" };

export type HelperFetchResult = HelperResponse | HelperUnknown;

export type HelperTab = { tabId: number };

export type HelperRunOptions = {
  /** The pace lane; without it the host uses the page's hostname. */
  site?: string;
  waitFor?: "load" | { selector: string; timeoutMs?: number };
  world?: "USER_SCRIPT" | "MAIN";
  timeoutMs?: number;
  retry?: "safe" | "never";
};

export type HelperScreenshot = { pngBase64: string; width: number; height: number };

export type HelperPace = { gapMs: number; jitter: number; maxPerHour?: number };

export type HelperApi = {
  status: () => HelperStatus;
  /** Calls `callback` whenever the status changes; the returned function stops it. */
  onStatus: (callback: (status: HelperStatus) => void) => () => void;
  fetch: (request: HelperRequest, options?: HelperFetchOptions) => Promise<HelperFetchResult>;
  tab: (
    url: string,
    options?: { match?: "origin" | "prefix" | "exact"; active?: boolean; site?: string },
  ) => Promise<HelperTab>;
  /** Runs `code` in a page; its last expression (a promise is fine) must be JSON. */
  run: (
    urlOrTab: string | HelperTab,
    code: string,
    options?: HelperRunOptions,
  ) => Promise<{ value: unknown }>;
  screenshot: (urlOrTab: string | HelperTab) => Promise<HelperScreenshot>;
  pace: (site: string, options: HelperPace) => void;
};

/** True when the Helper answered with a response, not with `{ state: "unknown" }`. */
export function isResponse(result: HelperFetchResult): result is HelperResponse {
  return "status" in result;
}

/**
 * The api's Helper, or null on a prifly without one. The one cast in the
 * extension: it goes when @prifly/extension-api ships `helper` on
 * `ExtensionApi`.
 */
export function helperOf(api: ExtensionApi): HelperApi | null {
  const given = (api as ExtensionApi & { helper?: HelperApi }).helper;
  return given ?? null;
}
