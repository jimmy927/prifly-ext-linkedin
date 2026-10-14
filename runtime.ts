/**
 * Wiring: what `activate` does, apart from the module's exports so a test can
 * start the extension with a clock and a state folder of its own.
 */

import type { ExtensionApi } from "@prifly/extension-api";
import { type Ctx, createCtx } from "./context";
import { setupPacing } from "./pace";
import { type StateStore, storeIn } from "./state";
import { drawStatus, refreshStatus, STATUS_EVERY_MS } from "./status";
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
  // The Helper coming back (or being paired) redraws the line, and checks LinkedIn if one is due.
  helper?.onStatus(() => {
    void refreshStatus(ctx);
  });
  drawStatus(ctx);
  void refreshStatus(ctx);
  const timer = setInterval(() => void refreshStatus(ctx), STATUS_EVERY_MS);
  return {
    ctx,
    dispose: () => {
      clearInterval(timer);
      helper?.onStatus(() => undefined);
    },
  };
}
