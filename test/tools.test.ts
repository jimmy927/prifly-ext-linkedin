import { expect, test } from "bun:test";
import { SIGNED_OUT } from "../failure";
import { conv, DAY, extRig, MINUTE, seed, TOOL_NAMES } from "./ext-rig";
import { DEAD_999, UNKNOWN } from "./fake-helper";
import { freshIds } from "./util";

const THREAD = "2-FakeBlob0001AAAAAAAAAAAAAAAAAAAAAAAA";

const ARGS: Record<string, Record<string, unknown>> = {
  linkedin_thread: { thread: THREAD },
  linkedin_send_message: { thread: THREAD, text: "Hello" },
  linkedin_search_people: { keywords: "designer" },
  linkedin_profile: { url: "https://www.linkedin.com/in/someone/" },
  linkedin_contact_info: { url: "https://www.linkedin.com/in/someone/" },
  linkedin_send_invitation: { profileUrl: "https://www.linkedin.com/in/someone/" },
  linkedin_create_post: { text: "Hello" },
  linkedin_api: { path: "/voyager/api/me" },
};

test("every tool is registered by activate's list", async () => {
  const r = extRig();
  await r.tool("linkedin_me");
  expect(r.fake.tools().map((tool) => tool.name)).toEqual(TOOL_NAMES);
});

test("linkedin_me says who is signed in, with the profile address", async () => {
  const r = extRig();
  expect(await r.tool("linkedin_me")).toBe(
    "Signed in to LinkedIn as Sofia Lindqvist — Product designer at Fjord Works.\nProfile: https://www.linkedin.com/in/sofia-lindqvist-demo/\nSession: alive.",
  );
});

test("linkedin_my_conversations lists thread ids, people, last message, age and flags", async () => {
  const r = extRig();
  const out = await r.tool("linkedin_my_conversations", { limit: 2 });
  const [head, first, second, ...rest] = out.split("\n");
  expect(head).toBe("2 conversations (all), newest first. Read one with linkedin_thread.");
  expect(first).toStartWith(`- thread ${THREAD} | Sofia Okafor 0017 (Talent partner, Nordlys`);
  expect(first).toContain("You: “That sounds good to me.”");
  expect(second).toContain("| InMail");
  expect(rest).toEqual([]);
});

test("linkedin_my_conversations answers from the cache while it is fresh, and asks again when it is old", async () => {
  const r = extRig();
  seed(r, [
    conv("t1", { unread: 2, lastAt: r.time.now() - 3 * 60_000 }),
    conv("t2", { lastFromMe: true }),
  ]);
  const fresh = await r.tool("linkedin_my_conversations", { filter: "unread" });
  expect(fresh).toContain("- thread t1 | Sofia Okafor (Talent partner at Nordlys Systems)");
  expect(fresh).toContain("UNREAD 2");
  expect(fresh).not.toContain("t2");
  expect(r.helper.fetches).toHaveLength(0);

  r.time.advance(6 * MINUTE);
  await r.tool("linkedin_my_conversations", {});
  expect(r.helper.voyager().some((f) => f.request.url.includes("messengerConversations"))).toBe(
    true,
  );
});

test("linkedin_thread is Markdown, oldest first, and says how to get older messages", async () => {
  const r = extRig();
  const out = await r.tool("linkedin_thread", { thread: THREAD });
  expect(out).toStartWith("# LinkedIn conversation");
  expect(out).toContain("**Sofia Lindqvist (you)** · 2025-01-08");
  expect(out).toContain("Are you free for a short call next week?");
  expect(out.indexOf("2025-01-02")).toBeLessThan(out.indexOf("2025-02-07"));
  expect(out).toContain("Older messages exist: call again with before=1735832851646");
});

test("linkedin_search_people numbers people with headline, place and address", async () => {
  const r = extRig();
  freshIds(r.ctx.store);
  const out = await r.tool("linkedin_search_people", { keywords: "designer" });
  expect(out.split("\n")[0]).toBe("People for “designer”:");
  expect(out).toContain(
    "1. Elin Sjöberg — Staff engineer at Kestrel Labs — Gothenburg, Sweden — https://www.linkedin.com/in/elin-sjoberg-demo/",
  );
});

test("linkedin_profile is a card, and a second ask within 7 days costs nothing", async () => {
  const r = extRig();
  freshIds(r.ctx.store);
  const url = "https://www.linkedin.com/in/elin-sjoberg-demo/";
  const first = await r.tool("linkedin_profile", { url });
  expect(first).toStartWith("# Elin Sjöberg\nStaff engineer at Kestrel Labs\nGothenburg, Sweden");
  expect(first).toContain("## About");
  expect(first).toContain("## Experience\n- Staff engineer, Kestrel Labs");
  const asked = r.helper.fetches.length;
  expect(await r.tool("linkedin_profile", { url })).toBe(first);
  expect(r.helper.fetches).toHaveLength(asked);
  expect(r.ctx.store.read("ledger").counts.profile).toBe(1);

  r.time.advance(8 * DAY);
  await r.tool("linkedin_profile", { url });
  expect(r.helper.fetches.length).toBeGreaterThan(asked);
});

test("linkedin_contact_info reads the same profile call, and says when nothing is shared", async () => {
  const r = extRig();
  freshIds(r.ctx.store);
  const url = "https://www.linkedin.com/in/elin-sjoberg-demo/";
  expect(await r.tool("linkedin_contact_info", { url })).toBe(
    "# Contact info of Elin Sjöberg\nhttps://www.linkedin.com/in/elin-sjoberg-demo/\nElin Sjöberg shares no email, phone or website with you.",
  );
  const asked = r.helper.fetches.length;
  await r.tool("linkedin_profile", { url });
  expect(r.helper.fetches).toHaveLength(asked);
});

test("every tool refuses with a line while the Helper is not connected, and calls nothing", async () => {
  for (const [state, line] of [
    ["offline", "The prifly Helper is offline"],
    ["needs-pairing", "The prifly Helper needs pairing"],
    ["not-installed", "The prifly Helper is not installed"],
  ] as const) {
    const r = extRig({ status: { state } });
    for (const name of TOOL_NAMES) {
      expect(await r.tool(name, ARGS[name] ?? {})).toContain(line);
    }
    expect(r.helper.fetches).toHaveLength(0);
    expect(r.fake.confirms).toHaveLength(0);
  }
});

test("after a 401, 403 or 999 every tool stops and says to ask the reader to sign in", async () => {
  const r = extRig();
  r.helper.queue(DEAD_999);
  expect(await r.tool("linkedin_my_conversations")).toBe(SIGNED_OUT);
  expect(SIGNED_OUT).toContain("Ask the reader to sign in to LinkedIn in their browser");
  const calls = r.helper.fetches.length;
  for (const name of TOOL_NAMES.filter((each) => each !== "linkedin_me")) {
    expect(await r.tool(name, ARGS[name] ?? {})).toBe(SIGNED_OUT);
  }
  expect(r.helper.fetches).toHaveLength(calls);
  expect(r.fake.confirms).toHaveLength(0);
});

test("linkedin_me after the reader signed in again clears the stop; refused again, it stays", async () => {
  const r = extRig();
  r.helper.queue(DEAD_999, 2);
  await r.tool("linkedin_my_conversations");
  expect(await r.tool("linkedin_me")).toBe(SIGNED_OUT);
  expect(r.ctx.client?.blocked()).toMatchObject({ reason: "dead" });
  expect(await r.tool("linkedin_me")).toContain("Session: alive.");
  expect(r.ctx.client?.blocked()).toBeNull();
});

test("an answer that never arrived is a line, not an exception", async () => {
  const r = extRig();
  r.helper.queue(UNKNOWN, 1);
  expect(await r.tool("linkedin_me")).toContain("did not arrive");
});

test("each tool call redraws the status line", async () => {
  const r = extRig();
  await r.tool("linkedin_me");
  seed(r, [conv("t1", { unread: 1 }), conv("t2")]);
  await r.tool("linkedin_my_conversations");
  expect(r.fake.statuses.at(-1)).toMatch(
    /^Connected through Chrome 154 · 1 unread · checked \d\d:\d\d$/,
  );
});
