import { expect, test } from "bun:test";
import { extRig } from "./ext-rig";
import type { RecordedFetch } from "./fake-helper";
import { UNKNOWN } from "./fake-helper";

const THREAD = "2-FakeBlob0001AAAAAAAAAAAAAAAAAAAAAAAA";
const DRAFT = "Thanks Sofia, Thursday works.";

const isSend = (fetched: RecordedFetch) => fetched.request.url.includes("action=createMessage");

test("the dialog shows the draft first, with the person and the last three messages", async () => {
  const r = extRig({ dialog: (spec) => spec.text });
  const out = await r.tool("linkedin_send_message", { thread: THREAD, text: DRAFT });
  expect(r.fake.dialogs).toHaveLength(1);
  const [dialog] = r.fake.dialogs;
  expect(dialog).toMatchObject({
    sessionId: "fake-session",
    title: "Send on LinkedIn to Sofia Okafor 0017",
    text: DRAFT,
    rows: 8,
    confirm: "Send on LinkedIn",
  });
  // The last three messages of the recorded thread, oldest of them first.
  const lines = (dialog?.description ?? "").split("\n");
  expect(lines).toHaveLength(3);
  expect(lines[2]).toContain("(2025-02-07");
  expect(lines[0]).toStartWith("You (2025-01-31 12:53): Are you free for a short call");
  expect(lines[1]).toContain("Elias Lindqvist (2025-01-31");
  expect(out).toStartWith("Sent to Sofia Okafor 0017 on LinkedIn:");
});

test("a cancelled dialog sends nothing: no createMessage fetch, and the reader's refusal is the answer", async () => {
  const r = extRig({ dialog: null });
  const out = await r.tool("linkedin_send_message", { thread: THREAD, text: DRAFT });
  expect(out).toBe("Not sent: the reader cancelled");
  expect(r.helper.fetches.filter(isSend)).toHaveLength(0);
  expect(r.ctx.store.read("sent").entries).toEqual([]);
  expect(r.ctx.store.read("ledger").counts.send).toBe(0);
});

test("the text the reader confirmed, edited, is what is sent, and the answer says so", async () => {
  const edited = "Thanks Sofia, Thursday at 10 works well for me.";
  const r = extRig({ dialog: edited });
  const out = await r.tool("linkedin_send_message", { thread: THREAD, text: DRAFT });
  const sends = r.helper.fetches.filter(isSend);
  expect(sends).toHaveLength(1);
  const body = sends[0]?.request.body ?? "";
  expect(body).toContain(edited);
  expect(body).not.toContain(DRAFT);
  expect(out).toContain(edited);
  expect(out).toContain("The reader edited your draft");
  expect(r.ctx.store.read("sent").entries).toMatchObject([{ state: "sent" }]);
});

test("an emptied dialog sends nothing", async () => {
  const r = extRig({ dialog: "   " });
  expect(await r.tool("linkedin_send_message", { thread: THREAD, text: DRAFT })).toBe(
    "Not sent: the reader emptied the text.",
  );
  expect(r.helper.fetches.filter(isSend)).toHaveLength(0);
});

test("the same text to the same thread is refused for 12 hours, before the reader is asked", async () => {
  const r = extRig();
  await r.tool("linkedin_send_message", { thread: THREAD, text: DRAFT });
  r.time.advance(2 * 60_000);
  const again = await r.tool("linkedin_send_message", { thread: THREAD, text: DRAFT });
  expect(again).toContain("Not sent: The same text was already sent");
  expect(r.fake.dialogs).toHaveLength(1);
  expect(r.helper.fetches.filter(isSend)).toHaveLength(1);
});

test("an unknown answer is reported as unknown and never retried", async () => {
  // The unknown answer is queued once the reader confirms, so it lands on the send itself.
  const later: { queue?: () => void } = {};
  const r = extRig({
    dialog: (spec) => {
      later.queue?.();
      return spec.text;
    },
  });
  later.queue = () => r.helper.queue(UNKNOWN);
  const out = await r.tool("linkedin_send_message", { thread: THREAD, text: DRAFT });
  expect(out).toContain("Unknown whether it was sent; check the thread before trying again");
  expect(r.helper.fetches.filter(isSend)).toHaveLength(1);
  expect(r.ctx.store.read("sent").entries).toMatchObject([{ state: "unknown" }]);
});

test("a thread that is not in the inbox is refused without a dialog", async () => {
  const r = extRig();
  const out = await r.tool("linkedin_send_message", { thread: "2-NoSuchThread", text: DRAFT });
  expect(out).toContain("Not sent: That thread is not in the inbox");
  expect(r.fake.dialogs).toHaveLength(0);
});

test("a message needs a text and a recipient", async () => {
  const r = extRig();
  expect(await r.tool("linkedin_send_message", { thread: THREAD, text: " " })).toBe(
    "Not sent: there is no text.",
  );
  expect(await r.tool("linkedin_send_message", { text: DRAFT })).toBe(
    "Not sent: say which thread or profileUrl.",
  );
  expect(r.fake.dialogs).toHaveLength(0);
});
