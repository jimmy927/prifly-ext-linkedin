/**
 * `LinkedIn`: what the tools call. It owns no UI. Every request goes through
 * `call`, which refuses when the session is dead or paused, sends through
 * the Helper's `linkedin` lane with the CSRF token and ODI's Origin/Referer,
 * classifies the answer and writes down what it means; the methods on top
 * return plain types from `extract.ts` or a typed `Failure`, and never throw
 * for a LinkedIn answer. Only `helper.fetch` is used: no tab is ever opened.
 *
 * The network, feed and posting calls are in `network.ts` and `posts.ts`.
 */

import {
  type Conversation,
  type Me,
  type Message,
  type ProfileCard,
  parseConversations,
  parseMe,
  parseMessages,
  parsePeople,
  parseProfile,
  parseSent,
  type SearchPerson,
} from "./extract";
import {
  blockedFailure,
  type Failure,
  fail,
  type Result,
  UNKNOWN_READ,
  UNKNOWN_SENT,
} from "./failure";
import { recentSend, recordSend, sendHash } from "./guard";
import {
  bodyText,
  type HelperApi,
  type HelperFetchResult,
  type HelperRequest,
  type HelperResponse,
  isResponse,
} from "./helper";
import { conversationUrn, recipientOf, vanityFrom } from "./ids";
import { jsonOf } from "./json";
import { allow, BUNDLE_SITE, type LimitedKind, type LimitSettings, SITE, wouldAllow } from "./pace";
import { type IdKind, idOf, mayRefresh, refreshIds } from "./query-ids";
import { targetFor } from "./send-target";
import { type Blocked, classify, clearDead, isBlocked, isPaused, record } from "./session";
import type { StateStore } from "./state";
import * as voyager from "./voyager";

export {
  type Failure,
  type FailureReason,
  fail,
  type Result,
  UNKNOWN_READ,
  UNKNOWN_SENT,
} from "./failure";

export type LinkedInOptions = {
  helper: HelperApi;
  store: StateStore;
  /** Read on every call, so a changed setting applies at once. */
  settings?: () => LimitSettings;
  now?: () => number;
  newId?: () => string;
  log?: (event: string, fields?: Record<string, unknown>) => void;
};

export type SendArgs = {
  /** A thread id (or a full conversation urn) to reply in; or ... */
  thread?: string;
  /** ... the `urn:li:fsd_profile:` of someone to message first. */
  profileUrn?: string;
  text: string;
};

const PAGE_SIZE = 10;

/** The JSON of an answer's body, or null. */
export function jsonBody(response: HelperResponse): unknown {
  return jsonOf(bodyText(response));
}

export class LinkedIn {
  readonly store: StateStore;
  readonly now: () => number;
  readonly newId: () => string;
  private readonly helper: HelperApi;
  private readonly settings: () => LimitSettings;
  private readonly log: (event: string, fields?: Record<string, unknown>) => void;
  /** JSESSIONID without its quotes: kept in memory only, dropped on a sign-out answer. */
  private csrf: string | null = null;
  private priming: Promise<Result<string>> | null = null;
  private refreshing: Promise<unknown> | null = null;
  private meValue: Me | null = null;

  constructor(options: LinkedInOptions) {
    this.helper = options.helper;
    this.store = options.store;
    this.settings = options.settings ?? (() => ({}));
    this.now = options.now ?? (() => Date.now());
    this.newId = options.newId ?? (() => crypto.randomUUID());
    this.log = options.log ?? (() => undefined);
  }

  /** Why no call may go out now, or null. */
  blocked(): Blocked | null {
    return isBlocked(this.store, this.now());
  }

  /** Sends one recipe and returns LinkedIn's answer, or why nothing was sent or why it failed. */
  async call(
    recipe: voyager.Recipe,
    options: { ignoreDead?: boolean } = {},
  ): Promise<Result<HelperResponse>> {
    // A recovery check may go out although the session is marked dead, but never during a 429 pause.
    const blocked = options.ignoreDead === true ? isPaused(this.store, this.now()) : this.blocked();
    if (blocked !== null) return blockedFailure(blocked, this.now());
    if (this.helper.status().state !== "connected") {
      return fail("offline", "The prifly Helper is not connected to a browser.");
    }
    const csrf = await this.csrfToken();
    if (!csrf.ok) return csrf;
    const request: HelperRequest = {
      url: recipe.url,
      method: recipe.method,
      headers: voyager.withCsrf(recipe.headers, csrf.value),
    };
    if (recipe.body !== undefined) request.body = recipe.body;
    if (recipe.bodyBase64 !== undefined) request.bodyBase64 = recipe.bodyBase64;
    const read = recipe.method === "GET" || recipe.method === "HEAD";
    const sent = await this.fetchVia(request, read ? "safe" : "never");
    if (!sent.ok) return sent;
    return this.judge(sent.value, read);
  }

  /** Every LinkedIn call: the `linkedin` lane, ODI's Origin and Referer, the JSESSIONID cookie back. */
  private async fetchVia(
    request: HelperRequest,
    retry: "safe" | "never",
  ): Promise<Result<HelperFetchResult>> {
    try {
      const result = await this.helper.fetch(
        { ...request, origin: voyager.ORIGIN, referer: voyager.REFERER },
        { site: SITE, cookies: ["JSESSIONID"], retry },
      );
      if (isResponse(result)) this.takeCookie(result);
      return { ok: true, value: result };
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      // A write that threw may still have gone out: it is not known to have failed.
      if (retry === "never") return fail("unknown", `${UNKNOWN_SENT} (${message})`);
      return fail("error", `The Helper could not make the call: ${message}`);
    }
  }

  private takeCookie(response: HelperResponse): void {
    const cookie = response.cookies?.["JSESSIONID"];
    if (typeof cookie === "string" && cookie !== "") this.csrf = csrfFromCookie(cookie);
  }

  /** The verdict on an answer, written down, as a result. */
  private judge(result: HelperFetchResult, read: boolean): Result<HelperResponse> {
    const verdict = classify(result);
    record(this.store, verdict, result, this.now());
    if (verdict === "ok" && isResponse(result)) {
      // What the status line shows: LinkedIn answered, when, and through which browser.
      const browser = this.helper.status().browser ?? "";
      this.store.update("status", (status) => ({
        ...status,
        checkedAt: this.now(),
        ...(browser === "" ? {} : { browser }),
      }));
      return { ok: true, value: result };
    }
    if (verdict === "dead") {
      this.csrf = null;
      this.log("session dead", { status: "status" in result ? result.status : 0 });
    }
    if (verdict === "dead" || verdict === "rate-limited") {
      const blocked = this.blocked();
      if (blocked !== null) return blockedFailure(blocked, this.now());
    }
    if (verdict === "unknown" || !isResponse(result)) {
      return fail("unknown", read ? UNKNOWN_READ : UNKNOWN_SENT);
    }
    const detail = bodyText(result).slice(0, 300);
    return fail(
      "error",
      `LinkedIn answered ${result.status}.${detail === "" ? "" : ` ${detail}`}`,
      { status: result.status },
    );
  }

  /** The CSRF token: read from the first answer's JSESSIONID cookie, from a harmless request. */
  private csrfToken(): Promise<Result<string>> {
    if (this.csrf !== null) return Promise.resolve({ ok: true, value: this.csrf });
    this.priming ??= this.prime().finally(() => {
      this.priming = null;
    });
    return this.priming;
  }

  private async prime(): Promise<Result<string>> {
    const sent = await this.fetchVia(
      { url: `${voyager.ORIGIN}/robots.txt`, method: "GET" },
      "safe",
    );
    if (!sent.ok) return sent;
    // The priming answer is judged like any other: a sign-out answer here stops the call.
    const judged = this.judge(sent.value, true);
    if (!judged.ok) return judged;
    if (this.csrf !== null) return { ok: true, value: this.csrf };
    return fail(
      "error",
      "LinkedIn set no JSESSIONID cookie in this browser: is it signed in to LinkedIn?",
    );
  }

  /** An answer's JSON through `parse`, or a failure naming what was missing. */
  parsed<T>(
    response: Result<HelperResponse>,
    parse: (body: unknown) => T | null,
    what: string,
  ): Result<T> {
    if (!response.ok) return response;
    const value = parse(jsonBody(response.value));
    return value === null
      ? fail("error", `LinkedIn's reply held no ${what}.`)
      : { ok: true, value };
  }

  /** Who is signed in: always asks LinkedIn. */
  async me(): Promise<Result<Me>> {
    const result = this.parsed(await this.call(voyager.me()), parseMe, "member");
    if (result.ok) this.remember(result.value);
    return result;
  }

  /** The recovery check: one `/me` that may go out although the session is marked dead; success clears it. */
  async recover(): Promise<Result<Me>> {
    const result = this.parsed(
      await this.call(voyager.me(), { ignoreDead: true }),
      parseMe,
      "member",
    );
    if (result.ok) {
      clearDead(this.store);
      this.remember(result.value);
    }
    return result;
  }

  private remember(me: Me): void {
    this.meValue = me;
    this.store.update("cache", (cache) => ({ ...cache, me }));
  }

  /** The signed-in member: kept, else asked for. */
  async ensureMe(): Promise<Result<Me>> {
    const known = this.meValue ?? this.store.read("cache").me;
    if (known !== undefined && known !== null) {
      this.meValue = known;
      return { ok: true, value: known };
    }
    return this.me();
  }

  /** Counts a call against its daily cap and gap, or says why not. */
  gate(kind: LimitedKind): Failure | null {
    const allowed = allow(kind, this.settings(), this.store, this.now());
    if (allowed.ok) return null;
    return fail(
      allowed.reason === "cap" ? "capped" : "too-soon",
      allowed.message,
      allowed.retryAfterMs === undefined ? {} : { retryAfterMs: allowed.retryAfterMs },
    );
  }

  /** Why a call of `kind` may not go now — Helper, session, cap or gap — without counting it. */
  refusal(kind?: LimitedKind): Failure | null {
    const blocked = this.blocked();
    if (blocked !== null) return blockedFailure(blocked, this.now());
    if (this.helper.status().state !== "connected") {
      return fail("offline", "The prifly Helper is not connected to a browser.");
    }
    if (kind === undefined) return null;
    const allowed = wouldAllow(kind, this.settings(), this.store, this.now());
    if (allowed.ok) return null;
    return fail(
      allowed.reason === "cap" ? "capped" : "too-soon",
      allowed.message,
      allowed.retryAfterMs === undefined ? {} : { retryAfterMs: allowed.retryAfterMs },
    );
  }

  /**
   * A call that needs a rotating query id. LinkedIn answers 400 to an id it
   * no longer knows: then the ids are read again from its bundles (at most
   * every `REFRESH_GAP_MS`) and, when that gives a different id, the call is
   * made once more. A write is never repeated: it says the ids were renewed.
   */
  async withIds(
    kind: IdKind,
    build: (id: string) => voyager.Recipe,
  ): Promise<Result<HelperResponse>> {
    const id = idOf(this.store, kind);
    const first = await this.call(build(id));
    if (first.ok || first.status !== 400) return first;
    if (!mayRefresh(this.store, this.now())) return first;
    await this.refreshIds();
    const fresh = idOf(this.store, kind);
    if (fresh === id) return first;
    const again = build(fresh);
    if (again.method !== "GET") {
      return fail(
        "error",
        "LinkedIn did not know the query id; it has been renewed from LinkedIn's scripts. Nothing was posted: ask the reader before trying again.",
        { status: 400 },
      );
    }
    return this.call(again);
  }

  /** Reads LinkedIn's script bundles for the current query ids; one refresh at a time. */
  refreshIds(): Promise<unknown> {
    this.refreshing ??= refreshIds(
      {
        page: (url) => this.page(url),
        bundle: (url) => this.bundle(url),
      },
      this.store,
      this.now(),
    )
      .then((done) => {
        this.log("query_ids_refreshed", {
          found: Object.keys(done.found).join(","),
          error: done.error,
        });
        return done;
      })
      .finally(() => {
        this.refreshing = null;
      });
    return this.refreshing;
  }

  private async page(
    url: string,
  ): Promise<{ ok: true; html: string } | { ok: false; message: string }> {
    const read = await this.call(voyager.recipe("html", "GET", url));
    return read.ok
      ? { ok: true, html: bodyText(read.value) }
      : { ok: false, message: read.message };
  }

  /** A public script on static.licdn.com: its own lane, no cookies, nothing of the account. */
  private async bundle(url: string): Promise<string | null> {
    try {
      const result = await this.helper.fetch(
        { url, method: "GET", credentials: "omit" },
        { site: BUNDLE_SITE, retry: "safe" },
      );
      return isResponse(result) && result.status === 200 ? bodyText(result) : null;
    } catch {
      return null;
    }
  }

  /** One page of the primary inbox, newest first; the first page is also kept in `cache.json`. */
  async conversations(
    cursor?: string,
  ): Promise<Result<{ conversations: Conversation[]; nextCursor: string | null }>> {
    const me = await this.ensureMe();
    if (!me.ok) return me;
    const response = await this.call(voyager.conversations(me.value.mailboxUrn, cursor));
    const result = this.parsed(response, (body) => parseConversations(body), "conversations");
    if (result.ok && cursor === undefined) {
      this.store.update("cache", (cache) => ({
        ...cache,
        fetchedAt: this.now(),
        conversations: result.value.conversations,
        me: me.value,
      }));
    }
    return result;
  }

  /** The messages of a thread, oldest first: the latest ~20, or those before `before` (epoch ms). */
  async thread(
    threadId: string,
    before?: number,
  ): Promise<Result<{ messages: Message[]; prevCursor: string | null }>> {
    const me = await this.ensureMe();
    if (!me.ok) return me;
    const urn = conversationUrn(me.value, threadId);
    const recipe =
      before === undefined ? voyager.messagesLatest(urn) : voyager.messagesBefore(urn, before);
    return this.parsed(
      await this.call(recipe),
      (body) => parseMessages(body, me.value.mailboxUrn),
      "messages",
    );
  }

  /** Why a send must not go out now, without counting it: dead or paused, or sent within 12 h. */
  sendRefusal(args: SendArgs): Failure | null {
    const blocked = this.blocked();
    if (blocked !== null) return blockedFailure(blocked, this.now());
    const recipient = recipientOf(args);
    if (recipient === "") return fail("error", "A send needs a thread or a profile.");
    if (args.text.trim() === "") return fail("error", "A send needs a text.");
    const earlier = recentSend(this.store, sendHash(args.text, recipient), this.now());
    if (earlier === null) return null;
    return fail(
      "duplicate",
      `The same text was already sent to this recipient within 12 hours (${earlier.state}); not sending it again.`,
    );
  }

  /**
   * Sends a plain message (ODI's `createMessage`). `pending` is written
   * before the request, with `retry: "never"`; an answer that is not known
   * ends as `unknown` and is never retried here.
   */
  async send(args: SendArgs): Promise<Result<{ messageUrn: string }>> {
    const refused = this.sendRefusal(args);
    if (refused !== null) return refused;
    const me = await this.ensureMe();
    if (!me.ok) return me;
    const found = await this.sendTarget(args, me.value);
    if (!found.ok) return found;
    const gate = this.gate("send");
    if (gate !== null) return gate;
    const hash = sendHash(args.text, recipientOf(args));
    const recipe = voyager.sendMessage(
      { text: args.text, mailboxUrn: me.value.mailboxUrn, ...found.value },
      this.newId,
    );
    recordSend(this.store, hash, "pending", this.now());
    const response = await this.call(recipe);
    if (response.ok) {
      const messageUrn = parseSent(jsonBody(response.value));
      recordSend(this.store, hash, "sent", this.now(), messageUrn);
      return { ok: true, value: { messageUrn } };
    }
    const state = response.reason === "unknown" ? "unknown" : "failed";
    recordSend(this.store, hash, state, this.now(), response.message);
    return response;
  }

  private async sendTarget(args: SendArgs, me: Me): Promise<Result<voyager.SendTarget>> {
    if (args.thread === undefined) {
      return { ok: true, value: { recipientProfileUrn: args.profileUrn ?? "" } };
    }
    const urn = conversationUrn(me, args.thread);
    let looked = targetFor(args.thread, this.store.read("cache").conversations, urn);
    if (looked.kind === "missing") {
      const listed = await this.conversations();
      if (!listed.ok) return listed;
      looked = targetFor(args.thread, listed.value.conversations, urn);
    }
    if (looked.kind === "missing") {
      return fail(
        "error",
        "That thread is not in the inbox; take its id from linkedin_my_conversations.",
      );
    }
    return { ok: true, value: looked.target };
  }

  /** People matching `keywords`, ten a page (`page` from 0). */
  async searchPeople(keywords: string, page = 0): Promise<Result<SearchPerson[]>> {
    const early = this.refusal("search") ?? this.gate("search");
    if (early !== null) return early;
    const response = await this.withIds("search", (id) =>
      voyager.searchPeople(keywords, page * PAGE_SIZE, id),
    );
    return response.ok ? { ok: true, value: parsePeople(jsonBody(response.value)) } : response;
  }

  /** One profile, its card and contact info, by vanity name or profile url. */
  async profile(urlOrVanity: string): Promise<Result<ProfileCard>> {
    const vanity = vanityFrom(urlOrVanity);
    const early = this.refusal("profile") ?? this.gate("profile");
    if (early !== null) return early;
    const response = await this.withIds("profile", (id) => voyager.profile(vanity, id));
    return this.parsed(response, (body) => parseProfile(body, vanity), "profile");
  }
}

/** The CSRF token LinkedIn wants: the JSESSIONID cookie's value without its quotes. */
export function csrfFromCookie(cookie: string): string {
  return cookie.trim().replace(/^"|"$/g, "");
}

export { conversationUrn, threadIdOf, vanityFrom } from "./ids";
