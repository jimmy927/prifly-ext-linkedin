import { expect, test } from "bun:test";
import type { LaunchBoard, LaunchChoice } from "@prifly/extension-api";
import * as board from "../board";
import type { Conversation } from "../extract";
import { companyOf, titleOf } from "../format";
import { conv, DAY, extRig, HOUR, person, seed } from "./ext-rig";
import { DEAD_999, UNKNOWN } from "./fake-helper";

const THREAD = "2-FakeBlob0001AAAAAAAAAAAAAAAAAAAAAAAA";

/** One conversation for each column, and a few edge cases, relative to the rig's clock. */
function inbox(now: number): Conversation[] {
  return [
    conv("unread-new", {
      unread: 2,
      lastAt: now - HOUR,
      people: [person("Ada Berg", "Designer at Fjord Works")],
    }),
    conv("unread-inmail", {
      unread: 1,
      inmail: true,
      lastAt: now - 2 * HOUR,
      people: [person("Bo Falk", "Recruiter at Nordlys")],
    }),
    conv("your", {
      lastAt: now - 2 * DAY,
      snippet: "Could you send the link?",
      people: [person("Cy Dahl", "Engineer | Kestrel Labs")],
    }),
    conv("their", {
      lastAt: now - 3 * DAY,
      lastFromMe: true,
      snippet: "On my way",
      people: [person("Di Wiik", "Freelance copywriter")],
    }),
    conv("older", { lastAt: now - 20 * DAY, snippet: "Thanks!" }),
    conv("older-mine", { lastAt: now - 30 * DAY, lastFromMe: true }),
    conv("unread-old", { unread: 3, lastAt: now - 40 * DAY }),
  ];
}

const asBoard = (answer: LaunchChoice[] | LaunchBoard): LaunchBoard => {
  if (Array.isArray(answer)) throw new Error("expected a board, got a list");
  return answer;
};

const group = (answer: LaunchBoard, key: string) =>
  answer.items.find((item) => item.key === key)?.group;

test("the board has the four columns, in order", () => {
  const r = extRig();
  seed(r, inbox(r.time.now()));
  expect(asBoard(board.choices(r.ctx, "")).columns).toEqual([
    { id: "unread", name: "Unread" },
    { id: "your", name: "Your turn" },
    { id: "their", name: "Their turn" },
    { id: "older", name: "Older" },
  ]);
});

test("each conversation lands in its column: unread wins, then 14 quiet days, then whose turn", () => {
  const r = extRig();
  seed(r, inbox(r.time.now()));
  const answer = asBoard(board.choices(r.ctx, ""));
  expect(group(answer, "unread-new")).toBe("unread");
  expect(group(answer, "unread-inmail")).toBe("unread");
  expect(group(answer, "unread-old")).toBe("unread");
  expect(group(answer, "your")).toBe("your");
  expect(group(answer, "their")).toBe("their");
  expect(group(answer, "older")).toBe("older");
  expect(group(answer, "older-mine")).toBe("older");
});

test("the board is answered from the cache: no fetch, however often it is asked", () => {
  const r = extRig();
  seed(r, inbox(r.time.now()));
  for (const query of ["", "a", "ad", "ada"]) board.choices(r.ctx, query);
  expect(r.helper.fetches).toHaveLength(0);
});

test("a card is “Name · company” with “sender: snippet · age”, blue when unread, purple for InMail", () => {
  const r = extRig();
  seed(r, inbox(r.time.now()));
  const answer = asBoard(board.choices(r.ctx, ""));
  const byKey = (key: string) => answer.items.find((item) => item.key === key);
  expect(byKey("unread-new")).toMatchObject({
    title: "Ada Berg · Fjord Works",
    detail: "Ada: Are you free for a short call next week? · 1 h ago",
    stripes: ["blue"],
    people: ["Ada Berg"],
    url: "https://www.linkedin.com/messaging/thread/unread-new/",
  });
  expect(byKey("unread-inmail")).toMatchObject({
    title: "Bo Falk · Nordlys",
    stripes: ["blue", "purple"],
  });
  expect(byKey("their")).toMatchObject({
    title: "Di Wiik",
    detail: "You: On my way · 3 d ago",
    stripes: [],
  });
  expect(byKey("your")?.title).toBe("Cy Dahl · Kestrel Labs");
});

test("the company is the end of the headline", () => {
  expect(companyOf("Product designer at Fjord Works")).toBe("Fjord Works");
  expect(companyOf("Backend engineer | Kestrel Labs")).toBe("Kestrel Labs");
  expect(companyOf("CTO @ Tallbo")).toBe("Tallbo");
  expect(companyOf("Freelance copywriter")).toBe("");
  expect(titleOf("Di Wiik", "Freelance copywriter")).toBe("Di Wiik");
});

test("the message count of a thread that was read is the card's comments", async () => {
  const r = extRig();
  seed(r, [conv(THREAD, { lastAt: r.time.now() - HOUR })]);
  expect(asBoard(board.choices(r.ctx, "")).items[0]?.badges).toBeUndefined();
  await board.open(r.ctx, THREAD);
  expect(asBoard(board.choices(r.ctx, "")).items[0]?.badges).toEqual({ comments: 20 });
});

test("the filter matches name, headline and snippet, and keeps the columns", () => {
  const r = extRig();
  seed(r, inbox(r.time.now()));
  const keys = (query: string) =>
    asBoard(board.choices(r.ctx, query)).items.map((item) => item.key);
  expect(keys("ada")).toEqual(["unread-new"]);
  expect(keys("kestrel")).toEqual(["your"]);
  expect(keys("send the link")).toEqual(["your"]);
  expect(keys("nobody")).toEqual([]);
  expect(asBoard(board.choices(r.ctx, "nobody")).columns).toHaveLength(4);
});

test("the board's own actions", () => {
  const r = extRig();
  seed(r, []);
  expect(asBoard(board.choices(r.ctx, "")).actions?.map((row) => row.title)).toEqual([
    "prifly Helper connected",
    "Check for new messages now",
    "Open LinkedIn messaging in the browser",
  ]);
});

test("the board says the Helper is connected with the unread count, and check-now checks", async () => {
  const r = extRig();
  seed(r, [conv("a", { unread: 2 }), conv("b")]);
  const actions = asBoard(board.choices(r.ctx, "")).actions ?? [];
  expect(actions[0]).toMatchObject({
    title: "prifly Helper connected",
    detail: "1 unread · 2 conversations in the last read",
    tone: "info",
  });
  const check = actions.find((row) => row.title === "Check for new messages now");
  const before = r.helper.voyager().length;
  const done = await board.launch(r.ctx, check?.key ?? "", "");
  expect(done.prompt).toBe("");
  expect(done.message).toMatch(/^Checked \d+ conversations; \d+ unread\.$/);
  expect(
    r.helper
      .voyager()
      .slice(before)
      .some((f) => f.request.url.includes("queryId=messengerConversations")),
  ).toBe(true);
});

test("each Helper state is on the board: not installed, needs pairing, offline, connected, signed out", async () => {
  const said: Record<string, string> = {};
  for (const state of ["not-installed", "needs-pairing", "offline"] as const) {
    const r = extRig({ status: { state } });
    const rows = board.choices(r.ctx, "") as LaunchChoice[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tone).toBe("warning");
    said[state] = rows[0]?.detail ?? "";
  }
  expect(said["not-installed"]).toContain("not installed");
  expect(said["needs-pairing"]).toContain("needs pairing");
  expect(said["offline"]).toContain("offline");

  const connected = extRig();
  seed(connected, []);
  expect(asBoard(board.choices(connected.ctx, "")).actions?.[0]?.title).toBe(
    "prifly Helper connected",
  );

  const dead = extRig();
  dead.helper.queue(DEAD_999);
  await dead.tool("linkedin_me");
  expect((board.choices(dead.ctx, "") as LaunchChoice[])[0]?.title).toBe(
    "Sign in to LinkedIn in your browser",
  );
});

test("a thread that already became a session says so, and asks before another", () => {
  const r = extRig();
  seed(r, inbox(r.time.now()));
  r.fake.sessions.push({ id: "s1", title: "li-ada-berg", cwd: "/x", state: "running" });
  r.ctx.store.write("sessions", { "unread-new": "s1", your: "gone" });
  const answer = asBoard(board.choices(r.ctx, ""));
  const started = answer.items.find((item) => item.key === "unread-new");
  expect(started).toMatchObject({ started: true, detail: "Already a session: “li-ada-berg”" });
  expect(started?.input?.placeholder).toBe("again");
  // A session prifly no longer knows does not mark its card.
  expect(answer.items.find((item) => item.key === "your")?.started).toBeUndefined();
});

test("without a connected Helper the board is a plain list with one row to set it up", () => {
  for (const state of ["offline", "needs-pairing", "not-installed"] as const) {
    const r = extRig({ status: { state } });
    seed(r, inbox(r.time.now()));
    const answer = board.choices(r.ctx, "");
    expect(Array.isArray(answer)).toBe(true);
    expect((answer as LaunchChoice[]).map((row) => row.title)).toEqual([
      "Set up the prifly Helper",
    ]);
  }
});

test("with a dead session the board is a list with the sign-in row, which checks once and lists again", async () => {
  const r = extRig();
  seed(r, inbox(r.time.now()));
  r.helper.queue(DEAD_999);
  await r.tool("linkedin_me");
  const list = board.choices(r.ctx, "") as LaunchChoice[];
  expect(list.map((row) => row.title)).toEqual(["Sign in to LinkedIn in your browser"]);

  // Still signed out: one /me goes out, the session stays dead and the list stays.
  r.helper.queue(DEAD_999);
  const before = r.helper.voyager().length;
  const still = await board.launch(r.ctx, list[0]?.key ?? "", "");
  expect(still).toMatchObject({ prompt: "" });
  expect(still.message).toContain("Still signed out");
  expect(r.helper.voyager().length - before).toBe(1);
  expect(Array.isArray(board.choices(r.ctx, ""))).toBe(true);

  // Signed in again: the same row brings the board back.
  const back = await board.launch(r.ctx, list[0]?.key ?? "", "");
  expect(back.message).toBe("Signed in again: LinkedIn is back.");
  expect(Array.isArray(board.choices(r.ctx, ""))).toBe(false);
});

test("the launch prompt is the thread, the person and the address, and ends by sending only through the tool", async () => {
  const r = extRig();
  seed(r, [
    conv(THREAD, {
      lastAt: r.time.now() - HOUR,
      people: [person("Sofia Okafor", "Talent partner at Nordlys Systems")],
    }),
  ]);
  const launch = await board.launch(r.ctx, THREAD, "");
  expect(launch.name).toBe("li-sofia-okafor");
  expect(launch.cwd).toBeUndefined();
  const prompt = launch.prompt;
  expect(prompt).toContain("conversation with Sofia Okafor");
  expect(prompt).toContain(
    "- Sofia Okafor, Talent partner at Nordlys Systems — https://www.linkedin.com/in/ACoAAsofiaokafor/",
  );
  expect(prompt).toContain(`Thread: https://www.linkedin.com/messaging/thread/${THREAD}/`);
  expect(prompt).toContain("(20 messages)");
  expect(prompt).toContain("**Sofia Lindqvist (you)** · 2025-01-08");
  expect(prompt).toContain("Are you free for a short call next week?");
  expect(prompt).toEndWith(
    "Reply only through linkedin_send_message; it shows the reader the draft.",
  );
  // Only the messages were fetched: no profile call.
  expect(r.helper.voyager().some((f) => f.request.url.includes("IdentityDashProfiles"))).toBe(
    false,
  );
});

test("a thread that is already a session is not started twice by a plain pick", async () => {
  const r = extRig();
  seed(r, [conv(THREAD, { lastAt: r.time.now() - HOUR })]);
  r.fake.sessions.push({ id: "s1", title: "li-sofia-okafor", cwd: "/x", state: "running" });
  r.ctx.store.write("sessions", { [THREAD]: "s1" });
  const plain = await board.launch(r.ctx, THREAD, "");
  expect(plain.prompt).toBe("");
  expect(plain.message).toContain("already a session");
  const again = await board.launch(r.ctx, THREAD, "again", { again: false });
  expect(again.prompt).toContain("Reply only through linkedin_send_message");
});

test("open gives the person and the messages as notes, oldest first", async () => {
  const r = extRig();
  seed(r, [conv(THREAD, { lastAt: r.time.now() - HOUR })]);
  const item = await board.open(r.ctx, THREAD);
  expect(item).toMatchObject({
    title: "Sofia Okafor · Nordlys Systems",
    column: "your",
    columnName: "Your turn",
    people: ["Sofia Okafor"],
  });
  expect(item.notes).toHaveLength(20);
  expect(item.notes?.[1]).toMatchObject({
    by: "Sofia Lindqvist (you)",
    text: "Are you free for a short call next week?",
  });
});

test("launched records the thread's session and the chip reads “LinkedIn: Name · N new”", async () => {
  const r = extRig();
  seed(r, [conv(THREAD, { lastAt: r.time.now() - HOUR })]);
  await board.launch(r.ctx, THREAD, "");
  r.fake.sessions.push({ id: "s1", title: "li-sofia-okafor", cwd: "/x", state: "running" });
  board.launched(r.ctx, THREAD, "s1");
  expect(r.ctx.store.read("sessions")).toEqual({ [THREAD]: "s1" });
  const chip = r.fake.shown.at(-1)?.bySession["s1"]?.[0];
  expect(chip).toMatchObject({ key: THREAD, label: "LinkedIn: Sofia Okafor · 0 new" });
  expect(chip?.actions?.map((a) => [a.label, a.disabled ?? false])).toEqual([
    ["Open thread in the browser", false],
    ["Bring new messages into this session", true],
  ]);
});

test("new messages count on the chip, and reach the session only when the reader picks the action", async () => {
  const r = extRig();
  seed(r, [conv(THREAD, { lastAt: r.time.now() - HOUR })]);
  await board.launch(r.ctx, THREAD, "");
  r.fake.sessions.push({ id: "s1", title: "li-sofia-okafor", cwd: "/x", state: "running" });
  board.launched(r.ctx, THREAD, "s1");

  // Two messages from them arrive; the Helper cannot refresh the thread, so the cached ones are used.
  r.ctx.store.update("threads", (all) => {
    const entry = all[THREAD];
    if (entry === undefined) throw new Error("thread was not cached");
    const at = r.time.now() - 5 * 60_000;
    const messages = [
      ...entry.messages,
      { from: "Sofia Okafor", fromMe: false, at, text: "Quick follow-up" },
      { from: "Sofia Okafor", fromMe: false, at: at + 1000, text: "Are you there?" },
    ];
    return { ...all, [THREAD]: { ...entry, messages } };
  });
  const { refresh } = await import("../chips");
  refresh(r.ctx);
  const chip = r.fake.shown.at(-1)?.bySession["s1"]?.[0];
  expect(chip?.label).toBe("LinkedIn: Sofia Okafor · 2 new");
  expect(chip?.actions?.[1]?.disabled).toBe(false);
  expect(r.fake.prompts).toEqual([]);

  r.helper.queue(UNKNOWN);
  const said = await board.action(r.ctx, THREAD, "bring-new");
  expect(said).toBe("Brought 2 new messages into the session.");
  expect(r.fake.prompts).toHaveLength(1);
  expect(r.fake.prompts[0]?.sessionId).toBe("s1");
  expect(r.fake.prompts[0]?.text).toContain("2 new LinkedIn messages");
  expect(r.fake.prompts[0]?.text).toContain("Sofia Okafor: Quick follow-up");
  expect(r.fake.shown.at(-1)?.bySession["s1"]?.[0]?.label).toBe("LinkedIn: Sofia Okafor · 0 new");
  expect(await board.action(r.ctx, THREAD, "bring-new")).toBe("Nothing new in that thread.");
});

test("“Open thread in the browser” opens the thread's address through the Helper", async () => {
  const r = extRig();
  expect(await board.action(r.ctx, THREAD, "open-thread")).toBe(
    "Opened the thread in your browser.",
  );
  expect(r.helper.tabs).toEqual([
    {
      url: `https://www.linkedin.com/messaging/thread/${THREAD}/`,
      options: { match: "exact", active: true, site: "linkedin" },
    },
  ]);
});
