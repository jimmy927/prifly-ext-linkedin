/**
 * The only module that touches `api.helper`: the prifly Helper, a browser
 * extension that makes this plugin's requests in the reader's own signed-in
 * browser, with its cookies.
 *
 * The plugin only ever fetches. `HelperApi` is the part of the package's
 * `ExtensionHelperApi` it uses — `status`, `onStatus`, `fetch` and `pace` —
 * so no code here can open a tab, run a page script or take a screenshot.
 */

import type {
  ExtensionApi,
  ExtensionHelperApi,
  HelperFetchRequest,
  HelperFetchResponse,
  HelperUnknown,
} from "@prifly/extension-api";

export type {
  ExtensionHelperStatus as HelperStatus,
  HelperFetchRequest as HelperRequest,
  HelperFetchResponse as HelperResponse,
  HelperState,
} from "@prifly/extension-api";

export type HelperApi = Pick<ExtensionHelperApi, "status" | "onStatus" | "fetch" | "pace">;

export type HelperFetchOptions = NonNullable<Parameters<ExtensionHelperApi["fetch"]>[1]>;

export type HelperFetchResult = HelperFetchResponse | HelperUnknown;

/** True when the Helper answered with a response, not with `{ state: "unknown" }`. */
export function isResponse(result: HelperFetchResult): result is HelperFetchResponse {
  return "status" in result;
}

/** The text of an answer: its `body`, or its `bodyBase64` decoded (a script LinkedIn serves as bytes). */
export function bodyText(response: HelperFetchResponse): string {
  if (response.body !== undefined) return response.body;
  if (response.bodyBase64 === undefined) return "";
  return Buffer.from(response.bodyBase64, "base64").toString("utf8");
}

/** The api's Helper, or null on a prifly without one. */
export function helperOf(api: ExtensionApi): HelperApi | null {
  return api.helper ?? null;
}

export type { HelperFetchRequest };
