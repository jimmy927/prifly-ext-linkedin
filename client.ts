/**
 * `LinkedIn`: what the tools and the board call. It owns no UI. Every
 * request goes through `call`, which refuses when the session is dead or
 * paused, sends through the Helper's `linkedin` lane, classifies the answer
 * and writes down what it means; the methods on top return plain types from
 * `extract.ts` or a typed `Failure`, and never throw for a LinkedIn answer.
 */

import {
  type Conversation,
  type Me,
  type Message,
  type ProfileCard,
  parseConversations,
  parseMe,
  parseMessages,
  parsePageProfile,
  parsePageSearch,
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
  unavailable,
} from "./failure";
import { recentSend, recordSend, sendHash } from "./guard";
import { type HelperApi, type HelperRequest, type HelperResponse, isResponse } from "./helper";
import { allow, type LimitedKind, type LimitSettings, SITE, wouldAllow } from "./pace";
import {
  availability,
  type IdKind,
  loadIds,
  markStale,
  PROFILE_PAGE_CODE,
  SEARCH_PAGE_CODE,
} from "./query-ids";
import { targetFor } from "./send-target";
import {
  type Blocked,
  classify,
  clearDead,
  isBlocked,
  isDeadUrl,
  isPaused,
  markDead,
  record,
} from "./session";
import type { StateStore } from "./state";

export {
  type Failure,
  type FailureReason,
  fail,
  type Result,
  UNKNOWN_READ,
  UNKNOWN_SENT,
} from "./failure";

import * as voyager from "./voyager";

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

/** A vanity name out of a profile url, or the text as given. */
export function vanityFrom(urlOrVanity: string): string {
  const match = /\/in\/([^/?#]+)/.exec(urlOrVanity);
  const raw = (match?.[1] ?? urlOrVanity).trim();
  try {
    return decodeURIComponent(raw);
  } catch {
    // A malformed %-escape: keep the text as it is, the way extract.ts does.
    return raw;
  }
}

/** The bare thread id of a thread id or a full `urn:li:msg_conversation:(<mailbox>,<id>)`. */
export function threadIdOf(thread: string): string {
  return /^urn:li:msg_conversation:\(.*,([^,)]+)\)$/.exec(thread)?.[1] ?? thread;
}

function jsonOf(response: HelperResponse): unknown {
  try {
    return JSON.parse(response.body);
  } catch {
    return null;
  }
}

export class LinkedIn {
  private readonly helper: HelperApi;
  private readonly store: StateStore;
  private readonly settings: () => LimitSettings;
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly log: (event: string, fields?: Record<string, unknown>) => void;
  /** JSESSIONID without its quotes: kept in memory only, dropped on a sign-out answer. */
  private csrf: string | null = null;
  private priming: Promise<Result<string>> | null = null;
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
    const retry = recipe.method === "GET" ? "safe" : "never";
    const sent = await this.fetchVia(
      {
        url: recipe.url,
        method: recipe.method,
        headers: voyager.headersFor(recipe.kind, csrf.value),
        ...(recipe.body === undefined ? {} : { body: recipe.body }),
      },
      recipe.referer,
      retry,
    );
    if (!sent.ok) return sent;
    return this.judge(sent.value, recipe.method);
  }

  private async fetchVia(
    request: HelperRequest,
    referer: string,
    retry: "safe" | "never",
  ): Promise<Result<HelperResponse | { state: "unknown" }>> {
    try {
      const result = await this.helper.fetch(request, {
        site: SITE,
        origin: voyager.ORIGIN,
        referer,
        cookies: ["JSESSIONID"],
        retry,
      });
      if (isResponse(result)) this.takeCookie(result);
      return { ok: true, value: result };
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      // A send that threw may still have gone out: it is not known to have failed.
      if (retry === "never") return fail("unknown", `${UNKNOWN_SENT} (${message})`);
      return fail("error", `The Helper could not make the call: ${message}`);
    }
  }

  private takeCookie(response: HelperResponse): void {
    const cookie = response.cookies?.["JSESSIONID"];
    if (typeof cookie === "string" && cookie !== "") this.csrf = cookie.replace(/^"|"$/g, "");
  }

  /** The verdict on an answer, written down, as a result. */
  private judge(
    result: HelperResponse | { state: "unknown" },
    method: "GET" | "POST",
  ): Result<HelperResponse> {
    const verdict = classify(result);
    record(this.store, verdict, result, this.now());
    if (verdict === "ok" && isResponse(result)) return { ok: true, value: result };
    if (verdict === "dead") {
      this.csrf = null;
      this.log("session dead", { status: "status" in result ? result.status : 0 });
    }
    if (verdict === "dead" || verdict === "rate-limited") {
      const blocked = this.blocked();
      if (blocked !== null) return blockedFailure(blocked, this.now());
    }
    if (verdict === "unknown" || !isResponse(result)) {
      return fail("unknown", method === "GET" ? UNKNOWN_READ : UNKNOWN_SENT);
    }
    return fail("error", `LinkedIn answered ${result.status}.`, { status: result.status });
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
      `${voyager.ORIGIN}/messaging/`,
      "safe",
    );
    if (!sent.ok) return sent;
    // The priming answer is judged like any other: a sign-out answer here stops the call.
    const judged = this.judge(sent.value, "GET");
    if (!judged.ok) return judged;
    if (this.csrf !== null) return { ok: true, value: this.csrf };
    return fail(
      "error",
      "LinkedIn set no JSESSIONID cookie in this browser: is it signed in to LinkedIn?",
    );
  }

  private parsed<T>(
    response: Result<HelperResponse>,
    parse: (body: unknown) => T | null,
    what: string,
  ): Result<T> {
    if (!response.ok) return response;
    const value = parse(jsonOf(response.value));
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

  private async ensureMe(): Promise<Result<Me>> {
    const known = this.meValue ?? this.store.read("cache").me;
    if (known !== undefined && known !== null) {
      this.meValue = known;
      return { ok: true, value: known };
    }
    return this.me();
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
   * Sends a plain message. `pending` is written before the request, with
   * `retry: "never"`; an answer that is not known ends as `unknown` and is
   * never retried here.
   */
  async send(args: SendArgs): Promise<Result<{ messageUrn: string }>> {
    const refused = this.sendRefusal(args);
    if (refused !== null) return refused;
    const me = await this.ensureMe();
    if (!me.ok) return me;
    const found = await this.sendTarget(args, me.value);
    if (!found.ok) return found;
    const target = found.value;
    const gate = this.gate("send");
    if (gate !== null) return gate;
    const hash = sendHash(args.text, recipientOf(args));
    const recipe = voyager.sendMessage(
      { text: args.text, mailboxUrn: me.value.mailboxUrn, ...target },
      this.newId,
    );
    this.record(hash, "pending");
    const response = await this.call(recipe);
    if (response.ok) {
      const messageUrn = parseSent(jsonOf(response.value));
      this.record(hash, "sent", messageUrn);
      return { ok: true, value: { messageUrn } };
    }
    this.record(hash, response.reason === "unknown" ? "unknown" : "failed", response.message);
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
        "That thread is not in the inbox; open it from the conversation list first.",
      );
    }
    return { ok: true, value: looked.target };
  }

  private record(
    hash: string,
    state: "pending" | "sent" | "failed" | "unknown",
    detail?: string,
  ): void {
    recordSend(this.store, hash, state, this.now(), detail);
  }

  /** Counts a call against its daily cap and gap, or says why not. */
  private gate(kind: LimitedKind): Failure | null {
    const allowed = allow(kind, this.settings(), this.store, this.now());
    if (allowed.ok) return null;
    return fail(
      allowed.reason === "cap" ? "capped" : "too-soon",
      allowed.message,
      allowed.retryAfterMs === undefined ? {} : { retryAfterMs: allowed.retryAfterMs },
    );
  }

  /** People matching `keywords`, ten a page (`page` from 0). GraphQL, else the rendered results page. */
  async searchPeople(keywords: string, page = 0): Promise<Result<SearchPerson[]>> {
    const blocked = this.blocked();
    if (blocked !== null) return blockedFailure(blocked, this.now());
    const early = this.beforeRead("search");
    if (early !== null) return early;
    const mode = await this.modeOf("search");
    const stopped = this.blocked();
    if (stopped !== null) return blockedFailure(stopped, this.now());
    if (mode === "unavailable") return unavailable("people search");
    const gate = this.gate("search");
    if (gate !== null) return gate;
    if (mode === "graphql") {
      const recipe = voyager.searchPeople(
        keywords,
        page * PAGE_SIZE,
        loadIds(this.store).search.id,
      );
      const response = await this.call(recipe);
      if (response.ok) return { ok: true, value: parsePeople(jsonOf(response.value)) };
      if (!this.queryUnknown(response, "search")) return response;
    }
    const url = `${voyager.ORIGIN}/search/results/people/?keywords=${encodeURIComponent(keywords)}&page=${page + 1}`;
    const read = await this.readPage(url, SEARCH_PAGE_CODE, "people search");
    return read.ok ? { ok: true, value: parsePageSearch(read.value) } : read;
  }

  /** The main card of a profile, by vanity name or profile url. GraphQL, else the rendered page. */
  async profile(urlOrVanity: string): Promise<Result<ProfileCard>> {
    const vanity = vanityFrom(urlOrVanity);
    const blocked = this.blocked();
    if (blocked !== null) return blockedFailure(blocked, this.now());
    const early = this.beforeRead("profile");
    if (early !== null) return early;
    const mode = await this.modeOf("profile");
    const stopped = this.blocked();
    if (stopped !== null) return blockedFailure(stopped, this.now());
    if (mode === "unavailable") return unavailable("profiles");
    const gate = this.gate("profile");
    if (gate !== null) return gate;
    if (mode === "graphql") {
      const response = await this.call(voyager.profile(vanity, loadIds(this.store).profile.id));
      const card = response.ok ? parseProfile(jsonOf(response.value)) : null;
      if (card !== null) return { ok: true, value: card };
      if (!response.ok && !this.queryUnknown(response, "profile")) return response;
    }
    const url = `${voyager.ORIGIN}/in/${encodeURIComponent(vanity)}/`;
    const read = await this.readPage(url, PROFILE_PAGE_CODE, "profiles");
    if (!read.ok) return read;
    const card = parsePageProfile(read.value);
    return card === null
      ? fail("error", "The profile page showed no profile.")
      : { ok: true, value: card };
  }

  /** What must hold before a read may even look for query ids: a connected Helper and room under the cap, neither counted. */
  private beforeRead(kind: IdKind): Failure | null {
    if (this.helper.status().state !== "connected") {
      return fail("offline", "The prifly Helper is not connected to a browser.");
    }
    const allowed = wouldAllow(kind, this.settings(), this.store, this.now());
    if (allowed.ok) return null;
    return fail(
      allowed.reason === "cap" ? "capped" : "too-soon",
      allowed.message,
      allowed.retryAfterMs === undefined ? {} : { retryAfterMs: allowed.retryAfterMs },
    );
  }

  /** How `kind` can be read; a capture page that is a sign-in page marks the session dead. */
  private modeOf(kind: IdKind): ReturnType<typeof availability> {
    return availability(this.helper, this.store, kind, this.now(), () => {
      markDead(this.store, 0, this.now());
      this.csrf = null;
    });
  }

  /** A 400 or 404 means the query id is no longer known: mark it stale and fall back to the page. */
  private queryUnknown(failure: Failure, kind: IdKind): boolean {
    if (failure.status !== 400 && failure.status !== 404) return false;
    markStale(this.store, kind);
    return true;
  }

  /** Runs page code in the reader's browser on `url`; a page that is a sign-in page marks the session dead. */
  private async readPage(url: string, code: string, what: string): Promise<Result<unknown>> {
    if (this.helper.status().state !== "connected")
      return fail("offline", "The prifly Helper is not connected to a browser.");
    let value: unknown;
    try {
      ({ value } = await this.helper.run(url, code, { waitFor: { selector: "main" } }));
    } catch (caught) {
      return unavailable(what, caught instanceof Error ? caught.message : String(caught));
    }
    const href =
      typeof value === "object" && value !== null ? (value as { href?: unknown }).href : undefined;
    if (typeof href === "string" && isDeadUrl(href)) {
      markDead(this.store, 0, this.now());
      this.csrf = null;
      const blocked = this.blocked();
      if (blocked !== null) return blockedFailure(blocked, this.now());
    }
    return { ok: true, value };
  }
}

/** The full conversation urn of a thread id; a full urn is passed through. */
export function conversationUrn(me: Me, threadId: string): string {
  return threadId.startsWith("urn:li:msg_conversation:")
    ? threadId
    : `urn:li:msg_conversation:(${me.mailboxUrn},${threadId})`;
}

/** What a send's duplicate guard hashes: the bare thread id, so a thread id and its full urn are one recipient. */
function recipientOf(args: SendArgs): string {
  return args.thread !== undefined ? threadIdOf(args.thread) : (args.profileUrn ?? "");
}

export type { IdKind };
