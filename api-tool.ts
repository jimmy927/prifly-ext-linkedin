/**
 * `linkedin_api`: any internal LinkedIn call the curated tools do not cover,
 * with the same CSRF token, header presets, Origin/Referer rule, pacing and
 * sign-out stop as every other call. Only `/voyager/api/…` and
 * `/flagship-web/…` on www.linkedin.com may be reached. A GET runs at once;
 * anything else is shown to the reader on a confirm card first and counted
 * against the day's writes.
 */

import type { ExtensionTool } from "@prifly/extension-api";
import type { LinkedIn } from "./client";
import type { Ctx } from "./context";
import { bodyText } from "./helper";
import { CANCELLED, confirmed, type ToolArgs, text, tool } from "./tool-kit";
import { ORIGIN, type Recipe, recipe } from "./voyager";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const PREFIXES = ["/voyager/api/", "/flagship-web/"];
/** The most of an answer's body handed back to the session. */
const MAX_BODY = 60_000;

/** The request's url, or why it may not be reached. */
export function apiUrl(
  path: string,
  query: unknown,
): { ok: true; url: string } | { ok: false; message: string } {
  let url: URL;
  try {
    url = new URL(path, ORIGIN);
  } catch {
    return { ok: false, message: `Not a path or url: ${path}` };
  }
  // Checked after the URL is parsed, so `..` and `%2e%2e` segments cannot climb out.
  if (url.origin !== ORIGIN || !PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
    return {
      ok: false,
      message:
        "linkedin_api reaches only https://www.linkedin.com/voyager/api/… and /flagship-web/….",
    };
  }
  if (typeof query === "object" && query !== null && !Array.isArray(query)) {
    const pairs = Object.entries(query as Record<string, unknown>)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    if (pairs.length > 0)
      return { ok: true, url: `${url.href}${url.search === "" ? "?" : "&"}${pairs.join("&")}` };
  }
  return { ok: true, url: url.href };
}

function headersOf(args: ToolArgs): Record<string, string> {
  const given = args["headers"];
  const headers: Record<string, string> = {};
  if (typeof given !== "object" || given === null || Array.isArray(given)) return headers;
  for (const [name, value] of Object.entries(given)) {
    if (typeof value === "string") headers[name] = value;
  }
  return headers;
}

/** The request the arguments describe, with the preset that fits it, or why not. */
export function apiRecipe(
  args: ToolArgs,
): { ok: true; recipe: Recipe } | { ok: false; message: string } {
  const method = (text(args, "method") || "GET").toUpperCase();
  if (!(METHODS as readonly string[]).includes(method)) {
    return { ok: false, message: `The method must be one of ${METHODS.join(", ")}.` };
  }
  const where = apiUrl(text(args, "path"), args["query"]);
  if (!where.ok) return where;
  const given = args["body"];
  const body = given === undefined || given === null || given === "" ? undefined : given;
  const kind = where.url.startsWith(`${ORIGIN}/flagship-web/`)
    ? "rsc"
    : method === "GET"
      ? "graphql"
      : "graphql-post";
  return { ok: true, recipe: recipe(kind, method, where.url, body, headersOf(args)) };
}

/** The body as the card's Details show it: JSON indented, anything else as given. */
function prettyBody(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}

function describe(made: Recipe): string {
  const headers = Object.entries(made.headers).map(([name, value]) => `${name}: ${value}`);
  return [
    `${made.method} ${made.url}`,
    ...headers,
    "csrf-token: (from the JSESSIONID cookie)",
    "",
    made.body === undefined ? "(no body)" : prettyBody(made.body),
  ].join("\n");
}

/** The address without LinkedIn's API prefix, for the card's one sentence. */
function shortPath(url: string): string {
  const path = new URL(url).pathname;
  return path.startsWith("/voyager/api") ? path.slice("/voyager/api".length) || "/" : path;
}

/** What the call does in plain words, as far as its method and body tell. */
function plainEffect(made: Recipe): string {
  if (made.method === "DELETE") return "Deletes whatever that address names on your account.";
  if (made.body === undefined) return "Sends no data along with it.";
  try {
    const parsed: unknown = JSON.parse(made.body);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const fields = Object.keys(parsed);
      if (fields.length > 0) return `Sends data with these fields: ${fields.join(", ")}.`;
    }
  } catch {
    // Not JSON: the body is shown under Details as it is.
  }
  return "Sends data along with it; Details has exactly what.";
}

export function apiTool(ctx: Ctx): ExtensionTool {
  return tool(
    ctx,
    {
      name: "linkedin_api",
      description:
        "Any internal LinkedIn call (Voyager REST or GraphQL under /voyager/api/, or /flagship-web/), with the reader's session, the CSRF token and LinkedIn's headers added. GET runs at once; any other method is shown to the reader on a confirm card first. Put rest.li `variables=(…)` in `path` as LinkedIn writes them. Use the curated linkedin_* tools where one fits.",
      properties: {
        method: { type: "string", enum: [...METHODS], description: "Default GET." },
        path: {
          type: "string",
          description:
            "e.g. /voyager/api/me, or a full https://www.linkedin.com/voyager/api/… url.",
        },
        query: { type: "object", description: "More query parameters, encoded for you." },
        body: { description: "The body: a JSON object, or a string as it should go." },
        headers: { type: "object", description: "Headers on top of the preset (accept, x-li-…)." },
      },
      required: ["path"],
    },
    async (client, args) => {
      const made = apiRecipe(args);
      if (!made.ok) return made.message;
      if (made.recipe.method !== "GET") {
        const refused = await askWrite(ctx, client, made.recipe);
        if (refused !== null) return refused;
      }
      const answer = await client.call(made.recipe);
      if (!answer.ok) return answer.message;
      const body = bodyText(answer.value);
      const clipped =
        body.length > MAX_BODY
          ? `${body.slice(0, MAX_BODY)}\n… (${body.length - MAX_BODY} more characters)`
          : body;
      return `HTTP ${answer.value.status}\n\n${clipped}`;
    },
  );
}

/** A write's card, then its day count: null when it may go, else the answer to give. */
async function askWrite(ctx: Ctx, client: LinkedIn, made: Recipe): Promise<string | null> {
  const early = client.refusal("write");
  if (early !== null) return `Not done: ${early.message}`;
  const ok = await confirmed(ctx, {
    title: "Make a LinkedIn API call",
    summary: `Send a ${made.method} to LinkedIn's ${shortPath(made.url)} on your account.`,
    content: plainEffect(made),
    details: describe(made),
  });
  if (!ok) return CANCELLED;
  const gate = client.gate("write");
  return gate === null ? null : `Not done: ${gate.message}`;
}
