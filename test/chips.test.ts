import { expect, test } from "bun:test";
import type { LaunchBoard, LaunchChoice } from "@prifly/extension-api";
import * as board from "../board";
import { refresh, statusChip } from "../chips";
import { createCtx } from "../context";
import { start } from "../runtime";
import { storeIn } from "../state";
import { conv, extRig, seed } from "./ext-rig";
import { fakeApi } from "./fake-api";
import { DEAD_999 } from "./fake-helper";

type Rig = ReturnType<typeof extRig>;

/** Every `show` call so far, and there is at least one, left the status bar empty. */
function expectStatusBarEmpty(r: Rig): void {
  expect(r.fake.shown.length).toBeGreaterThan(0);
  for (const shown of r.fake.shown) expect(shown.statusBar).toEqual([]);
}

/** What the board says about the Helper: its rows' titles and details. */
function boardLines(r: Rig): string[] {
  const answer = board.choices(r.ctx, "");
  const rows: LaunchChoice[] = Array.isArray(answer)
    ? answer
    : ((answer as LaunchBoard).actions ?? []);
  return rows.flatMap((row) => [row.title, row.detail ?? ""]);
}

test("connected: “LinkedIn · N unread”, N counting conversations with something unread", () => {
  const r = extRig();
  expect(statusChip(r.ctx)).toMatchObject({ label: "LinkedIn · 0 unread", tone: "muted" });
  seed(r, [conv("a", { unread: 3 }), conv("b", { unread: 1 }), conv("c")]);
  expect(statusChip(r.ctx)).toMatchObject({ label: "LinkedIn · 2 unread", tone: "info" });
});

test("the status bar is empty in every state, and the board says the Helper's state instead", async () => {
  const r = extRig();
  seed(r, [conv("a", { unread: 1 })]);
  const states: [() => void, string][] = [
    [() => {}, "prifly Helper connected"],
    [() => r.helper.setStatus({ state: "offline" }), "The prifly Helper is offline"],
    [() => r.helper.setStatus({ state: "needs-pairing" }), "The prifly Helper needs pairing"],
    [() => r.helper.setStatus({ state: "not-installed" }), "The prifly Helper is not installed"],
  ];
  for (const [enter, said] of states) {
    enter();
    refresh(r.ctx);
    expect(boardLines(r).join("\n")).toContain(said);
  }
  r.helper.setStatus({ state: "connected" });
  r.helper.queue(DEAD_999);
  await r.tool("linkedin_me");
  refresh(r.ctx);
  expect(boardLines(r).join("\n")).toContain("Sign in to LinkedIn in your browser");
  expectStatusBarEmpty(r);
});

test("the chip's text per state is kept for the board", () => {
  const r = extRig();
  const seen: string[] = [statusChip(r.ctx).label];
  for (const state of ["offline", "needs-pairing", "not-installed", "connected"] as const) {
    r.helper.setStatus({ state });
    seen.push(statusChip(r.ctx).label);
  }
  expect(seen).toEqual([
    "LinkedIn · 0 unread",
    "LinkedIn: Helper offline",
    "LinkedIn: Helper needs pairing",
    "LinkedIn: Helper not installed",
    "LinkedIn · 0 unread",
  ]);
});

test("a prifly with no Helper says it is not installed", () => {
  const fake = fakeApi();
  const ctx = createCtx(fake.api, storeIn(fake.api.folder));
  expect(statusChip(ctx).label).toBe("LinkedIn: Helper not installed");
});

test("activate's wiring redraws when the Helper's status changes", () => {
  const r = extRig();
  const running = start(r.fake.api, { store: r.ctx.store, now: r.time.now });
  try {
    expect(boardLines(r)).toContain("prifly Helper connected");
    const before = r.fake.shown.length;
    r.helper.setStatus({ state: "offline" });
    expect(r.fake.shown.length).toBeGreaterThan(before);
    expect(boardLines(r).join("\n")).toContain("offline");
    const second = r.fake.shown.length;
    r.helper.setStatus({ state: "needs-pairing" });
    expect(r.fake.shown.length).toBeGreaterThan(second);
    expect(boardLines(r).join("\n")).toContain("needs pairing");
    expectStatusBarEmpty(r);
  } finally {
    running.dispose();
  }
  // Disposed: a status change no longer draws anything.
  const drawn = r.fake.shown.length;
  r.helper.setStatus({ state: "connected" });
  expect(r.fake.shown).toHaveLength(drawn);
});

test("a dead session turns the board into the sign-in line with the login address, and tells the reader once", async () => {
  const r = extRig();
  r.helper.queue(DEAD_999);
  await r.tool("linkedin_me");
  expect(statusChip(r.ctx)).toMatchObject({
    label: "Sign in to LinkedIn in your browser",
    tone: "warning",
    url: "https://www.linkedin.com/login",
  });
  expect(boardLines(r)[0]).toBe("Sign in to LinkedIn in your browser");
  expectStatusBarEmpty(r);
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
  expect(boardLines(r)[0]).toBe("Sign in to LinkedIn in your browser");
  expectStatusBarEmpty(r);
});

test("signing in again brings the unread count back, and a new death is announced again", async () => {
  const r = extRig();
  seed(r, [conv("a", { unread: 1 })]);
  r.helper.queue(DEAD_999);
  await r.tool("linkedin_me");
  expect(r.fake.notices).toHaveLength(1);
  await (await import("../poller")).recoverNow(r.ctx);
  expect(boardLines(r)).toContain("prifly Helper connected");
  expect(boardLines(r).join("\n")).toContain("1 unread");
  expectStatusBarEmpty(r);
  r.helper.queue(DEAD_999);
  await r.tool("linkedin_me");
  expect(r.fake.notices).toHaveLength(2);
});

test("a Helper that is away outranks a dead session on the board", async () => {
  const r = extRig();
  r.helper.queue(DEAD_999);
  await r.tool("linkedin_me");
  r.helper.setStatus({ state: "offline" });
  refresh(r.ctx);
  expect(boardLines(r).join("\n")).toContain("The prifly Helper is offline");
  expectStatusBarEmpty(r);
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
