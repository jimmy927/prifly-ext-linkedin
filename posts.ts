/**
 * Notifications, the home feed and posting through the client (see
 * `recipes-feed.ts` for the requests and `docs/page-notes.md` for what is
 * verified). Each returns a plain value or a `Failure`.
 */

import { jsonBody, type LinkedIn } from "./client";
import {
  type FeedUpdate,
  type Notification,
  parseCreatedPost,
  parseFeed,
  parseNotifications,
  parseUploadSlot,
} from "./extract-feed";
import { fail, type Result } from "./failure";
import * as feedRecipes from "./recipes-feed";
import { ORIGIN } from "./voyager";

export async function notifications(
  client: LinkedIn,
  start: number,
  count: number,
): Promise<Result<ReturnType<typeof parseNotifications>>> {
  const read = await client.call(feedRecipes.notifications(start, count));
  return read.ok ? { ok: true, value: parseNotifications(jsonBody(read.value)) } : read;
}

export async function feed(
  client: LinkedIn,
  start: number,
  count: number,
  token?: string,
): Promise<Result<{ updates: FeedUpdate[]; token: string | null }>> {
  const read = await client.withIds("feed", (id) => feedRecipes.feed(start, count, id, token));
  return read.ok ? { ok: true, value: parseFeed(jsonBody(read.value)) } : read;
}

export type Image = { filename: string; base64: string; size: number };

export type NewPost = { text: string; visibility: feedRecipes.Visibility; image?: Image };

/** Uploads one image for a post: a slot, then the bytes. Its asset urn, or why not. */
async function upload(client: LinkedIn, image: Image): Promise<Result<string>> {
  const asked = await client.call(feedRecipes.imageUploadSlot(image.filename, image.size));
  if (!asked.ok) return asked;
  const slot = parseUploadSlot(jsonBody(asked.value));
  if (slot === null) return fail("error", "LinkedIn gave no upload slot for the image.");
  if (!slot.url.startsWith(`${ORIGIN}/`)) {
    return fail("error", `LinkedIn's upload address is not on www.linkedin.com (${slot.url}).`);
  }
  const put = await client.call(feedRecipes.uploadBytes(slot.url, slot.headers, image.base64));
  return put.ok ? { ok: true, value: slot.urn } : put;
}

/**
 * Publishes a post, with one image when given: counted against the day's
 * posts first, never retried. The answer names the new post when LinkedIn's
 * reply does.
 */
export async function createPost(client: LinkedIn, post: NewPost): Promise<Result<string>> {
  if (post.text.trim() === "") return fail("error", "A post needs a text.");
  const early = client.refusal("post") ?? client.gate("post");
  if (early !== null) return early;
  let imageUrn: string | undefined;
  if (post.image !== undefined) {
    const uploaded = await upload(client, post.image);
    if (!uploaded.ok) return uploaded;
    imageUrn = uploaded.value;
  }
  const args: feedRecipes.PostArgs = { text: post.text, visibility: post.visibility };
  if (imageUrn !== undefined) args.imageUrn = imageUrn;
  const created = await client.withIds("postCreate", (id) => feedRecipes.createPost(args, id));
  return created.ok ? { ok: true, value: parseCreatedPost(jsonBody(created.value)) } : created;
}

export type { FeedUpdate, Notification };
