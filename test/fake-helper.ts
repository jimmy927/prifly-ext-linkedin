/**
 * A fake `api.helper` for tests: it answers `fetch` from a route table (by
 * default LinkedIn's recorded replies in `test/replies/`) and records every
 * request, so a test can assert the url, headers, origin, referer, retry and
 * the lane. `queue` plays one-off answers first: a 401, a 999, a checkpoint
 * redirect, a 429, `{ state: "unknown" }`; `setStatus` takes the Helper
 * offline. It also carries `tab`, `run` and `screenshot`, which the plugin
 * must never call: each call is recorded in `forbidden`.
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
  HelperRequest,
  HelperStatus,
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

/** The JSESSIONID the fake browser holds, quoted as LinkedIn sets it, and the token it makes. */
export const FAKE_CSRF = "ajax:7000000000000001";
export const FAKE_JSESSIONID = `"${FAKE_CSRF}"`;

export const PRIME_URL = "https://www.linkedin.com/robots.txt";

export const includes =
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
  /** The fetches that went to LinkedIn's API (everything but the priming request). */
  voyager: () => RecordedFetch[];
  paced: { site: string; options: { gapMs: number; jitter?: number; maxPerHour?: number } }[];
  /** Calls of `tab`, `run` or `screenshot`: the plugin must make none. */
  forbidden: string[];
  /** Plays `reply` for the next non-priming fetch(es), before the routes. */
  queue: (reply: FakeReply, times?: number) => void;
  setStatus: (status: Partial<HelperStatus>) => void;
};

function resultOf(
  reply: FakeReply,
  request: HelperRequest,
  options: HelperFetchOptions | undefined,
): HelperFetchResult {
  if ("state" in reply) return { state: "unknown", commandId: "fake-command" };
  if ("throws" in reply) throw new Error(reply.throws);
  const body = reply.body ?? "";
  const wantsCookie = options?.cookies?.includes("JSESSIONID") === true;
  const cookies = reply.cookies ?? (wantsCookie ? { JSESSIONID: FAKE_JSESSIONID } : undefined);
  return {
    status: reply.status ?? 200,
    statusText: "",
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
  let listener: ((status: HelperStatus) => void) | null = null;
  const queued: FakeReply[] = [];
  const fetches: RecordedFetch[] = [];
  const paced: FakeHelper["paced"] = [];
  const forbidden: string[] = [];
  const refuse = (what: string) => async () => {
    forbidden.push(what);
    throw new Error(`${what} is not for this plugin`);
  };

  const api = {
    status: () => status,
    onStatus: (callback: (status: HelperStatus) => void) => {
      listener = callback;
    },
    async fetch(request: HelperRequest, options?: HelperFetchOptions) {
      fetches.push({ request, options });
      const queuedReply = request.url === PRIME_URL ? undefined : queued.shift();
      const route = routes.find((each) => each.when(request));
      const reply =
        queuedReply ?? (typeof route?.reply === "function" ? route.reply(request) : route?.reply);
      return resultOf(reply ?? { status: 404, body: "no route" }, request, options);
    },
    pace: (site: string, options: FakeHelper["paced"][number]["options"]) =>
      void paced.push({ site, options }),
    tab: refuse("tab"),
    run: refuse("run"),
    screenshot: refuse("screenshot"),
    lookup: () => null,
  } satisfies HelperApi & Record<string, unknown>;

  return {
    api,
    fetches,
    voyager: () => fetches.filter((each) => each.request.url !== PRIME_URL),
    paced,
    forbidden,
    queue: (reply, times = 1) => void queued.push(...Array.from({ length: times }, () => reply)),
    setStatus: (change) => {
      status = { ...status, ...change };
      listener?.(status);
    },
  };
}
