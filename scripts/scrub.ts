/**
 * One-off: turns a recorded LinkedIn reply from ODI's fixtures into one that
 * is safe to commit. Names, headlines, message texts, urns, vanities, tokens
 * and cursors are replaced by invented ones, in the order they are first
 * seen, so the same input always gives the same output. Pictures and the
 * request that fetched the reply (cookies, csrf token) are dropped.
 *
 *     bun scripts/scrub.ts <odi fixture.json> <out.json>
 *
 * The output is what `test/replies/` holds; the originals are never copied
 * into this repository. After writing, the script checks that no original
 * name, headline or text survives in the output, and fails if one does.
 */

import { readFileSync, writeFileSync } from "node:fs";

const FIRST_NAMES = [
  "Sofia",
  "Elias",
  "Maja",
  "Noor",
  "Tomas",
  "Ingrid",
  "Karim",
  "Linnea",
  "Oskar",
  "Priya",
];
const LAST_NAMES = [
  "Lindqvist",
  "Berg",
  "Nyström",
  "Haddad",
  "Falk",
  "Strand",
  "Okafor",
  "Wiik",
  "Dahl",
  "Rao",
];
const HEADLINES = [
  "Product designer at Fjord Works",
  "Talent partner, Nordlys Systems",
  "Backend engineer | Kestrel Labs",
  "Head of operations at Tallbo",
  "Freelance copywriter",
  "Data analyst at Brännö Energy",
];
const SENTENCES = [
  "Hi, thanks for connecting.",
  "Are you free for a short call next week?",
  "That sounds good to me.",
  "I have attached the details we talked about.",
  "Let me check with the team and get back to you.",
  "Great, see you then.",
  "Could you send me the link again?",
  "Happy to help with that.",
  "We are hiring for a role that might fit you.",
  "Thanks, that is very helpful.",
  "Sorry for the late reply.",
  "Does Thursday morning work for you?",
];

/** Maps each distinct original to the n-th invented value, in first-seen order. */
class Invent {
  private readonly seen = new Map<string, string>();
  private readonly make: (n: number, original: string) => string;
  constructor(make: (n: number, original: string) => string) {
    this.make = make;
  }
  of(original: string): string {
    const known = this.seen.get(original);
    if (known !== undefined) return known;
    const made = this.make(this.seen.size, original);
    this.seen.set(original, made);
    return made;
  }
  originals(): string[] {
    return [...this.seen.keys()];
  }
}

const pad = (n: number, width = 4): string => String(n + 1).padStart(width, "0");
const pick = (pool: readonly string[], n: number): string => pool[n % pool.length] ?? "";

const profiles = new Invent((n) => `ACoAAFakeProfile${pad(n)}AAAAAAAAAAAAAAAAAAA`);
const blobs = new Invent((n) => `2-FakeBlob${pad(n)}AAAAAAAAAAAAAAAAAAAAAAAA`);
const members = new Invent((n) => String(9_000_000 + n));
const uuids = new Invent((n) => `00000000-0000-4000-8000-${pad(n, 12)}`);
const cursors = new Invent((n) => `FakeCursor${pad(n)}`);
const numbers = new Invent((n) => `7${pad(n, 17)}`);
const firstNames = new Invent((n) => pick(FIRST_NAMES, n));
const lastNames = new Invent(
  (n) => `${pick(LAST_NAMES, n)}${n >= LAST_NAMES.length ? ` ${pad(n)}` : ""}`,
);
const headlines = new Invent(
  (n) => `${pick(HEADLINES, n)}${n >= HEADLINES.length ? ` ${pad(n)}` : ""}`,
);
const bodies = new Invent((n, original) =>
  original === "" ? "" : `${pick(SENTENCES, n)}${n >= SENTENCES.length ? ` (${pad(n)})` : ""}`,
);

const DROPPED_KEYS = new Set([
  "$recipeTypes",
  "_recipeType",
  "profilePicture",
  "disabledFeatures",
  "hostConversationActions",
]);
const CURSOR_KEYS = new Set(["nextCursor", "prevCursor", "newSyncToken"]);
const NAME_KEYS: Record<string, Invent> = {
  firstName: firstNames,
  lastName: lastNames,
  headline: headlines,
};
const PLAIN_TEXT_KEYS = new Set([
  "title",
  "subject",
  "descriptionText",
  "renderContentFallbackText",
]);

/** Replaces the identifiers inside any string. */
function scrubIds(text: string): string {
  // Links to pictures, attachments and the like carry signed tokens: none is kept but a profile's.
  if (/^https?:\/\//.test(text) && !text.startsWith("https://www.linkedin.com/in/")) {
    return "https://example.com/scrubbed";
  }
  if (text.startsWith("urn:li:digitalmediaAsset:")) return "urn:li:digitalmediaAsset:FakeAsset";
  return text
    .replace(/ACoAA[\w-]{20,}/g, (id) => profiles.of(id))
    .replace(/\b2-[A-Za-z0-9+/_=-]{20,}/g, (id) => blobs.of(id))
    .replace(/urn:li:member:(\d+)/g, (_all, id: string) => `urn:li:member:${members.of(id)}`)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (id) => uuids.of(id))
    .replace(
      /(urn:li:(?:activity|share|ugcPost|groupPost|comment)[:(])(\d{12,})/g,
      (_all, head: string, id: string) => `${head}${numbers.of(id)}`,
    );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The scrubbed text of an AttributedText `{ text, attributes }`, by what it is the value of. */
function scrubAttributed(key: string, value: Record<string, unknown>): Record<string, unknown> {
  const text = value["text"];
  if (typeof text !== "string") return walkRecord(value);
  const invent = NAME_KEYS[key];
  const scrubbed =
    invent !== undefined
      ? invent.of(text)
      : key === "body"
        ? bodies.of(text)
        : text === ""
          ? ""
          : "Scrubbed notice.";
  return { ...walkRecord({ ...value, text: undefined }), text: scrubbed, attributes: [] };
}

function walkRecord(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (DROPPED_KEYS.has(key) || value === undefined) continue;
    out[scrubIds(key)] = walk(key, value);
  }
  return out;
}

function walk(key: string, value: unknown): unknown {
  if (Array.isArray(value)) return value.map((each) => walk(key, each));
  if (isRecord(value)) {
    if (key in NAME_KEYS || key === "body") return scrubAttributed(key, value);
    return walkRecord(value);
  }
  if (typeof value !== "string") return value;
  if (CURSOR_KEYS.has(key)) return cursors.of(value);
  if (PLAIN_TEXT_KEYS.has(key)) return value === "" ? "" : "Scrubbed text.";
  return scrubIds(value);
}

/** The reply body of an ODI fixture: either `{ response: { body } }` (the body a JSON string or an object). */
function replyOf(fixture: unknown): unknown {
  if (!isRecord(fixture) || !isRecord(fixture["response"])) return fixture;
  const body = fixture["response"]["body"];
  return typeof body === "string" ? JSON.parse(body) : body;
}

/** Fails when something the scrub should have replaced is still in the output. */
function assertClean(output: string): void {
  const invented = new Set([...FIRST_NAMES, ...LAST_NAMES, ...HEADLINES, ...SENTENCES]);
  const asValues = [
    ...firstNames.originals(),
    ...lastNames.originals(),
    ...headlines.originals(),
    ...bodies.originals(),
  ]
    .filter((text) => text.length >= 3 && !invented.has(text))
    .filter((text) => output.includes(JSON.stringify(text)));
  const asParts = [...profiles.originals(), ...blobs.originals()].filter((text) =>
    output.includes(text),
  );
  const leaked = [...asValues, ...asParts];
  if (leaked.length > 0)
    throw new Error(`Scrub left ${leaked.length} original value(s) in the output`);
}

function main(): void {
  const [input, output] = process.argv.slice(2);
  if (input === undefined || output === undefined) {
    throw new Error("Usage: bun scripts/scrub.ts <odi fixture.json> <out.json>");
  }
  const scrubbed = walk("", replyOf(JSON.parse(readFileSync(input, "utf8"))));
  const text = `${JSON.stringify(scrubbed, null, 1)}\n`;
  assertClean(text);
  writeFileSync(output, text);
}

main();
