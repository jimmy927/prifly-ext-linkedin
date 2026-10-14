import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionModule } from "@prifly/extension-api";
import * as extension from "../index";
import { TOOL_NAMES } from "./ext-rig";
import { fakeApi } from "./fake-api";
import { fakeHelper } from "./fake-helper";

// The module is what prifly imports: it must fit the contract as a whole.
const module: ExtensionModule = extension;

let stop: (() => void) | undefined;
afterEach(() => stop?.());

function activated(state: "offline" | "connected" = "offline") {
  const helper = fakeHelper({ status: { state } });
  const fake = fakeApi({
    helper: helper.api,
    folder: mkdtempSync(join(tmpdir(), "linkedin-index-")),
  });
  stop = module.activate(fake.api) as () => void;
  return { fake, helper };
}

test("activate sets the pacing, registers the tools and writes the status line", () => {
  const { fake, helper } = activated();
  expect(helper.paced).toEqual([
    { site: "linkedin", options: { gapMs: 25_000, jitter: 0.2, maxPerHour: 60 } },
    { site: "licdn", options: { gapMs: 1_000, jitter: 0.2, maxPerHour: 120 } },
  ]);
  expect(fake.tools().map((tool) => tool.name)).toEqual(TOOL_NAMES);
  expect(fake.statuses.at(-1)).toBe("prifly Helper offline");
});

test("the module exports only activate: no launcher, chip or action hooks", () => {
  expect(Object.keys(extension)).toEqual(["activate"]);
});

test("activate shows nothing in sessions or the status bar and sets no launcher flag", async () => {
  const { fake, helper } = activated("connected");
  helper.setStatus({ state: "offline" });
  await Bun.sleep(0);
  expect(fake.shown).toEqual([]);
  expect(fake.flags.size).toBe(0);
  expect(helper.forbidden).toEqual([]);
});

test("the Helper coming back redraws the status line", () => {
  const { fake, helper } = activated();
  helper.setStatus({ state: "needs-pairing" });
  expect(fake.statuses.at(-1)).toBe("prifly Helper needs pairing");
});

test("without a Helper on the api the extension still loads, and says so", () => {
  const fake = fakeApi({ folder: mkdtempSync(join(tmpdir(), "linkedin-index-")) });
  stop = module.activate(fake.api) as () => void;
  expect(fake.logs.map((entry) => entry.event)).toContain("no_helper");
  expect(fake.statuses.at(-1)).toBe("prifly Helper not installed");
  expect(fake.shown).toEqual([]);
});

test("the manifest: the Helper sites, the settings, and no launcher, panel or connection", () => {
  const manifest = JSON.parse(
    readFileSync(join(import.meta.dir, "..", "prifly-extension.json"), "utf8"),
  );
  expect(manifest.helper.sites).toEqual([
    "https://www.linkedin.com/*",
    "https://static.licdn.com/*",
  ]);
  expect(manifest.helper.why.length).toBeGreaterThan(20);
  expect(manifest.launch).toBeUndefined();
  expect(manifest.show).toBeUndefined();
  expect(manifest.flag).toBeUndefined();
  expect(manifest.connections).toBeUndefined();
  expect(manifest.panels).toBeUndefined();
  expect(manifest.prompt).toBe("prompt.md");
  const byId = Object.fromEntries(manifest.settings.map((s: { id: string }) => [s.id, s]));
  expect(Object.keys(byId)).toEqual(["profileViewsPerDay", "searchesPerDay"]);
  expect(byId["profileViewsPerDay"]).toMatchObject({ default: 10, max: 30 });
  expect(byId["searchesPerDay"]).toMatchObject({ default: 20, max: 50 });
});
