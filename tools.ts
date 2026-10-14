/**
 * The MCP tools a session sees as `mcp__prifly__linkedin_*`. This file has
 * the reads of the inbox and of people; `network-tools.ts`,
 * `feed-tools.ts`, `send-tool.ts` and `api-tool.ts` the rest. Reads run at
 * once; every write shows the reader a confirm card first. Every tool refuses
 * with a clear line while the Helper is not connected or the session is
 * signed out, and answers a LinkedIn failure as a line, never as an exception.
 */

import type { ExtensionTool } from "@prifly/extension-api";
import { apiTool } from "./api-tool";
import type { LinkedIn } from "./client";
import type { Ctx } from "./context";
import type { Conversation, ProfileCard, SearchPerson } from "./extract";
import { feedTools } from "./feed-tools";
import { ago, clip, columnOf, messagesMarkdown, namesOf, stamp, threadUrl } from "./format";
import { cachedConversations, findCached } from "./inbox";
import { networkTools } from "./network-tools";
import { profileOf, profileUrl } from "./profiles";
import { sendTool } from "./send-tool";
import { type ToolArgs, text, tool, whole } from "./tool-kit";

const FRESH_MS = 5 * 60_000;

function conversationLine(c: Conversation, now: number): string {
  const sender = c.lastFromMe ? "You" : (c.people[0]?.name ?? "They");
  const headline = c.people[0]?.headline ?? "";
  const flags = [c.unread > 0 ? `UNREAD ${c.unread}` : "", c.inmail ? "InMail" : ""].filter(
    Boolean,
  );
  return [
    `- thread ${c.threadId}`,
    `${namesOf(c)}${headline === "" ? "" : ` (${headline})`}`,
    `${sender}: “${clip(c.snippet, 100)}”`,
    ago(c.lastAt, now),
    ...flags,
  ].join(" | ");
}

function me(ctx: Ctx): ExtensionTool {
  return tool(
    ctx,
    {
      name: "linkedin_me",
      description:
        "Who is signed in to LinkedIn in the reader's browser (name, headline, profile url) and whether the session is alive. After the reader signed in again, this is the check that lets the other tools run.",
      properties: {},
      whileSignedOut: true,
    },
    async (client) => {
      const signedOut = client.blocked()?.reason === "dead";
      const who = signedOut ? await client.recover() : await client.me();
      if (!who.ok) return who.message;
      const m = who.value;
      return `Signed in to LinkedIn as ${m.name}${m.headline === "" ? "" : ` — ${m.headline}`}.\nProfile: ${profileUrl(m.vanity)}\nSession: alive.`;
    },
  );
}

type Filter = "unread" | "your-turn" | "all";

function wanted(list: Conversation[], filter: Filter, now: number): Conversation[] {
  if (filter === "all") return list;
  return list.filter((each) => {
    const column = columnOf(each, now);
    return filter === "unread" ? column === "unread" : column === "unread" || column === "your";
  });
}

async function listConversations(ctx: Ctx, client: LinkedIn, args: ToolArgs): Promise<string> {
  const filter = (["unread", "your-turn"] as const).find((f) => f === args["filter"]) ?? "all";
  const limit = Math.min(50, Math.max(1, whole(args, "limit") ?? 20));
  const now = ctx.now();
  const cache = ctx.store.read("cache");
  let note = "";
  if (cache.conversations.length === 0 || now - cache.fetchedAt > FRESH_MS) {
    const fresh = await client.conversations();
    if (!fresh.ok && (cache.conversations.length === 0 || fresh.reason === "dead")) {
      return fresh.message;
    }
    if (!fresh.ok)
      note = `\n(Could not refresh the inbox: ${fresh.message} Showing the last read.)`;
  }
  const rows = wanted(cachedConversations(ctx), filter, now).slice(0, limit);
  if (rows.length === 0) return `No ${filter === "all" ? "" : `${filter} `}conversations.${note}`;
  const head = `${rows.length} conversation${rows.length === 1 ? "" : "s"} (${filter}), newest first. Read one with linkedin_thread.`;
  return [head, ...rows.map((each) => conversationLine(each, now))].join("\n") + note;
}

async function readThread(ctx: Ctx, client: LinkedIn, args: ToolArgs): Promise<string> {
  const thread = text(args, "thread");
  if (thread === "") return "Say which thread: take its id from linkedin_my_conversations.";
  const before = whole(args, "before");
  const read = await client.thread(thread, before);
  if (!read.ok) return read.message;
  const known = findCached(ctx, thread);
  const head =
    known === undefined
      ? "# LinkedIn conversation"
      : `# LinkedIn conversation with ${namesOf(known)}`;
  const body =
    read.value.messages.length === 0 ? "(no messages)" : messagesMarkdown(read.value.messages);
  const first = read.value.messages[0];
  const older =
    read.value.prevCursor !== null && first !== undefined
      ? `\n\nOlder messages exist: call again with before=${first.at} (${stamp(first.at)}).`
      : "";
  const link = known === undefined ? "" : `\n${threadUrl(known.threadId)}`;
  return `${head}${link}\n\n${body}${older}`;
}

function personLine(person: SearchPerson, index: number): string {
  return [
    `${index + 1}. ${person.name}`,
    person.headline,
    person.location,
    person.url !== "" ? person.url : person.vanity !== "" ? profileUrl(person.vanity) : "",
  ]
    .filter((part) => part !== "")
    .join(" — ");
}

function search(ctx: Ctx): ExtensionTool {
  return tool(
    ctx,
    {
      name: "linkedin_search_people",
      description:
        "Search LinkedIn for people by keywords (10 a page). Counts against a daily limit and is paced: use it one search at a time, only when the reader asked.",
      properties: {
        keywords: { type: "string", description: "What to search for, e.g. a name or a role." },
        page: { type: "number", description: "Page number from 0." },
      },
      required: ["keywords"],
    },
    async (client, args) => {
      const keywords = text(args, "keywords");
      if (keywords === "") return "Say what to search for (keywords).";
      const found = await client.searchPeople(keywords, Math.max(0, whole(args, "page") ?? 0));
      if (!found.ok) return found.message;
      if (found.value.length === 0) return `No people found for “${keywords}”.`;
      return [`People for “${keywords}”:`, ...found.value.map(personLine)].join("\n");
    },
  );
}

function cardMarkdown(card: ProfileCard): string {
  const list = (title: string, items: string[]) =>
    items.length === 0 ? [] : [`## ${title}`, ...items.map((item) => `- ${item}`)];
  return [
    `# ${card.name}`,
    card.headline,
    card.location,
    card.vanity === "" ? "" : profileUrl(card.vanity),
    ...(card.about === "" ? [] : ["## About", card.about]),
    ...list("Experience", card.experience),
    ...list("Education", card.education),
  ]
    .filter((line) => line !== "")
    .join("\n");
}

function contactMarkdown(card: ProfileCard): string {
  const contact = card.contact ?? { email: "", phones: [], websites: [] };
  const lines = [
    contact.email === "" ? "" : `Email: ${contact.email}`,
    ...contact.phones.map((phone) => `Phone: ${phone}`),
    ...contact.websites.map((site) => `Website: ${site}`),
  ].filter((line) => line !== "");
  const head = `# Contact info of ${card.name}\n${profileUrl(card.vanity)}`;
  return lines.length === 0
    ? `${head}\n${card.name} shares no email, phone or website with you.`
    : `${head}\n${lines.join("\n")}`;
}

/** `linkedin_profile` and `linkedin_contact_info`: one read, kept 7 days, shown two ways. */
function profile(
  ctx: Ctx,
  name: string,
  description: string,
  show: (card: ProfileCard) => string,
): ExtensionTool {
  return tool(
    ctx,
    {
      name,
      description,
      properties: {
        url: { type: "string", description: "A linkedin.com/in/… url, or the vanity name." },
      },
      required: ["url"],
    },
    async (client, args) => {
      const target = text(args, "url");
      if (target === "") return "Say which profile (url).";
      const read = await profileOf(ctx, client, target);
      return read.ok ? show(read.card) : read.message;
    },
  );
}

export function makeTools(ctx: Ctx): ExtensionTool[] {
  return [
    me(ctx),
    tool(
      ctx,
      {
        name: "linkedin_my_conversations",
        description:
          "The reader's LinkedIn conversations, newest first, from the inbox read within the last 5 minutes. Each line has the thread id to pass to linkedin_thread.",
        properties: {
          filter: { type: "string", enum: ["unread", "your-turn", "all"] },
          limit: { type: "number", description: "At most this many (default 20, up to 50)." },
        },
      },
      (client, args) => listConversations(ctx, client, args),
    ),
    tool(
      ctx,
      {
        name: "linkedin_thread",
        description:
          "The messages of one LinkedIn conversation as Markdown, oldest first (the latest ~20, or those before `before`, an epoch-ms time).",
        properties: {
          thread: { type: "string", description: "The thread id from linkedin_my_conversations." },
          before: { type: "number", description: "Epoch ms: only messages before this." },
        },
        required: ["thread"],
      },
      (client, args) => readThread(ctx, client, args),
    ),
    sendTool(ctx),
    search(ctx),
    profile(
      ctx,
      "linkedin_profile",
      "The main card of one LinkedIn profile (headline, location, about, experience, education), by profile url or vanity name. Counts against a daily limit; each person is kept for 7 days. One profile at a time, only when the reader asked.",
      cardMarkdown,
    ),
    profile(
      ctx,
      "linkedin_contact_info",
      "The email, phone numbers and websites one LinkedIn member shares with the reader, by profile url or vanity name. The same read as linkedin_profile (kept 7 days, daily limit).",
      contactMarkdown,
    ),
    ...networkTools(ctx),
    ...feedTools(ctx),
    apiTool(ctx),
  ];
}
