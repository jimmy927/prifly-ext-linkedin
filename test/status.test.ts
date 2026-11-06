import { expect, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { start } from "../runtime";
import { storeIn } from "../state";
import { statusLine } from "../status";
import { conv, extRig, seed } from "./ext-rig";
import { fakeApi } from "./fake-api";
import { DEAD_999, DEFAULT_ROUTES, fakeHelper, includes } from "./fake-helper";
import { clock } from "./util";

const COUNT = { data: { numConnections: 812 }, included: [] };
const routes = [
  { when: includes("relationships/connectionsSummary"), reply: { body: COUNT } },
  ...DEFAULT_ROUTES,
];

const DAY = 24 * 60 * 60_000;

test("the line says what is missing while the Helper is not connected", () => {
  expect(statusLine(extRig({ status: { state: "offline" } }).ctx)).toBe("prifly Helper offline");
  expect(statusLine(extRig({ status: { state: "needs-pairing" } }).ctx)).toBe(
    "prifly Helper needs pairing",
  );
});

test("connected but before any tool call: not checked yet, and no request was made", () => {
  const r = extRig({ routes });
  expect(statusLine(r.ctx)).toBe(
    "Not checked yet: asks LinkedIn only when a session uses a LinkedIn tool",
  );
  expect(r.helper.fetches).toHaveLength(0);
});

test("a tool call records the browser, the unread count and the time, and redraws the line", async () => {
  const r = extRig({ routes });
  await r.tool("linkedin_connection_count");
  await r.tool("linkedin_my_conversations");
  const unread = r.ctx.store.read("cache").conversations.filter((each) => each.unread > 0).length;
  const at = r.ctx.store.read("status").checkedAt;
  expect(at).toBe(r.time.now());
  const stamp = new Date(r.time.now());
  const hhmm = `${String(stamp.getHours()).padStart(2, "0")}:${String(stamp.getMinutes()).padStart(2, "0")}`;
  expect(r.fake.statuses.at(-1)).toBe(
    `Connected through Chrome 154 · 812 connections · ${unread} unread · checked ${hhmm}`,
  );
});

test("a seeded inbox and count show without any request", () => {
  const r = extRig({ routes });
  seed(r, [conv("t1", { unread: 2 })]);
  r.ctx.store.write("status", {
    connections: 5,
    connectionsAt: r.time.now(),
    checkedAt: r.time.now(),
    browser: "Chrome 154",
  });
  expect(statusLine(r.ctx)).toMatch(
    /^Connected through Chrome 154 · 5 connections · 1 unread · checked \d\d:\d\d$/,
  );
  expect(r.helper.fetches).toHaveLength(0);
});

test("signed out: a tool call that met the stop shows it, and the next linkedin_me clears it", async () => {
  const r = extRig({ routes });
  r.helper.queue(DEAD_999);
  await r.tool("linkedin_me");
  expect(r.fake.statuses.at(-1)).toBe("Signed out of LinkedIn: sign in in your browser");
  const seen = r.helper.fetches.length;
  // Time passing does not retry.
  r.time.advance(DAY);
  expect(statusLine(r.ctx)).toBe("Signed out of LinkedIn: sign in in your browser");
  expect(r.helper.fetches).toHaveLength(seen);
  await r.tool("linkedin_me");
  expect(r.ctx.client?.blocked()).toBeNull();
  expect(r.fake.statuses.at(-1)).toMatch(/^Connected through Chrome 154 .*checked \d\d:\d\d$/);
});

function activated(state: "connected" | "offline") {
  const helper = fakeHelper({ status: { state }, routes });
  const fake = fakeApi({
    helper: helper.api,
    folder: mkdtempSync(join(tmpdir(), "linkedin-status-")),
  });
  const time = clock();
  const running = start(fake.api, { now: time.now, store: storeIn(fake.api.folder) });
  return { helper, fake, time, running };
}

test("activate sends nothing to LinkedIn and sets no timer", async () => {
  const interval = spyOn(globalThis, "setInterval");
  const timeout = spyOn(globalThis, "setTimeout");
  try {
    const { helper, fake, running } = activated("connected");
    expect(interval).not.toHaveBeenCalled();
    expect(timeout).not.toHaveBeenCalled();
    expect(helper.fetches).toHaveLength(0);
    expect(fake.statuses.at(-1)).toBe(
      "Not checked yet: asks LinkedIn only when a session uses a LinkedIn tool",
    );
    running.dispose();
  } finally {
    interval.mockRestore();
    timeout.mockRestore();
  }
});

test("over days of fake time, and across Helper reconnects, nothing is fetched", async () => {
  const { helper, fake, time, running } = activated("connected");
  for (let day = 0; day < 3; day++) {
    time.advance(DAY);
    await Bun.sleep(0);
    helper.setStatus({ state: "offline" });
    helper.setStatus({ state: "connected", browser: "Chrome 154" });
  }
  expect(helper.fetches).toHaveLength(0);
  expect(fake.statuses.at(-1)).toBe(
    "Not checked yet: asks LinkedIn only when a session uses a LinkedIn tool",
  );
  running.dispose();
});
