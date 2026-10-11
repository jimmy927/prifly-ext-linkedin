/**
 * Wiring: what `activate` does, apart from the module's exports so a test can
 * start the extension with a clock and a state folder of its own.
 */

import type { ExtensionApi } from "@prifly/extension-api";
import { refresh } from "./chips";
import { type Ctx, createCtx } from "./context";
import { setupPacing } from "./pace";
import { startPoller, tick } from "./poller";
import { type StateStore, storeIn } from "./state";
import { makeTools } from "./tools";

export type Running = { ctx: Ctx; dispose: () => void };

export function start(
  api: ExtensionApi,
  options: { now?: () => number; store?: StateStore } = {},
): Running {
  const ctx = createCtx(api, options.store ?? storeIn(api.folder), options);
  const { helper } = ctx;
  if (helper === null) api.log("no_helper");
  else setupPacing(helper);
  // Absent on an older prifly: optional, like every part added after the first version.
  api.tools?.register(makeTools(ctx));
  // The Helper coming back (or being paired) is the moment to catch up, not the next minute's tick.
  const unsubscribe = helper?.onStatus((status) => {
    refresh(ctx);
    if (status.state === "connected") {
      tick(ctx).catch((caught: unknown) => {
        api.log("tick_failed", {
          message: caught instanceof Error ? caught.message : String(caught),
        });
      });
    }
  });
  refresh(ctx);
  const stopPoller = startPoller(ctx);
  return {
    ctx,
    dispose: () => {
      stopPoller();
      unsubscribe?.();
    },
  };
}
