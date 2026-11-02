/**
 * The editable confirm card (`api.confirmEdit`, feature "confirm-edit"): what
 * the reader leaves in the text area is exactly what goes out, every guard
 * runs on that text, and a prifly without the feature keeps today's card.
 */

import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extRig } from "./ext-rig";
import { DEFAULT_ROUTES, includes, type RecordedFetch, type Route } from "./fake-helper";
import { freshIds } from "./util";

const THREAD = "2-FakeBlob0001AAAAAAAAAAAAAAAAAAAAAAAA";
const PROFILE = "https://www.linkedin.com/in/elin-sjoberg-demo/";

const ROUTES: Route[] = [
  {
    when: includes("verifyQuotaAndCreateV2"),
    reply: { body: { value: { invitationUrn: "urn:li:fsd_invitation:7000000000000000001" } } },
  },
  {
    when: includes("graphql?action=execute"),
    reply: { body: { data: { entityUrn: "urn:li:share:7000000000000000002" } } },
  },
  ...DEFAULT_ROUTES,
];

const isMessage = (f: RecordedFetch) => f.request.url.includes("action=createMessage");
const isInvite = (f: RecordedFetch) => f.request.url.includes("verifyQuotaAndCreateV2");
const isPost = (f: RecordedFetch) => f.request.url.includes("action=execute");

function rig(confirmEdit: string | null | ((content: string) => string | null)) {
  const r = extRig({ confirmEdit, routes: ROUTES });
  freshIds(r.ctx.store);
  return r;
}

// linkedin_send_message

test("message: the edited text goes out, and the answer says the reader edited it", async () => {
  const r = rig("Thursday at 10 works better.");
  const out = await r.tool("linkedin_send_message", { thread: THREAD, text: "Thursday works." });
  expect(r.fake.confirms).toHaveLength(0);
  expect(r.fake.editConfirms).toHaveLength(1);
  expect(r.fake.editConfirms[0]?.content).toBe("Thursday works.");
  expect(r.fake.editConfirms[0]?.details).toContain("Earlier in the conversation:");
  const sends = r.helper.fetches.filter(isMessage);
  expect(sends).toHaveLength(1);
  expect(JSON.parse(sends[0]?.request.body ?? "{}").message.body.text).toBe(
    "Thursday at 10 works better.",
  );
  expect(out).toContain("The reader edited the text");
  expect(out).toEndWith("Thursday at 10 works better.");
});

test("message: left unedited it goes out unchanged and answers as before", async () => {
  const r = rig((content) => content);
  const out = await r.tool("linkedin_send_message", { thread: THREAD, text: "Thursday works." });
  expect(out).toBe("Sent to Sofia Okafor 0017 on LinkedIn:\n\nThursday works.");
  const sends = r.helper.fetches.filter(isMessage);
  expect(JSON.parse(sends[0]?.request.body ?? "{}").message.body.text).toBe("Thursday works.");
});

test("message: Cancel (null) sends nothing", async () => {
  const r = rig(null);
  expect(await r.tool("linkedin_send_message", { thread: THREAD, text: "Hi" })).toBe(
    "Not done: you cancelled",
  );
  expect(r.helper.fetches.filter(isMessage)).toHaveLength(0);
  expect(r.ctx.store.read("sent").entries).toEqual([]);
});

test("message: an emptied text is refused and nothing is sent", async () => {
  const r = rig("   \n ");
  const out = await r.tool("linkedin_send_message", { thread: THREAD, text: "Hi" });
  expect(out).toStartWith("Not sent: you emptied the text");
  expect(r.helper.fetches.filter(isMessage)).toHaveLength(0);
});

test("message: the 12 h duplicate guard applies to the edited text", async () => {
  const r = rig("Edited text.");
  await r.tool("linkedin_send_message", { thread: THREAD, text: "First draft" });
  r.time.advance(2 * 60_000);
  const again = await r.tool("linkedin_send_message", { thread: THREAD, text: "Other draft" });
  expect(again).toContain("Not sent: The same text was already sent");
  expect(r.helper.fetches.filter(isMessage)).toHaveLength(1);
});

test("message: without confirmEdit the plain card is used, as today", async () => {
  const r = extRig({ routes: ROUTES });
  const out = await r.tool("linkedin_send_message", { thread: THREAD, text: "Thursday works." });
  expect(r.fake.confirms).toHaveLength(1);
  expect(r.fake.confirms[0]?.content).toStartWith("To: Sofia Okafor 0017\n\nThursday works.");
  expect(out).toBe("Sent to Sofia Okafor 0017 on LinkedIn:\n\nThursday works.");
});

test("message: a confirmEdit method without the feature listed is not used", async () => {
  const r = rig("Edited");
  (r.fake.api as unknown as { features: string[] }).features = ["confirm"];
  const out = await r.tool("linkedin_send_message", { thread: THREAD, text: "Plain" });
  expect(r.fake.editConfirms).toHaveLength(0);
  expect(r.fake.confirms).toHaveLength(1);
  expect(out).toContain("Plain");
});

// linkedin_send_invitation

test("invitation: the edited note goes out and the answer says so", async () => {
  const r = rig("Hi Elin, from the meetup.");
  const out = await r.tool("linkedin_send_invitation", { profileUrl: PROFILE, note: "Hi Elin" });
  expect(r.fake.editConfirms[0]?.content).toBe("Hi Elin");
  const sent = r.helper.fetches.find(isInvite);
  expect(JSON.parse(sent?.request.body ?? "{}").customMessage).toBe("Hi Elin, from the meetup.");
  expect(out).toContain("The reader edited the note");
  expect(out).toEndWith("Hi Elin, from the meetup.");
});

test("invitation: unedited goes out unchanged and answers as before", async () => {
  const r = rig((content) => content);
  const out = await r.tool("linkedin_send_invitation", { profileUrl: PROFILE, note: "Hi Elin" });
  expect(out).toBe("Invitation sent to Elin Sjöberg with the note:\n\nHi Elin");
});

test("invitation: Cancel (null) sends nothing", async () => {
  const r = rig(null);
  const out = await r.tool("linkedin_send_invitation", { profileUrl: PROFILE, note: "Hi" });
  expect(out).toBe("Not done: you cancelled");
  expect(r.helper.fetches.filter(isInvite)).toHaveLength(0);
});

test("invitation: a note edited past 200 characters is refused and nothing is sent", async () => {
  const r = rig("x".repeat(201));
  const out = await r.tool("linkedin_send_invitation", { profileUrl: PROFILE, note: "Hi" });
  expect(out).toContain("at most 200");
  expect(r.helper.fetches.filter(isInvite)).toHaveLength(0);
  expect(r.ctx.store.read("ledger").counts.invite).toBe(0);
});

test("invitation: an emptied note is valid, sends none and the answer says so", async () => {
  const r = rig("  ");
  const out = await r.tool("linkedin_send_invitation", { profileUrl: PROFILE, note: "Hi Elin" });
  const sent = r.helper.fetches.find(isInvite);
  expect(JSON.parse(sent?.request.body ?? "{}").customMessage).toBeUndefined();
  expect(out).toContain("without a note");
});

test("invitation: without confirmEdit the plain card is used, as today", async () => {
  const r = extRig({ routes: ROUTES });
  await r.tool("linkedin_send_invitation", { profileUrl: PROFILE, note: "Hi Elin" });
  expect(r.fake.confirms[0]?.content).toEndWith("Note:\nHi Elin");
  expect(r.fake.editConfirms).toHaveLength(0);
});

// linkedin_create_post

test("post: the edited text is posted and the answer says so", async () => {
  const r = rig("Hello, edited.");
  const out = await r.tool("linkedin_create_post", { text: "Hello" });
  expect(r.fake.editConfirms[0]?.content).toBe("Hello");
  expect(r.fake.editConfirms[0]?.summary).toContain("anyone on LinkedIn");
  const create = r.helper.fetches.find(isPost);
  expect(JSON.parse(create?.request.body ?? "{}").variables.post.commentary.text).toBe(
    "Hello, edited.",
  );
  expect(out).toContain("The reader edited the text");
  expect(out).toEndWith("Hello, edited.");
});

test("post: unedited is posted unchanged and answers as before", async () => {
  const r = rig((content) => content);
  const out = await r.tool("linkedin_create_post", { text: "Hello" });
  expect(out).toBe("Posted on LinkedIn (urn:li:share:7000000000000000002):\n\nHello");
});

test("post: Cancel (null) posts nothing", async () => {
  const r = rig(null);
  expect(await r.tool("linkedin_create_post", { text: "Hello" })).toBe("Not done: you cancelled");
  expect(r.helper.fetches.filter(isPost)).toHaveLength(0);
});

test("post: an emptied text is refused and nothing is posted", async () => {
  const r = rig("");
  const out = await r.tool("linkedin_create_post", { text: "Hello" });
  expect(out).toStartWith("Not posted: you emptied the text");
  expect(r.helper.fetches.filter(isPost)).toHaveLength(0);
  expect(r.ctx.store.read("ledger").counts.post).toBe(0);
});

test("post: without confirmEdit the plain card is used, as today", async () => {
  const r = extRig({ routes: ROUTES });
  await r.tool("linkedin_create_post", { text: "Just words" });
  expect(r.fake.confirms[0]?.content).toBe(
    "Just words\n\nVisible to: anyone on LinkedIn\nImage: none",
  );
});

type CardImages = { images?: { mimeType: string; bytes: Uint8Array; name?: string }[] };

test("post: the editable card carries the image; a text post, message and invitation carry none", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "linkedin-edit-image-")), "dog.jpg");
  const bytes = [0xff, 0xd8, 0xff, 9, 8];
  writeFileSync(path, Buffer.from(bytes));
  const r = rig((content) => content);
  await r.tool("linkedin_create_post", { text: "Hello", imagePath: path });
  const images = (r.fake.editConfirms[0] as CardImages).images;
  expect(images).toHaveLength(1);
  expect(images?.[0]?.mimeType).toBe("image/jpeg");
  expect(images?.[0]?.name).toBe("dog.jpg");
  expect(Array.from(images?.[0]?.bytes ?? [])).toEqual(bytes);
  r.time.advance(2 * 60_000);
  await r.tool("linkedin_create_post", { text: "Just words" });
  await r.tool("linkedin_send_message", { thread: THREAD, text: "Hi" });
  await r.tool("linkedin_send_invitation", { profileUrl: PROFILE, note: "Hi Elin" });
  expect(r.fake.editConfirms).toHaveLength(4);
  for (const card of r.fake.editConfirms.slice(1)) expect("images" in card).toBe(false);
});

// linkedin_api keeps the plain card

test("linkedin_api: a raw write keeps the plain confirm even with confirmEdit", async () => {
  const r = rig("never used");
  await r.tool("linkedin_api", {
    method: "POST",
    path: "/voyager/api/someAction?action=go",
    body: { a: 1 },
  });
  expect(r.fake.editConfirms).toHaveLength(0);
  expect(r.fake.confirms).toHaveLength(1);
});
