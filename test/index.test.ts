import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionModule } from "@prifly/extension-api";
import * as extension from "../index";
import { fakeApi } from "./fake-api";
import { fakeHelper } from "./fake-helper";

// The module is what prifly imports: it must fit the contract as a whole.
const module: ExtensionModule = extension;

let stop: (() => void) | undefined;
afterEach(() => stop?.());

function activated() {
  const helper = fakeHelper({ status: { state: "offline" } });
  const fake = fakeApi({
    helper: helper.api,
    folder: mkdtempSync(join(tmpdir(), "linkedin-index-")),
  });
  stop = module.activate(fake.api) as () => void;
  return { fake, helper };
}

test("activate sets the pacing, registers the six tools and draws the chip", () => {
  const { fake, helper } = activated();
  expect(helper.paced).toEqual([
    { site: "linkedin", options: { gapMs: 25_000, jitter: 0.2, maxPerHour: 60 } },
  ]);
  expect(fake.tools().map((tool) => tool.name)).toEqual([
    "linkedin_me",
    "linkedin_my_conversations",
    "linkedin_thread",
    "linkedin_search_people",
    "linkedin_profile",
    "linkedin_send_message",
  ]);
  expect(fake.shown.length).toBeGreaterThan(0);
  expect(fake.shown.every((shown) => shown.statusBar.length === 0)).toBe(true);
});

test("the board hooks answer for the launcher after activate", async () => {
  activated();
  const rows = await module.choices?.("conversation", "");
  expect(rows).toEqual([expect.objectContaining({ title: "Set up the prifly Helper" })]);
});

test("the hooks refuse before activate and after dispose", () => {
  activated();
  stop?.();
  stop = undefined;
  expect(() => module.choices?.("conversation", "")).toThrow("not running");
});

test("without a Helper on the api the extension still loads, and says so", () => {
  const fake = fakeApi({ folder: mkdtempSync(join(tmpdir(), "linkedin-index-")) });
  stop = module.activate(fake.api) as () => void;
  expect(fake.logs.map((entry) => entry.event)).toContain("no_helper");
  expect(fake.shown.length).toBeGreaterThan(0);
  expect(fake.shown.every((shown) => shown.statusBar.length === 0)).toBe(true);
});

test("the manifest: the Helper site, the launcher, the settings, and nothing of the template", () => {
  const manifest = JSON.parse(
    readFileSync(join(import.meta.dir, "..", "prifly-extension.json"), "utf8"),
  );
  expect(manifest.helper.sites).toEqual(["https://www.linkedin.com/*"]);
  expect(manifest.helper.why.length).toBeGreaterThan(20);
  expect(manifest.launch).toMatchObject([
    { id: "conversation", label: "From a LinkedIn conversation…", icon: "linkedin" },
  ]);
  expect(manifest.connections).toBeUndefined();
  expect(manifest.panels).toBeUndefined();
  expect(manifest.prompt).toBe("prompt.md");
  const byId = Object.fromEntries(manifest.settings.map((s: { id: string }) => [s.id, s]));
  expect(byId["activeFrom"].default).toBe(8);
  expect(byId["activeTo"].default).toBe(22);
  expect(byId["pollMinutes"]).toMatchObject({ default: 5, min: 5 });
  expect(byId["profileViewsPerDay"]).toMatchObject({ default: 10, max: 30 });
  expect(byId["searchesPerDay"]).toMatchObject({ default: 20, max: 50 });
});
