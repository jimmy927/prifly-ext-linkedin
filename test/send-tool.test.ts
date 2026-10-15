import { expect, test } from "bun:test";
import { extRig } from "./ext-rig";
import type { RecordedFetch } from "./fake-helper";
import { UNKNOWN } from "./fake-helper";

const THREAD = "2-FakeBlob0001AAAAAAAAAAAAAAAAAAAAAAAA";
const DRAFT = "Thanks Sofia, Thursday works.";

const isSend = (fetched: RecordedFetch) => fetched.request.url.includes("action=createMessage");

test("the confirm card shows the exact text, the recipient and the last three messages", async () => {
  const r = extRig();
  const out = await r.tool("linkedin_send_message", { thread: THREAD, text: DRAFT });
  expect(r.fake.confirms).toHaveLength(1);
  const [card] = r.fake.confirms;
  expect(card?.title).toBe("Send a LinkedIn message");
  expect(card?.summary).toBe("Send a LinkedIn message to Sofia Okafor 0017.");
  const content = card?.content ?? "";
  expect(content).toStartWith(
    `To: Sofia Okafor 0017\n\n${DRAFT}\n\nEarlier in the conversation:\n`,
  );
  expect(card?.details).toBe(`Thread: ${THREAD}`);
  const earlier = content.split("Earlier in the conversation:\n")[1]?.split("\n") ?? [];
  expect(earlier).toHaveLength(3);
  expect(earlier[0]).toStartWith("You (2025-01-31 12:53): Are you free for a short call");
  expect(out).toBe(`Sent to Sofia Okafor 0017 on LinkedIn:\n\n${DRAFT}`);
  const sends = r.helper.fetches.filter(isSend);
  expect(sends).toHaveLength(1);
  expect(JSON.parse(sends[0]?.request.body ?? "{}").message.body.text).toBe(DRAFT);
});

test("a cancelled card sends nothing: no createMessage fetch, and the answer says so", async () => {
  const r = extRig({ confirm: false });
  const out = await r.tool("linkedin_send_message", { thread: THREAD, text: DRAFT });
  expect(out).toBe("Not done: you cancelled");
  expect(r.helper.fetches.filter(isSend)).toHaveLength(0);
  expect(r.ctx.store.read("sent").entries).toEqual([]);
  expect(r.ctx.store.read("ledger").counts.send).toBe(0);
});

test("the same text to the same thread is refused for 12 hours, before the reader is asked", async () => {
  const r = extRig();
  await r.tool("linkedin_send_message", { thread: THREAD, text: DRAFT });
  r.time.advance(2 * 60_000);
  const again = await r.tool("linkedin_send_message", { thread: THREAD, text: DRAFT });
  expect(again).toContain("Not sent: The same text was already sent");
  expect(r.fake.confirms).toHaveLength(1);
  expect(r.helper.fetches.filter(isSend)).toHaveLength(1);
});

test("an unknown answer is reported as unknown and never retried", async () => {
  // The unknown answer is queued once the reader confirms, so it lands on the send itself.
  const later: { queue?: () => void } = {};
  const r = extRig({
    confirm: () => {
      later.queue?.();
      return true;
    },
  });
  later.queue = () => r.helper.queue(UNKNOWN);
  const out = await r.tool("linkedin_send_message", { thread: THREAD, text: DRAFT });
  expect(out).toContain("Unknown whether it was sent; check the thread before trying again");
  expect(r.helper.fetches.filter(isSend)).toHaveLength(1);
  expect(r.ctx.store.read("sent").entries).toMatchObject([{ state: "unknown" }]);
});

test("a thread that is not in the inbox is refused without a card", async () => {
  const r = extRig();
  const out = await r.tool("linkedin_send_message", { thread: "2-NoSuchThread", text: DRAFT });
  expect(out).toContain("Not sent: That thread is not in the inbox");
  expect(r.fake.confirms).toHaveLength(0);
});

test("a message needs a text and a recipient", async () => {
  const r = extRig();
  expect(await r.tool("linkedin_send_message", { thread: THREAD, text: " " })).toBe(
    "Not sent: there is no text.",
  );
  expect(await r.tool("linkedin_send_message", { text: DRAFT })).toBe(
    "Not sent: say which thread or profileUrl.",
  );
  expect(r.fake.confirms).toHaveLength(0);
});
