/** People's profile cards, kept 7 days so asking again costs nothing against the daily limit. */

import type { LinkedIn } from "./client";
import type { Ctx } from "./context";
import type { ProfileCard } from "./extract";
import { vanityFrom } from "./ids";

const PROFILE_TTL_MS = 7 * 86_400_000;

export function profileUrl(vanity: string): string {
  return `https://www.linkedin.com/in/${encodeURIComponent(vanity)}/`;
}

export async function profileOf(
  ctx: Ctx,
  client: LinkedIn,
  urlOrVanity: string,
): Promise<{ ok: true; card: ProfileCard } | { ok: false; message: string }> {
  const vanity = vanityFrom(urlOrVanity);
  const kept = ctx.store.read("profiles")[vanity];
  // A card kept by an older version has no contact info: it is read again.
  if (
    kept !== undefined &&
    kept.card.contact !== undefined &&
    ctx.now() - kept.at < PROFILE_TTL_MS
  ) {
    return { ok: true, card: kept.card };
  }
  const read = await client.profile(urlOrVanity);
  if (!read.ok) return { ok: false, message: read.message };
  ctx.store.update("profiles", (all) => ({
    ...all,
    [vanity]: { at: ctx.now(), card: read.value },
  }));
  return { ok: true, card: read.value };
}
