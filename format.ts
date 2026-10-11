/** Small pure helpers for how people, ages and threads are written out. */

import type { Conversation, Message } from "./extract";

export const DAY_MS = 86_400_000;

/** A conversation's column on the board. */
export type ColumnId = "unread" | "your" | "their" | "older";

export const COLUMNS: { id: ColumnId; name: string }[] = [
  { id: "unread", name: "Unread" },
  { id: "your", name: "Your turn" },
  { id: "their", name: "Their turn" },
  { id: "older", name: "Older" },
];

/** An unread conversation is in Unread however old it is; then 14 quiet days make it Older. */
export function columnOf(conversation: Conversation, now: number): ColumnId {
  if (conversation.unread > 0) return "unread";
  if (now - conversation.lastAt > 14 * DAY_MS) return "older";
  return conversation.lastFromMe ? "their" : "your";
}

/** "just now", "5 min ago", "3 h ago", "2 d ago", "6 w ago". */
export function ago(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days < 14 ? `${days} d ago` : `${Math.floor(days / 7)} w ago`;
}

/** Local `YYYY-MM-DD HH:MM`. */
export function stamp(at: number): string {
  const date = new Date(at);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

/** The company at the end of a headline: "Designer at Fjord Works", "Engineer | Kestrel Labs". */
export function companyOf(headline: string): string {
  const match = /(?:\s+at\s+|\s*@\s*|\s*\|\s*|\s+[-–]\s+)([^|@]+)$/i.exec(headline.trim());
  return match?.[1]?.trim() ?? "";
}

/** "Name · company", or the name alone when the headline names no company. */
export function titleOf(name: string, headline: string): string {
  const company = companyOf(headline);
  return company === "" ? name : `${name} · ${company}`;
}

/** A session name part: `Sofia Lindqvist` is `sofia-lindqvist`. */
export function slug(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function clip(text: string, length: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= length ? flat : `${flat.slice(0, length - 1)}…`;
}

export const NO_TEXT = "(no text: an attachment, a reaction or a call)";

/** Messages, oldest first, as Markdown: a bold sender and time, then the text. */
export function messagesMarkdown(messages: Message[]): string {
  return messages
    .map((m) => {
      const who = m.fromMe ? `${m.from} (you)` : m.from;
      return `**${who}** · ${stamp(m.at)}\n${m.text === "" ? NO_TEXT : m.text}`;
    })
    .join("\n\n");
}

/** The names of everyone in a conversation but the reader. */
export function namesOf(conversation: Conversation): string {
  const names = conversation.people.map((person) => person.name).filter((name) => name !== "");
  return names.length === 0 ? "this conversation" : names.join(", ");
}

export function threadUrl(threadId: string): string {
  return `https://www.linkedin.com/messaging/thread/${encodeURIComponent(threadId)}/`;
}
