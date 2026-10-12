/**
 * Your LinkedIn inbox, in prifly, through the prifly Helper.
 *
 * `activate` sets the pacing, registers the six `linkedin_*` tools, starts the
 * poller and draws the session chips (the status bar stays empty); the other exports answer the launcher
 * "From a LinkedIn conversation…" (`choices`, `open`, `launch`, `launched`)
 * and the chips' menus (`action`). Types come from `@prifly/extension-api`
 * with `import type`, so nothing of it is loaded at run time.
 */

import type {
  ActionPicked,
  ExtensionApi,
  Launch,
  LaunchBoard,
  LaunchChoice,
  LaunchItem,
} from "@prifly/extension-api";
import * as board from "./board";
import type { Ctx } from "./context";
import { start } from "./runtime";

let current: Ctx | null = null;

function here(): Ctx {
  if (current === null) throw new Error("The LinkedIn extension is not running.");
  return current;
}

export function activate(given: ExtensionApi): () => void {
  const running = start(given);
  current = running.ctx;
  given.log("activated");
  return () => {
    running.dispose();
    current = null;
  };
}

/** The board, from the poller's cache; a plain list while the Helper or the session is not ready. */
export function choices(_launchId: string, query: string): LaunchChoice[] | LaunchBoard {
  return board.choices(here(), query);
}

/** One thread, read whole. */
export function open(_launchId: string, key: string): Promise<LaunchItem> {
  return board.open(here(), key);
}

/** The session a picked thread starts, or the step a board row takes. */
export function launch(
  _launchId: string,
  key: string,
  input: string,
  how?: { again: boolean },
): Promise<Launch> {
  return board.launch(here(), key, input, how);
}

/** The session that launch became. */
export function launched(_launchId: string, key: string, sessionId: string): void {
  board.launched(here(), key, sessionId);
}

/** An item of a chip's menu, by the chip's key. */
export function action(
  key: string,
  actionId: string,
  picked?: ActionPicked,
): Promise<string | undefined> {
  return board.action(here(), key, actionId, picked);
}
