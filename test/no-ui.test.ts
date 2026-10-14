/**
 * The plugin is a toolbox: it reads LinkedIn only through `helper.fetch` and
 * shows nothing of its own. These read the sources themselves, so a later
 * change that opens a tab, runs page code or brings back a launcher, chip or
 * flag fails here.
 */

import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { extRig, TOOL_NAMES } from "./ext-rig";

const ROOT = join(import.meta.dir, "..");
const SOURCES = readdirSync(ROOT).filter((name) => name.endsWith(".ts"));

/** A source without its comments, so a comment may still name what the code must not do. */
function code(name: string): string {
  return readFileSync(join(ROOT, name), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

const FORBIDDEN: [string, RegExp][] = [
  ["helper.run", /\.run\s*\(/],
  ["helper.tab", /\.tab\s*\(/],
  ["helper.screenshot", /\.screenshot\s*\(/],
  ["api.openUrl", /\.openUrl\s*\(/],
  ["api.show", /\.show\s*\(/],
  ["api.flag", /\.flag\s*\(/],
  ["api.dialog", /\.dialog\s*\(/],
  ["api.start", /api\.start\s*\(/],
  ["page code", /document\.querySelector|innerText|performance\.getEntries/],
];

test("there are sources to check", () => {
  expect(SOURCES).toContain("client.ts");
  expect(SOURCES).toContain("index.ts");
});

for (const [what, pattern] of FORBIDDEN) {
  test(`no source calls ${what}`, () => {
    const offenders = SOURCES.filter((name) => pattern.test(code(name)));
    expect(offenders).toEqual([]);
  });
}

test("index.ts exports activate only: no launch, open, choices, launched or action hooks", () => {
  const index = code("index.ts");
  expect([...index.matchAll(/export\s+(?:async\s+)?function\s+(\w+)/g)].map((m) => m[1])).toEqual([
    "activate",
  ]);
  for (const word of ["launch", "choices", "show", "flag", "board", "chip"]) {
    expect(index.toLowerCase()).not.toContain(word);
  }
});

test("the manifest declares no launch, show or flag", () => {
  const manifest = readFileSync(join(ROOT, "prifly-extension.json"), "utf8");
  expect(manifest).not.toMatch(/"launch"|"show"|"flag"/);
});

test("running every tool never asks the Helper for a tab, a page script or a screenshot", async () => {
  const r = extRig();
  for (const name of TOOL_NAMES)
    await r.tool(name, {
      text: "x",
      url: "x",
      path: "/voyager/api/me",
      keywords: "x",
      thread: "x",
      profileUrl: "x",
    });
  expect(r.helper.forbidden).toEqual([]);
  expect(r.helper.fetches.length).toBeGreaterThan(0);
});
