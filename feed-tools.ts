/**
 * Notifications, the home feed ("what are the updates today") and posting,
 * which the reader confirms on a card first.
 */

import { readFileSync, statSync } from "node:fs";
import { basename, extname, isAbsolute } from "node:path";
import type { ConfirmSpec, ExtensionTool } from "@prifly/extension-api";
import type { Ctx } from "./context";
import { ago, clip } from "./format";
import {
  createPost,
  type FeedUpdate,
  feed,
  type Image,
  type NewPost,
  notifications,
} from "./posts";
import type { Visibility } from "./recipes-feed";
import { CANCELLED, confirmedText, type ToolArgs, text, tool, whole } from "./tool-kit";

/** LinkedIn's own limit for a feed image is larger; this keeps one upload reasonable. */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_TYPES = new Set([".jpg", ".jpeg", ".png", ".gif"]);
const MIME_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
};

/**
 * A confirm card with `images` (drawn on the card), which the published
 * `@prifly/extension-api` does not declare yet. A prifly that does not know
 * the field ignores it.
 */
type CardSpec = ConfirmSpec & {
  images?: { mimeType: string; bytes: Uint8Array; name?: string }[];
};

function updateBlock(update: FeedUpdate, index: number): string {
  const counts = [
    update.likes === null ? "" : `${update.likes} reactions`,
    update.comments === null ? "" : `${update.comments} comments`,
  ].filter((part) => part !== "");
  return [
    `## ${index + 1}. ${update.author}${update.promoted ? " (promoted)" : ""}${update.age === "" ? "" : ` · ${update.age}`}`,
    update.authorLine,
    update.reason === "" ? "" : `(${update.reason})`,
    update.text === "" ? "(no text)" : clip(update.text, 600),
    counts.join(", "),
    update.url,
  ]
    .filter((line) => line !== "")
    .join("\n");
}

/** The answer for a page with no notifications, quoting LinkedIn's empty-state card when it sent one. */
function noNotifications(start: number, emptyState: string | null): string {
  if (start > 0) return `No notifications from ${start} on.`;
  return emptyState === null || emptyState === ""
    ? "LinkedIn answered no notifications."
    : `LinkedIn shows no notifications: its notifications page says “${emptyState}”.`;
}

/** The image at `path`, read for upload, or why not. */
function imageAt(path: string): { ok: true; image: Image } | { ok: false; message: string } {
  if (!isAbsolute(path)) return { ok: false, message: "Give the image as an absolute path." };
  if (!IMAGE_TYPES.has(extname(path).toLowerCase())) {
    return { ok: false, message: "The image must be a .jpg, .png or .gif file." };
  }
  try {
    const size = statSync(path).size;
    if (size > MAX_IMAGE_BYTES) return { ok: false, message: "The image is larger than 10 MB." };
    const base64 = readFileSync(path).toString("base64");
    return { ok: true, image: { filename: basename(path), base64, size } };
  } catch (caught) {
    return {
      ok: false,
      message: `Cannot read the image: ${caught instanceof Error ? caught.message : String(caught)}`,
    };
  }
}

function createPostTool(ctx: Ctx): ExtensionTool {
  return tool(
    ctx,
    {
      name: "linkedin_create_post",
      description:
        "Publish a post on the reader's LinkedIn, as text with at most one image. The reader is first shown the exact text, the image and who will see it on a confirm card, where they may edit the text; nothing is posted unless they confirm, and what they confirm is what goes out. Limited to a few a day.",
      properties: {
        text: { type: "string", description: "The post, exactly as it should appear." },
        imagePath: {
          type: "string",
          description: "Absolute path of one .jpg, .png or .gif to attach.",
        },
        visibility: {
          type: "string",
          enum: ["anyone", "connections"],
          description: "Who sees it (default anyone).",
        },
      },
      required: ["text"],
    },
    async (client, args) => {
      const asked = postFrom(args);
      if (!asked.ok) return `Not posted: ${asked.message}`;
      const early = client.refusal("post");
      if (early !== null) return `Not posted: ${early.message}`;
      const answered = await confirmedText(
        ctx,
        postCard(asked.post, asked.path),
        editablePostCard(asked.post, asked.path),
        asked.post.text,
      );
      if (answered === null) return CANCELLED;
      const final = answered.trim();
      if (final === "") return "Not posted: you emptied the text, so there is nothing to post.";
      const post = await createPost(client, { ...asked.post, text: final });
      if (!post.ok) return post.reason === "unknown" ? post.message : `Not posted: ${post.message}`;
      return postedAnswer(post.value, asked.post.text, final);
    },
  );
}

/** What a published post answers: the text, and that the reader changed it when they did. */
function postedAnswer(urn: string, draft: string, final: string): string {
  const ref = urn === "" ? "" : ` (${urn})`;
  if (final === draft) return `Posted on LinkedIn${ref}:\n\n${final}`;
  return `Posted on LinkedIn${ref}. The reader edited the text on the card; this is what went out:\n\n${final}`;
}

/** The post the arguments describe, its image read, or why not. */
function postFrom(
  args: ToolArgs,
): { ok: true; post: NewPost; path: string } | { ok: false; message: string } {
  const body = text(args, "text");
  if (body === "") return { ok: false, message: "there is no text." };
  const visibility: Visibility =
    text(args, "visibility") === "connections" ? "CONNECTIONS_ONLY" : "ANYONE";
  const path = text(args, "imagePath");
  if (path === "") return { ok: true, post: { text: body, visibility }, path };
  const read = imageAt(path);
  if (!read.ok) return read;
  return { ok: true, post: { text: body, visibility, image: read.image }, path };
}

/** The post's image as the card's `images`, from the bytes already read for the upload; nothing for a text-only post. */
function cardImages(post: NewPost): Pick<CardSpec, "images"> {
  if (post.image === undefined) return {};
  const mimeType = MIME_TYPES[extname(post.image.filename).toLowerCase()] ?? "image/png";
  const bytes = new Uint8Array(Buffer.from(post.image.base64, "base64"));
  return { images: [{ mimeType, bytes, name: post.image.filename }] };
}

/** The confirm card: the exact text, who sees it, whether an image goes with it, and the image itself. */
function postCard(post: NewPost, path: string): CardSpec {
  const audience = post.visibility === "ANYONE" ? "anyone on LinkedIn" : "your connections";
  return {
    title: "Publish a LinkedIn post",
    summary: `Publish a LinkedIn post for ${audience}${post.image === undefined ? "" : ", with one image"}.`,
    content: `${post.text}\n\nVisible to: ${audience}\nImage: ${post.image === undefined ? "none" : "one image attached"}`,
    details: post.image === undefined ? "No image." : `Image: ${path} (${post.image.size} bytes)`,
    ...cardImages(post),
  };
}

/** The same card with the post text left to the reader to edit; audience and image stay in the summary and details. */
function editablePostCard(post: NewPost, path: string): Omit<CardSpec, "content"> {
  const { content: _shownAsText, ...rest } = postCard(post, path);
  return rest;
}

export function feedTools(ctx: Ctx): ExtensionTool[] {
  return [
    tool(
      ctx,
      {
        name: "linkedin_notifications",
        description:
          "The reader's LinkedIn notifications, newest first: who reacted, commented, viewed, changed jobs, and so on, each with its link.",
        properties: {
          count: { type: "number", description: "How many (default 10, up to 25)." },
          start: { type: "number", description: "Skip this many, for the next page." },
        },
      },
      async (client, args) => {
        const count = Math.min(25, Math.max(1, whole(args, "count") ?? 10));
        const start = Math.max(0, whole(args, "start") ?? 0);
        const read = await notifications(client, start, count);
        if (!read.ok) return read.message;
        const { notifications: list, unseen, nextStart, emptyState } = read.value;
        if (list.length === 0) return noNotifications(start, emptyState);
        const now = ctx.now();
        return [
          `${list.length} notifications${unseen === null ? "" : ` (${unseen} unseen)`}, newest first:`,
          ...list.map(
            (each) =>
              `- ${each.read ? "" : "NEW "}${clip(each.text, 300)} | ${ago(each.at, now)} | ${each.url}`,
          ),
          nextStart === null ? "" : `More: start=${nextStart}.`,
        ]
          .filter((line) => line !== "")
          .join("\n");
      },
    ),
    tool(
      ctx,
      {
        name: "linkedin_feed",
        description:
          "The reader's LinkedIn home feed, in LinkedIn's order: who posted, what, reactions and comments, and the post's link. Use it for \"what are the updates today\".",
        properties: {
          count: { type: "number", description: "How many updates (default 10, up to 20)." },
          start: {
            type: "number",
            description: "Skip this many, for the next page (pass its token too).",
          },
          token: { type: "string", description: "The token the previous page ended with." },
        },
      },
      async (client, args) => {
        const count = Math.min(20, Math.max(1, whole(args, "count") ?? 10));
        const start = Math.max(0, whole(args, "start") ?? 0);
        const token = text(args, "token");
        const read = await feed(client, start, count, token === "" ? undefined : token);
        if (!read.ok) return read.message;
        if (read.value.updates.length === 0) return "The feed answered no updates.";
        const more =
          read.value.token === null
            ? ""
            : `\n\nMore: start=${start + count}, token=${read.value.token}`;
        return `# LinkedIn feed\n\n${read.value.updates.map((each, i) => updateBlock(each, start + i)).join("\n\n")}${more}`;
      },
    ),
    createPostTool(ctx),
  ];
}
