/** What every tool shares: the refusal when nothing may go to LinkedIn, and the redraw after it. */

import type { ExtensionTool, ExtensionToolContext } from "@prifly/extension-api";
import { refresh } from "./chips";
import type { LinkedIn } from "./client";
import { type Ctx, notReady } from "./context";

export type ToolArgs = Record<string, unknown>;

export function text(args: ToolArgs, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value.trim() : "";
}

export function whole(args: ToolArgs, key: string): number | undefined {
  const value = args[key];
  return typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : undefined;
}

/**
 * A tool whose `run` is given a client that may be used: with the Helper not
 * connected or the session dead or paused it answers with the reason instead,
 * and whatever the call found out about the session is drawn afterwards.
 */
export function tool(
  ctx: Ctx,
  spec: {
    name: string;
    description: string;
    properties: Record<string, unknown>;
    required?: string[];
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
      const refusal = notReady(ctx);
      if (refusal !== null || ctx.client === null) return refusal ?? "LinkedIn is not available.";
      try {
        return await run(ctx.client, args, tctx);
      } finally {
        refresh(ctx);
      }
    },
  };
}
