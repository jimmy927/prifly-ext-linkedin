/** A whole extension over a fake Helper, a fake api, a temp store and a clock the test moves. */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SettingValues } from "@prifly/extension-api";
import { type Ctx, createCtx } from "../context";
import type { Conversation, Person } from "../extract";
import type { HelperStatus } from "../helper";
import { storeIn } from "../state";
import { type ConfirmScript, type EditScript, type FakeApi, fakeApi } from "./fake-api";
import { type FakeHelper, fakeHelper, type Route } from "./fake-helper";
import { type Clock, clock } from "./util";

export type ExtRig = {
  ctx: Ctx;
  fake: FakeApi;
  helper: FakeHelper;
  time: Clock;
  /** Calls a registered tool as session `fake-session`. */
  tool: (name: string, args?: Record<string, unknown>) => Promise<string>;
};

export function extRig(
  options: {
    confirm?: ConfirmScript;
    confirmEdit?: EditScript;
    status?: Partial<HelperStatus>;
    settings?: SettingValues;
    routes?: Route[];
  } = {},
): ExtRig {
  const helper = fakeHelper({
    ...(options.status === undefined ? {} : { status: options.status }),
    ...(options.routes === undefined ? {} : { routes: options.routes }),
  });
  const folder = mkdtempSync(join(tmpdir(), "linkedin-ext-"));
  const fake = fakeApi({
    helper: helper.api,
    folder,
    ...(options.confirm === undefined ? {} : { confirm: options.confirm }),
    ...(options.confirmEdit === undefined ? {} : { confirmEdit: options.confirmEdit }),
    ...(options.settings === undefined ? {} : { settings: options.settings }),
  });
  const time = clock();
  const ctx = createCtx(fake.api, storeIn(folder), { now: time.now });
  return { ctx, fake, helper, time, tool: (name, args = {}) => callTool(ctx, fake, name, args) };
}

async function callTool(
  ctx: Ctx,
  fake: FakeApi,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  if (fake.tools().length === 0) {
    const { makeTools } = await import("../tools");
    fake.api.tools?.register(makeTools(ctx));
  }
  return fake.callTool(name, args);
}

export function person(name: string, headline = ""): Person {
  const id = name.toLowerCase().replace(/\W+/g, "");
  return { name, headline, vanity: `ACoAA${id}`, urn: `urn:li:fsd_profile:ACoAA${id}` };
}

/** A conversation with one person; everything can be overridden. */
export function conv(threadId: string, over: Partial<Conversation> = {}): Conversation {
  return {
    urn: `urn:li:msg_conversation:(urn:li:fsd_profile:ACoAAme,${threadId})`,
    threadId,
    people: [person("Sofia Okafor", "Talent partner at Nordlys Systems")],
    unread: 0,
    lastAt: 0,
    lastFromMe: false,
    snippet: "Are you free for a short call next week?",
    inmail: false,
    ...over,
  };
}

/** Puts conversations into the cache, read just now. */
export function seed(rig: Pick<ExtRig, "ctx">, conversations: Conversation[]): void {
  rig.ctx.store.update("cache", (cache) => ({
    ...cache,
    fetchedAt: rig.ctx.now(),
    conversations,
  }));
}

/** Every tool, in the order `makeTools` registers them. */
export const TOOL_NAMES = [
  "linkedin_me",
  "linkedin_my_conversations",
  "linkedin_thread",
  "linkedin_send_message",
  "linkedin_search_people",
  "linkedin_profile",
  "linkedin_contact_info",
  "linkedin_connection_count",
  "linkedin_connections",
  "linkedin_invitations",
  "linkedin_send_invitation",
  "linkedin_notifications",
  "linkedin_feed",
  "linkedin_create_post",
  "linkedin_api",
];

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
