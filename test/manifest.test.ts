/**
 * The manifest's `helper.sites` must let the host reach every url the plugin
 * uses. The host reads each entry as a Chrome match pattern, so a bare host
 * matches nothing and every Helper call is refused ("does not declare ...").
 */

import { describe, expect, test } from "bun:test";
import { LOGIN_URL, MESSAGING_URL } from "../context";
import { threadUrl } from "../format";
import manifest from "../prifly-extension.json";
import { PROFILE_CAPTURE_URL, SEARCH_CAPTURE_URL } from "../query-ids";
import { ORIGIN } from "../voyager";

// Copied verbatim from the prifly host's
// /home/jimmy/src/prifly.worktrees/prifly-185/apps/desktop-host/src/helper/match-pattern.ts
// (matchesPattern / allowedUrl and what they use), so this test needs no host dependency.
const PATTERN = /^(\*|https?):\/\/(\*\.[^/*]+|[^/*]+)(\/.*)$/;

function parsed(url: string): URL | null {
  try {
    return new URL(url);
  } catch (caught) {
    if (caught instanceof TypeError) return null;
    throw caught;
  }
}

function pathMatches(pattern: string, target: string): boolean {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(target);
}

function matchesPattern(pattern: string, url: string): boolean {
  const parts = PATTERN.exec(pattern);
  const target = parsed(url);
  if (parts === null || target === null) return false;
  const [, scheme, host, path] = parts;
  if (path === undefined || host === undefined) return false;
  const protocol = target.protocol.slice(0, -1);
  if (scheme === "*" ? protocol !== "http" && protocol !== "https" : protocol !== scheme)
    return false;
  const name = target.hostname;
  if (host.startsWith("*.")) {
    const base = host.slice(2).toLowerCase();
    if (name !== base && !name.endsWith(`.${base}`)) return false;
  } else if (name !== host.toLowerCase()) {
    return false;
  }
  return pathMatches(path, target.pathname + target.search);
}

function allowedUrl(patterns: readonly string[], url: string): boolean {
  return patterns.some((pattern) => matchesPattern(pattern, url));
}

const sites: string[] = manifest.helper.sites;

const REACHED: Record<string, string> = {
  origin: ORIGIN,
  "voyager api": `${ORIGIN}/voyager/api/me`,
  "login page": LOGIN_URL,
  "messaging page": MESSAGING_URL,
  "thread page": threadUrl("2-AbCd=="),
  "profile page": "https://www.linkedin.com/in/someone/",
  "search capture page": SEARCH_CAPTURE_URL,
  "profile capture page": PROFILE_CAPTURE_URL,
};

describe("manifest helper.sites", () => {
  test("every declared entry is a valid match pattern", () => {
    expect(sites.length).toBeGreaterThan(0);
    for (const site of sites) expect(PATTERN.test(site)).toBe(true);
  });

  for (const [what, url] of Object.entries(REACHED)) {
    test(`allows the ${what}: ${url}`, () => {
      expect(allowedUrl(sites, url)).toBe(true);
    });
  }

  test("the old bare host matches nothing", () => {
    expect(allowedUrl(["www.linkedin.com"], `${ORIGIN}/voyager/api/me`)).toBe(false);
    expect(allowedUrl(["www.linkedin.com"], MESSAGING_URL)).toBe(false);
  });

  test("does not allow another site", () => {
    expect(allowedUrl(sites, "https://www.example.com/")).toBe(false);
  });
});
