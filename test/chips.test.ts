import { expect, test } from "bun:test";
import type { Decoration } from "@prifly/extension-api";
import { refresh, statusChip } from "../chips";
import { createCtx } from "../context";
import { start } from "../runtime";
import { storeIn } from "../state";
import { conv, extRig, seed } from "./ext-rig";
import { fakeApi } from "./fake-api";
import { DEAD_999 } from "./fake-helper";

const lastStatus = (r: ReturnType<typeof extRig>): Decoration[] =>
  r.fake.shown.at(-1)?.statusBar ?? [];

test("connected: “LinkedIn · N unread”, N counting conversations with something unread", () => {
  const r = extRig();
  expect(statusChip(r.ctx)).toMatchObject({ label: "LinkedIn · 0 unread", tone: "muted" });
  seed(r, [conv("a", { unread: 3 }), conv("b", { unread: 1 }), conv("c")]);
  expect(statusChip(r.ctx)).toMatchObject({ label: "LinkedIn · 2 unread", tone: "info" });
});

test("the text follows the Helper's status, and the chip is always the one item with the same key", () => {
  const r = extRig();
  const seen: [string, string][] = [];
  const draw = () => {
    refresh(r.ctx);
    expect(lastStatus(r)).toHaveLength(1);
    seen.push([lastStatus(r)[0]?.key ?? "", lastStatus(r)[0]?.label ?? ""]);
  };
  draw();
  r.helper.setStatus({ state: "offline" });
  draw();
  r.helper.setStatus({ state: "needs-pairing" });
  draw();
  r.helper.setStatus({ state: "not-installed" });
  draw();
  r.helper.setStatus({ state: "connected" });
  draw();
  expect(seen).toEqual([
    ["status", "LinkedIn · 0 unread"],
    ["status", "LinkedIn: Helper offline"],
    ["status", "LinkedIn: Helper needs pairing"],
    ["status", "LinkedIn: Helper not installed"],
    ["status", "LinkedIn · 0 unread"],
  ]);
});

test("a prifly with no Helper says it is not installed", () => {
  const fake = fakeApi();
  const ctx = createCtx(fake.api, storeIn(fake.api.folder));
  expect(statusChip(ctx).label).toBe("LinkedIn: Helper not installed");
});

test("activate's wiring redraws the chip when the Helper's status changes", () => {
  const r = extRig();
  const running = start(r.fake.api, { store: r.ctx.store, now: r.time.now });
  try {
    expect(lastStatus(r)[0]?.label).toBe("LinkedIn · 0 unread");
    r.helper.setStatus({ state: "offline" });
    expect(lastStatus(r)[0]?.label).toBe("LinkedIn: Helper offline");
    r.helper.setStatus({ state: "needs-pairing" });
    expect(lastStatus(r)[0]?.label).toBe("LinkedIn: Helper needs pairing");
  } finally {
    running.dispose();
  }
  // Disposed: a status change no longer draws anything.
  const drawn = r.fake.shown.length;
  r.helper.setStatus({ state: "connected" });
  expect(r.fake.shown).toHaveLength(drawn);
});

test("a dead session turns the chip into the sign-in line with the login address, and tells the reader once", async () => {
  const r = extRig();
  r.helper.queue(DEAD_999);
  await r.tool("linkedin_me");
  expect(lastStatus(r)[0]).toMatchObject({
    key: "status",
    label: "Sign in to LinkedIn in your browser",
    tone: "warning",
    url: "https://www.linkedin.com/login",
  });
  expect(r.fake.notices).toHaveLength(1);
  expect(r.fake.notices[0]).toMatchObject({ tone: "warning" });
  expect(r.fake.notices[0]?.text).toContain("Sign in to LinkedIn in your browser");

  // Drawn again, and by another tool call: still one notice.
  await r.tool("linkedin_my_conversations");
  refresh(r.ctx);
  expect(r.fake.notices).toHaveLength(1);
});

test("a session that was already dead when the extension started is not announced again", () => {
  const r = extRig();
  r.ctx.store.write("session", { dead: { at: r.time.now(), status: 999 } });
  const fresh = createCtx(r.fake.api, r.ctx.store, { now: r.time.now });
  refresh(fresh);
  expect(r.fake.notices).toHaveLength(0);
  expect(lastStatus(r)[0]?.label).toBe("Sign in to LinkedIn in your browser");
});

test("signing in again brings the unread count back, and a new death is announced again", async () => {
  const r = extRig();
  seed(r, [conv("a", { unread: 1 })]);
  r.helper.queue(DEAD_999);
  await r.tool("linkedin_me");
  expect(r.fake.notices).toHaveLength(1);
  await (await import("../poller")).recoverNow(r.ctx);
  expect(lastStatus(r)[0]?.label).toBe("LinkedIn · 1 unread");
  r.helper.queue(DEAD_999);
  await r.tool("linkedin_me");
  expect(r.fake.notices).toHaveLength(2);
});

test("a Helper that is away outranks a dead session in the chip", async () => {
  const r = extRig();
  r.helper.queue(DEAD_999);
  await r.tool("linkedin_me");
  r.helper.setStatus({ state: "offline" });
  refresh(r.ctx);
  expect(lastStatus(r)[0]?.label).toBe("LinkedIn: Helper offline");
});

test("the board's launcher glows while there is something unread", () => {
  const r = extRig();
  seed(r, [conv("a", { unread: 1 })]);
  refresh(r.ctx);
  expect(r.fake.flags.get("conversation")).toMatchObject({ tone: "info" });
  seed(r, [conv("a")]);
  refresh(r.ctx);
  expect(r.fake.flags.get("conversation")).toBeNull();
});
