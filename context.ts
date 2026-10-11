/**
 * What every part of the extension shares: the api, the Helper, the LinkedIn
 * client, the state store, the settings as the reader last set them and the
 * clock. One `Ctx` is made per activation, so a test can build its own over a
 * fake Helper and a clock it moves.
 */

import type { ExtensionApi } from "@prifly/extension-api";
import { LinkedIn } from "./client";
import { blockedFailure } from "./failure";
import { type HelperApi, type HelperState, helperOf } from "./helper";
import type { LimitSettings } from "./pace";
import type { StateStore } from "./state";

export type Settings = Required<LimitSettings> & {
  activeFrom: number;
  activeTo: number;
  pollMinutes: number;
};

export const SETTING_DEFAULTS: Settings = {
  activeFrom: 8,
  activeTo: 22,
  pollMinutes: 5,
  profileViewsPerDay: 10,
  searchesPerDay: 20,
};

/** What the poller and the recovery check remember between ticks. */
export type Runs = {
  lastPollAt: number;
  lastRecoverAt: number;
  poll: Promise<unknown> | null;
  recover: Promise<{ ok: boolean }> | null;
};

export type Ctx = {
  api: ExtensionApi;
  /** Null on a prifly that has no Helper. */
  helper: HelperApi | null;
  /** Null when `helper` is. */
  client: LinkedIn | null;
  store: StateStore;
  settings: () => Settings;
  now: () => number;
  runs: Runs;
  /** Whether the session was dead the last time the chips were drawn: one notice per death. */
  deadSeen: boolean;
};

function inRange(value: unknown, fallback: number, min: number, max: number): number {
  const given = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, given));
}

/** The settings, read each time: the api's values are current at every read. */
export function settingsOf(api: ExtensionApi): Settings {
  const given = api.settings ?? {};
  return {
    activeFrom: inRange(given["activeFrom"], SETTING_DEFAULTS.activeFrom, 0, 23),
    activeTo: inRange(given["activeTo"], SETTING_DEFAULTS.activeTo, 0, 24),
    pollMinutes: inRange(given["pollMinutes"], SETTING_DEFAULTS.pollMinutes, 5, 120),
    profileViewsPerDay: inRange(
      given["profileViewsPerDay"],
      SETTING_DEFAULTS.profileViewsPerDay,
      1,
      30,
    ),
    searchesPerDay: inRange(given["searchesPerDay"], SETTING_DEFAULTS.searchesPerDay, 1, 50),
  };
}

export function createCtx(
  api: ExtensionApi,
  store: StateStore,
  options: { now?: () => number } = {},
): Ctx {
  const helper = helperOf(api);
  const now = options.now ?? (() => Date.now());
  const settings = () => settingsOf(api);
  const client =
    helper === null
      ? null
      : new LinkedIn({
          helper,
          store,
          settings,
          now,
          log: (event, fields) =>
            api.log(event, fields as Record<string, string | number | boolean | null> | undefined),
        });
  const runs: Runs = { lastPollAt: 0, lastRecoverAt: 0, poll: null, recover: null };
  const deadSeen = client?.blocked()?.reason === "dead";
  return { api, helper, client, store, settings, now, runs, deadSeen };
}

export const LOGIN_URL = "https://www.linkedin.com/login";
export const MESSAGING_URL = "https://www.linkedin.com/messaging/";

/** The Helper's state; a prifly without a Helper counts as one that has none installed. */
export function helperState(ctx: Ctx): HelperState {
  return ctx.helper?.status().state ?? "not-installed";
}

/** What the reader is told for each state the Helper can be in without a connection. */
export const HELPER_LINES: Record<Exclude<HelperState, "connected">, string> = {
  "not-installed":
    "The prifly Helper is not installed: add it to your browser, then pair it in prifly's Settings → Browser Helper.",
  "needs-pairing":
    "The prifly Helper needs pairing: pair it with prifly in Settings → Browser Helper.",
  offline:
    "The prifly Helper is offline: open the browser it is installed in, signed in to LinkedIn.",
};

/**
 * Why nothing may go to LinkedIn now, as a line to show: the Helper is not
 * connected, or the session is dead or paused. Null when a call may go.
 */
export function notReady(ctx: Ctx): string | null {
  const state = helperState(ctx);
  if (state !== "connected") return HELPER_LINES[state];
  const blocked = ctx.client?.blocked() ?? null;
  return blocked === null ? null : blockedFailure(blocked, ctx.now()).message;
}
