/**
 * What every tool shares: the refusal when nothing may go to LinkedIn, the
 * confirm card before any write, and the status line redrawn after a call.
 */

import type { ConfirmSpec, ExtensionTool, ExtensionToolContext } from "@prifly/extension-api";
import type { LinkedIn } from "./client";
import { type Ctx, notReady } from "./context";
import { drawStatus } from "./status";

export type ToolArgs = Record<string, unknown>;

/** What a write answers when the reader cancelled its confirm card. */
export const CANCELLED = "Not done: you cancelled";

export function text(args: ToolArgs, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value.trim() : "";
}

export function whole(args: ToolArgs, key: string): number | undefined {
  const value = args[key];
  return typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : undefined;
}

/**
 * Asks the reader on prifly's confirm card, over the session whose tool call
 * runs. True only when they confirmed; a prifly without `api.confirm` cannot
 * ask, so nothing is written there.
 */
export async function confirmed(ctx: Ctx, spec: ConfirmSpec): Promise<boolean> {
  if (ctx.api.confirm === undefined) return false;
  return ctx.api.confirm(spec);
}

/**
 * A tool whose `run` is given a client that may be used: with the Helper not
 * connected or the session dead or paused it answers with the reason instead
 * (`linkedin_me` alone runs while signed out: it is the check that clears
 * it), and the status line is redrawn afterwards.
 */
export function tool(
  ctx: Ctx,
  spec: {
    name: string;
    description: string;
    properties: Record<string, unknown>;
    required?: string[];
    whileSignedOut?: boolean;
  },
  run: (client: LinkedIn, args: ToolArgs, tctx: ExtensionToolContext) => Promise<string>,
): ExtensionTool {
  return {
    name: spec.name,
    description: spec.description,
    inputSchema: {
      type: "object",
      properties: spec.properties,
      required: spec.required ?? [],
      additionalProperties: false,
    },
    async call(args, tctx) {
      const signedOut = ctx.client?.blocked()?.reason === "dead";
      const refusal = signedOut && spec.whileSignedOut === true ? null : notReady(ctx);
      if (refusal !== null || ctx.client === null) return refusal ?? "LinkedIn is not available.";
      try {
        return await run(ctx.client, args, tctx);
      } finally {
        drawStatus(ctx);
      }
    },
  };
}
