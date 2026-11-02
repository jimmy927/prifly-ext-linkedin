/**
 * Every write goes through the confirm card first: a cancelled card answers
 * "Not done: you cancelled" and nothing but reads went to LinkedIn; a
 * confirmed one makes the write only after the card was answered.
 */

import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConfirmSpec } from "@prifly/extension-api";
import { extRig } from "./ext-rig";
import { DEFAULT_ROUTES, includes, type RecordedFetch, type Route } from "./fake-helper";
import { freshIds } from "./util";

const THREAD = "2-FakeBlob0001AAAAAAAAAAAAAAAAAAAAAAAA";

const IMAGE = join(mkdtempSync(join(tmpdir(), "linkedin-image-")), "cat.png");
writeFileSync(IMAGE, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]));

type CardImage = { mimeType: string; bytes: Uint8Array; name?: string };

const WRITE_ROUTES: Route[] = [
  {
    when: includes("verifyQuotaAndCreateV2"),
    reply: { body: { value: { invitationUrn: "urn:li:fsd_invitation:7000000000000000001" } } },
  },
  {
    when: includes("voyagerVideoDashMediaUploadMetadata?action=upload"),
    reply: {
      body: {
        data: {
          value: {
            urn: "urn:li:digitalmediaAsset:FakeAsset",
            singleUploadUrl:
              "https://www.linkedin.com/dms-uploads/sp/v2/FakeAsset/feedshare-uploadedImage/0",
            singleUploadHeaders: { "media-type-family": "STILLIMAGE" },
          },
        },
      },
    },
  },
  { when: includes("/dms-uploads/"), reply: { status: 201, body: "" } },
  {
    when: includes("graphql?action=execute"),
    reply: { body: { data: { entityUrn: "urn:li:share:7000000000000000002" } } },
  },
  { when: includes("/voyager/api/someAction"), reply: { body: { value: "done" } } },
  ...DEFAULT_ROUTES,
];

type WriteCase = {
  tool: string;
  args: Record<string, unknown>;
  isWrite: (f: RecordedFetch) => boolean;
  /** What the reader must read on the card, in its content. */
  human: string[];
};

const CASES: WriteCase[] = [
  {
    tool: "linkedin_send_message",
    args: { thread: THREAD, text: "Thursday works." },
    isWrite: (f) => f.request.url.includes("action=createMessage"),
    human: ["Sofia Okafor 0017", "Thursday works."],
  },
  {
    tool: "linkedin_send_invitation",
    args: { profileUrl: "https://www.linkedin.com/in/elin-sjoberg-demo/", note: "Hi Elin" },
    isWrite: (f) => f.request.url.includes("verifyQuotaAndCreateV2"),
    human: ["Elin Sjöberg", "Hi Elin"],
  },
  {
    tool: "linkedin_create_post",
    args: { text: "Hello LinkedIn", imagePath: IMAGE },
    isWrite: (f) => f.request.method !== "GET",
    human: ["Hello LinkedIn", "one image attached"],
  },
  {
    tool: "linkedin_api",
    args: { method: "POST", path: "/voyager/api/someAction?action=go", body: { a: 1 } },
    isWrite: (f) => f.request.url.includes("someAction"),
    human: ["Sends data with these fields: a."],
  },
];

function rigFor(confirm: boolean | ((spec: ConfirmSpec) => boolean)) {
  const r = extRig({ confirm, routes: WRITE_ROUTES });
  freshIds(r.ctx.store);
  return r;
}

for (const each of CASES) {
  test(`${each.tool}: the card reads as one plain sentence, the human text in content, ids and JSON only in details`, async () => {
    const r = rigFor(true);
    await r.tool(each.tool, each.args);
    const [card] = r.fake.confirms;
    const shown = `${card?.summary}\n${card?.content}`;
    expect(card?.summary).toMatch(/^[^\n]+\.$/);
    for (const part of each.human) expect(card?.content).toContain(part);
    expect(shown).not.toMatch(/https?:\/\/|urn:li:|[{}[\]]|2-FakeBlob/);
    expect(card?.details ?? "").not.toBe("");
  });

  test(`${each.tool}: a cancelled card answers "Not done: you cancelled" and makes no write`, async () => {
    const r = rigFor(false);
    expect(await r.tool(each.tool, each.args)).toBe("Not done: you cancelled");
    expect(r.fake.confirms).toHaveLength(1);
    expect(r.helper.fetches.filter(each.isWrite)).toEqual([]);
    expect(r.helper.fetches.filter((f) => f.request.method !== "GET")).toEqual([]);
  });

  test(`${each.tool}: the write goes only after the reader confirmed`, async () => {
    let writesWhenAsked = -1;
    const r = rigFor(() => {
      writesWhenAsked = r.helper.fetches.filter(each.isWrite).length;
      return true;
    });
    const out = await r.tool(each.tool, each.args);
    expect(out).not.toContain("Not done");
    expect(writesWhenAsked).toBe(0);
    expect(r.helper.fetches.filter(each.isWrite).length).toBeGreaterThan(0);
  });
}

test("the post card shows the exact text, the image and the audience; the post carries the uploaded image", async () => {
  const r = rigFor(true);
  const out = await r.tool("linkedin_create_post", {
    text: "Hello LinkedIn",
    imagePath: IMAGE,
    visibility: "connections",
  });
  expect(r.fake.confirms[0]).toMatchObject({
    title: "Publish a LinkedIn post",
    summary: "Publish a LinkedIn post for your connections, with one image.",
    content: "Hello LinkedIn\n\nVisible to: your connections\nImage: one image attached",
    details: `Image: ${IMAGE} (8 bytes)`,
  });
  const put = r.helper.fetches.find((f) => f.request.method === "PUT");
  expect(put?.request.headers?.["media-type-family"]).toBe("STILLIMAGE");
  expect(Buffer.from(put?.request.bodyBase64 ?? "", "base64")).toEqual(
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]),
  );
  const create = r.helper.fetches.find((f) => f.request.url.includes("action=execute"));
  expect(create?.request.url).toContain(
    `queryId=voyagerContentcreationDashShares.${"d".repeat(32)}`,
  );
  const post = JSON.parse(create?.request.body ?? "{}").variables.post;
  expect(post.media).toEqual({ category: "IMAGE", mediaUrn: "urn:li:digitalmediaAsset:FakeAsset" });
  expect(post.visibilityDataUnion).toEqual({ visibilityType: "CONNECTIONS_ONLY" });
  expect(out).toBe("Posted on LinkedIn (urn:li:share:7000000000000000002):\n\nHello LinkedIn");
  expect(r.ctx.store.read("ledger").counts.post).toBe(1);
});

test("the invitation card names the person and the exact note; the request is ODI's", async () => {
  const r = rigFor(true);
  const out = await r.tool("linkedin_send_invitation", {
    profileUrl: "https://www.linkedin.com/in/elin-sjoberg-demo/",
    note: "Hi Elin",
  });
  expect(r.fake.confirms[0]?.summary).toBe("Send a LinkedIn invitation to Elin Sjöberg.");
  expect(r.fake.confirms[0]?.content).toContain("Note:\nHi Elin");
  expect(r.fake.confirms[0]?.details).toContain(
    "Profile: https://www.linkedin.com/in/elin-sjoberg-demo/",
  );
  const sent = r.helper.fetches.find((f) => f.request.url.includes("verifyQuotaAndCreateV2"));
  expect(JSON.parse(sent?.request.body ?? "{}")).toEqual({
    invitee: {
      inviteeUnion: { memberProfile: "urn:li:fsd_profile:ACoAAFakeSearch0001AAAAAAAAAAAAAAAAAAA" },
    },
    customMessage: "Hi Elin",
  });
  expect(out).toBe("Invitation sent to Elin Sjöberg with the note:\n\nHi Elin");
});

test("a post without an image says so on the card", async () => {
  const r = rigFor(true);
  await r.tool("linkedin_create_post", { text: "Just words" });
  expect(r.fake.confirms[0]).toMatchObject({
    summary: "Publish a LinkedIn post for anyone on LinkedIn.",
    content: "Just words\n\nVisible to: anyone on LinkedIn\nImage: none",
    details: "No image.",
  });
});

test("a post with an image puts that picture on its plain confirm card", async () => {
  const r = rigFor(true);
  await r.tool("linkedin_create_post", { text: "Hello", imagePath: IMAGE });
  const images = (r.fake.confirms[0] as { images?: CardImage[] }).images;
  expect(images).toHaveLength(1);
  expect(images?.[0]?.mimeType).toBe("image/png");
  expect(images?.[0]?.name).toBe("cat.png");
  expect(Array.from(images?.[0]?.bytes ?? [])).toEqual([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
});

test("a text-only post, a message and an invitation carry no images", async () => {
  const r = rigFor(true);
  await r.tool("linkedin_create_post", { text: "Just words" });
  await r.tool("linkedin_send_message", { thread: THREAD, text: "Hi" });
  await r.tool("linkedin_send_invitation", {
    profileUrl: "https://www.linkedin.com/in/elin-sjoberg-demo/",
    note: "Hi Elin",
  });
  expect(r.fake.confirms).toHaveLength(3);
  for (const card of r.fake.confirms) expect("images" in card).toBe(false);
});

test("an invitation without a note says so on the card", async () => {
  const r = rigFor(true);
  await r.tool("linkedin_send_invitation", {
    profileUrl: "https://www.linkedin.com/in/elin-sjoberg-demo/",
  });
  expect(r.fake.confirms[0]?.content).toEndWith("Note:\n(none)");
});

test("an invitation note over 200 characters is refused before any card", async () => {
  const r = rigFor(true);
  const out = await r.tool("linkedin_send_invitation", {
    profileUrl: "https://www.linkedin.com/in/elin-sjoberg-demo/",
    note: "x".repeat(201),
  });
  expect(out).toContain("at most 200");
  expect(r.fake.confirms).toHaveLength(0);
});

test("linkedin_api: a GET runs at once without a card", async () => {
  const r = rigFor(false);
  const out = await r.tool("linkedin_api", { path: "/voyager/api/me" });
  expect(out).toStartWith("HTTP 200\n\n");
  expect(r.fake.confirms).toHaveLength(0);
});

test("a prifly without api.confirm writes nothing", async () => {
  const r = rigFor(true);
  (r.fake.api as { confirm?: unknown }).confirm = undefined;
  expect(await r.tool("linkedin_create_post", { text: "Hello" })).toBe("Not done: you cancelled");
  expect(r.helper.fetches.filter((f) => f.request.method !== "GET")).toEqual([]);
});
