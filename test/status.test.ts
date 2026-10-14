import { expect, test } from "bun:test";
import { refreshStatus, STATUS_EVERY_MS, statusLine } from "../status";
import { conv, extRig, seed } from "./ext-rig";
import { DEAD_999, DEFAULT_ROUTES, includes } from "./fake-helper";

const COUNT =
  '0:{"key":{"value":"totalConnectionsCount"},"value":{"$case":"intValue","intValue":812}}';
const routes = [
  { when: includes("invite-connect/connections"), reply: { body: COUNT } },
  ...DEFAULT_ROUTES,
];

test("the line says what is missing while the Helper is not connected", () => {
  expect(statusLine(extRig({ status: { state: "offline" } }).ctx)).toBe("prifly Helper offline");
  expect(statusLine(extRig({ status: { state: "needs-pairing" } }).ctx)).toBe(
    "prifly Helper needs pairing",
  );
});

test("connected: the browser, the connections and the unread conversations", async () => {
  const r = extRig({ routes });
  expect(statusLine(r.ctx)).toBe("Connected through Chrome 154");
  await refreshStatus(r.ctx);
  const unread = r.ctx.store.read("cache").conversations.filter((each) => each.unread > 0).length;
  expect(r.fake.statuses.at(-1)).toBe(
    `Connected through Chrome 154 · 812 connections · ${unread} unread`,
  );
});

test("LinkedIn is asked at most every 15 minutes", async () => {
  const r = extRig({ routes });
  await refreshStatus(r.ctx);
  const calls = r.helper.fetches.length;
  r.time.advance(STATUS_EVERY_MS - 1);
  await refreshStatus(r.ctx);
  expect(r.helper.fetches).toHaveLength(calls);
  r.time.advance(1);
  await refreshStatus(r.ctx);
  // The inbox again; the connection count only once a day.
  const later = r.helper.fetches.slice(calls).map((f) => f.request.url);
  expect(later.some((url) => url.includes("messengerConversations"))).toBe(true);
  expect(later.some((url) => url.includes("invite-connect"))).toBe(false);
});

test("a fresh inbox read by a tool is not read again for the line", async () => {
  const r = extRig({ routes });
  seed(r, [conv("t1", { unread: 2 })]);
  r.ctx.store.write("status", { connections: 5, connectionsAt: r.time.now() });
  await refreshStatus(r.ctx);
  expect(r.helper.fetches).toHaveLength(0);
  expect(r.fake.statuses.at(-1)).toBe("Connected through Chrome 154 · 5 connections · 1 unread");
});

test("signed out: the line says so, and its check is the one /me that may clear it", async () => {
  const r = extRig({ routes });
  r.helper.queue(DEAD_999);
  await r.ctx.client?.me();
  expect(statusLine(r.ctx)).toBe("Signed out of LinkedIn: sign in in your browser");
  await refreshStatus(r.ctx);
  expect(r.helper.fetches.at(-1)?.request.url).toBe("https://www.linkedin.com/voyager/api/me");
  expect(r.ctx.client?.blocked()).toBeNull();
});
