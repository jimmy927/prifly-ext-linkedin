/**
 * Notifications, the home feed and posting. ODI has none of these, so they
 * come from LinkedIn's own web client: recorded calls in ODI's
 * `docs/linkedin-page-load/calls/` (2025-10-18) for notifications and the
 * feed, and LinkedIn's script bundle for posting. `docs/page-notes.md` has
 * each request, its answer's shape and what is still unverified.
 */

import { API, quote, type Recipe, recipe } from "./voyager";

/** The decoration the web client's notifications page asked for (recorded 2025-10-18). */
export const NOTIFICATIONS_DECORATION =
  "com.linkedin.voyager.dash.deco.identity.notifications.CardsCollectionWithInjectionsNoPills-24";

/**
 * The reader's notifications, newest first: REST, no rotating query id, the
 * "All" filter. Run live 2026-10-14: it answers what LinkedIn's own
 * notifications page shows, its empty-state card included.
 */
export function notifications(start: number, count: number): Recipe {
  const from = start > 0 ? `&start=${start}` : "";
  return recipe(
    "graphql",
    "GET",
    `${API}/voyagerIdentityDashNotificationCards?decorationId=${NOTIFICATIONS_DECORATION}&count=${count}&q=filterVanityName&filterVanityName=all${from}`,
    undefined,
    { "x-li-deco-include-micro-schema": "true" },
  );
}

/**
 * The home feed (`voyagerFeedDashMainFeed`, `relevance-feed`), as the web
 * client asks for it. A later page passes the first page's
 * `paginationToken` (unverified: the recorded call is a first page).
 */
export function feed(start: number, count: number, queryId: string, token?: string): Recipe {
  const paging = token === undefined || token === "" ? "" : `,paginationToken:${quote(token)}`;
  const variables = `(start:${start},count:${count}${paging},sortOrder:MEMBER_SETTING)`;
  return recipe(
    "graphql",
    "GET",
    `${API}/graphql?includeWebMetadata=true&variables=${variables}&queryId=voyagerFeedDashMainFeed.${queryId}`,
  );
}

/**
 * Asks for an upload slot for one image going into a post: the web client's
 * `vectorUploadRequest` with `mediaUploadType: IMAGE_SHARING`. ODI's
 * `media_upload.py` makes the same call for a message document. The answer's
 * `value` holds `urn`, `singleUploadUrl` and `singleUploadHeaders`.
 * UNVERIFIED for IMAGE_SHARING: derived from the bundle, not run live.
 */
export function imageUploadSlot(filename: string, fileSize: number): Recipe {
  return recipe(
    "graphql-post",
    "POST",
    `${API}/voyagerVideoDashMediaUploadMetadata?action=upload`,
    {
      mediaUploadType: "IMAGE_SHARING",
      fileSize,
      filename,
    },
  );
}

/** PUTs the bytes at the slot's `singleUploadUrl` with exactly the slot's `singleUploadHeaders`. */
export function uploadBytes(url: string, headers: Record<string, string>, base64: string): Recipe {
  return { url, method: "PUT", headers: { ...headers }, bodyBase64: base64, kind: "upload" };
}

export type Visibility = "ANYONE" | "CONNECTIONS_ONLY";

export type PostArgs = {
  text: string;
  visibility: Visibility;
  /** The `urn` of an uploaded image, if the post has one. */
  imageUrn?: string;
};

/** The `post` the web client's `share-create-request` builds for a plain feed post. */
export function postVariables(args: PostArgs): Record<string, unknown> {
  const post: Record<string, unknown> = {
    allowedCommentersScope: "ALL",
    intendedShareLifeCycleState: "PUBLISHED",
    paidEndorsement: false,
    origin: "FEED",
    visibilityDataUnion: { visibilityType: args.visibility },
    commentary: { text: args.text, attributesV2: [] },
  };
  if (args.imageUrn !== undefined) post["media"] = { category: "IMAGE", mediaUrn: args.imageUrn };
  return { post };
}

/**
 * Publishes a post: the `post-create` mutation (`voyagerContentcreationDashShares`)
 * as the web client's GraphQL adapter sends a mutation — POST to
 * `graphql?action=execute&queryId=…` with `{ variables, queryId,
 * includeWebMetadata }` as the JSON body. UNVERIFIED: derived from the
 * bundle and never sent live (a live check would publish a post).
 */
export function createPost(args: PostArgs, queryId: string): Recipe {
  const id = `voyagerContentcreationDashShares.${queryId}`;
  return recipe("graphql-post", "POST", `${API}/graphql?action=execute&queryId=${id}`, {
    variables: postVariables(args),
    queryId: id,
    includeWebMetadata: true,
  });
}
