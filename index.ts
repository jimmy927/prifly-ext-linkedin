/**
 * Your LinkedIn, as tools for any prifly session, through the prifly Helper.
 *
 * `activate` sets the pacing, registers the `linkedin_*` tools and keeps the
 * plugin's status line in Settings → Extensions. There is no launcher, chip
 * or flag: a session asks in plain words and the tools answer. Types come
 * from `@prifly/extension-api` with `import type`, so nothing of it is loaded
 * at run time.
 */

import type { ExtensionApi } from "@prifly/extension-api";
import { start } from "./runtime";

export function activate(given: ExtensionApi): () => void {
  const running = start(given);
  given.log("activated");
  return running.dispose;
}
