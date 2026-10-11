/** A whole extension over a fake Helper, a fake api, a temp store and a clock the test moves. */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SettingValues } from "@prifly/extension-api";
import { type Ctx, createCtx } from "../context";
import type { Conversation, Person } from "../extract";
import type { HelperStatus } from "../helper";
import { storeIn } from "../state";
import { type DialogScript, type FakeApi, fakeApi } from "./fake-api";
import { type FakeHelper, fakeHelper } from "./fake-helper";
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
    dialog?: DialogScript;
    status?: Partial<HelperStatus>;
    settings?: SettingValues;
    tools?: boolean;
  } = {},
): ExtRig {
  const helper = fakeHelper(options.status === undefined ? {} : { status: options.status });
  const folder = mkdtempSync(join(tmpdir(), "linkedin-ext-"));
  const fake = fakeApi({
    helper: helper.api,
    folder,
    ...(options.dialog === undefined ? {} : { dialog: options.dialog }),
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

/** Puts conversations into the board's cache, read just now. */
export function seed(rig: Pick<ExtRig, "ctx">, conversations: Conversation[]): void {
  rig.ctx.store.update("cache", (cache) => ({
    ...cache,
    fetchedAt: rig.ctx.now(),
    conversations,
  }));
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
