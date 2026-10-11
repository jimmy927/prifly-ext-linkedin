/**
 * A fake `api.helper` for tests: it answers `fetch` from a route table (by
 * default LinkedIn's recorded replies in `test/replies/`) and records every
 * request, so a test can assert the url, headers, origin, referer, retry and
 * the lane. `queue` plays one-off answers first: a 401, a 999, a checkpoint
 * redirect, a 429, `{ state: "unknown" }`; `setStatus` takes the Helper
 * offline.
 *
 *     const fake = fakeHelper();
 *     fake.queue(DEAD_999);
 *     await new LinkedIn({ helper: fake.api, store }).me();
 *     expect(fake.voyager()).toHaveLength(1);
 */

import type {
  HelperApi,
  HelperFetchOptions,
  HelperFetchResult,
  HelperPace,
  HelperRequest,
  HelperRunOptions,
  HelperStatus,
  HelperTab,
} from "../helper";
import conversationList from "./replies/conversation-list.json";
import me from "./replies/me.json";
import messages from "./replies/messages-by-conversation.json";
import profile from "./replies/profile.json";
import search from "./replies/search.json";

export type FakeReply =
  | { state: "unknown" }
  | {
      status?: number;
      body?: unknown;
      /** The final url, where it differs from the request's (a redirect). */
      url?: string;
      cookies?: Record<string, string>;
    }
  | { throws: string };

export type Route = {
  when: (request: HelperRequest) => boolean;
  reply: FakeReply | ((request: HelperRequest) => FakeReply);
};

export type RecordedFetch = { request: HelperRequest; options: HelperFetchOptions | undefined };

export const DEAD_999: FakeReply = { status: 999, body: "" };
export const DEAD_401: FakeReply = { status: 401, body: "" };
export const CHECKPOINT: FakeReply = {
  status: 200,
  url: "https://www.linkedin.com/checkpoint/challenge/AgE",
  body: "<html>checkpoint</html>",
};
export const RATE_LIMITED: FakeReply = { status: 429, body: "" };
export const UNKNOWN: FakeReply = { state: "unknown" };

/** The cookie jar the fake Helper hands back for `cookies: ["JSESSIONID"]`. */
export const FAKE_CSRF = "ajax:7000000000000001";

export const PRIME_URL = "https://www.linkedin.com/robots.txt";

const includes =
  (part: string): Route["when"] =>
  (request) =>
    request.url.includes(part);

export const DEFAULT_ROUTES: Route[] = [
  { when: includes("/robots.txt"), reply: { status: 200, body: "User-agent: *" } },
  { when: includes("/voyager/api/me"), reply: { body: me } },
  { when: includes("queryId=messengerConversations"), reply: { body: conversationList } },
  { when: includes("queryId=messengerMessages"), reply: { body: messages } },
  { when: includes("voyagerSearchDashClusters"), reply: { body: search } },
  { when: includes("voyagerIdentityDashProfiles"), reply: { body: profile } },
  {
    when: includes("action=createMessage"),
    reply: {
      body: { value: { backendUrn: "urn:li:messagingMessage:2-FakeSent0001", deliveredAt: 1 } },
    },
  },
];

export type FakeHelper = {
  api: HelperApi;
  /** Every fetch, in order, including the CSRF priming request. */
  fetches: RecordedFetch[];
  /** The fetches that went to Voyager (everything but the priming request). */
  voyager: () => RecordedFetch[];
  paced: { site: string; options: HelperPace }[];
  tabs: { url: string; options: unknown }[];
  runs: { target: string | HelperTab; code: string; options: HelperRunOptions | undefined }[];
  /** Plays `reply` for the next Voyager fetch(es), before the routes. */
  queue: (reply: FakeReply, times?: number) => void;
  setStatus: (status: Partial<HelperStatus>) => void;
  /** Answers `run`: what a page's code returns; throw to play a failing page. */
  onRun: (handler: (target: string | HelperTab, code: string) => unknown) => void;
};

function resultOf(
  reply: FakeReply,
  request: HelperRequest,
  options: HelperFetchOptions | undefined,
): HelperFetchResult {
  if ("state" in reply) return { state: "unknown" };
  if ("throws" in reply) throw new Error(reply.throws);
  const body = reply.body ?? "";
  const wantsCookie = options?.cookies?.includes("JSESSIONID") === true;
  const cookies = reply.cookies ?? (wantsCookie ? { JSESSIONID: `"${FAKE_CSRF}"` } : undefined);
  return {
    status: reply.status ?? 200,
    headers: {},
    url: reply.url ?? request.url,
    body: typeof body === "string" ? body : JSON.stringify(body),
    ...(cookies === undefined ? {} : { cookies }),
  };
}

export function fakeHelper(
  init: { routes?: Route[]; status?: Partial<HelperStatus> } = {},
): FakeHelper {
  const routes = init.routes ?? DEFAULT_ROUTES;
  let status: HelperStatus = {
    state: "connected",
    userScripts: true,
    browser: "Chrome 154",
    ...init.status,
  };
  const listeners = new Set<(status: HelperStatus) => void>();
  const queued: FakeReply[] = [];
  const fetches: RecordedFetch[] = [];
  const paced: FakeHelper["paced"] = [];
  const tabs: FakeHelper["tabs"] = [];
  const runs: FakeHelper["runs"] = [];
  let runHandler: (target: string | HelperTab, code: string) => unknown = () => {
    throw new Error("no-user-scripts");
  };

  const api: HelperApi = {
    status: () => status,
    onStatus: (callback) => {
      listeners.add(callback);
      return () => void listeners.delete(callback);
    },
    async fetch(request, options) {
      fetches.push({ request, options });
      const queuedReply = request.url === PRIME_URL ? undefined : queued.shift();
      const route = routes.find((each) => each.when(request));
      const reply =
        queuedReply ?? (typeof route?.reply === "function" ? route.reply(request) : route?.reply);
      return resultOf(reply ?? { status: 404, body: "no route" }, request, options);
    },
    async tab(url, options) {
      tabs.push({ url, options });
      return { tabId: tabs.length };
    },
    async run(target, code, options) {
      runs.push({ target, code, options });
      return { value: runHandler(target, code) };
    },
    async screenshot() {
      return { pngBase64: "", width: 0, height: 0 };
    },
    pace: (site, options) => void paced.push({ site, options }),
  };

  return {
    api,
    fetches,
    voyager: () => fetches.filter((each) => each.request.url !== PRIME_URL),
    paced,
    tabs,
    runs,
    queue: (reply, times = 1) => void queued.push(...Array.from({ length: times }, () => reply)),
    setStatus: (change) => {
      status = { ...status, ...change };
      for (const listener of listeners) listener(status);
    },
    onRun: (handler) => {
      runHandler = handler;
    },
  };
}
