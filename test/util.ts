import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LinkedIn, type LinkedInOptions } from "../client";
import { StateStore } from "../state";
import { type FakeHelper, fakeHelper } from "./fake-helper";

/** A state store in a fresh temp folder. */
export function tempStore(): StateStore {
  return new StateStore(join(mkdtempSync(join(tmpdir(), "linkedin-state-")), "state"));
}

/** A local noon, so a test's day counters do not roll over mid-test. */
export const NOON = new Date(2026, 9, 12, 12, 0, 0).getTime();

export type Clock = { now: () => number; set: (ms: number) => void; advance: (ms: number) => void };

export function clock(start: number = NOON): Clock {
  let current = start;
  return {
    now: () => current,
    set: (ms) => {
      current = ms;
    },
    advance: (ms) => {
      current += ms;
    },
  };
}

/** Query ids found today: search aaa…, profile bbb…, feed ccc…, post-create ddd…. */
export function freshIds(store: StateStore, refreshedAt = 0): void {
  const entry = (id: string) => ({ id, foundAt: "2026-10-12", source: "test" });
  store.write("query-ids", {
    ids: {
      search: entry("a".repeat(32)),
      profile: entry("b".repeat(32)),
      feed: entry("c".repeat(32)),
      postCreate: entry("d".repeat(32)),
    },
    refreshedAt,
  });
}

export type Rig = { client: LinkedIn; fake: FakeHelper; store: StateStore; time: Clock };

/** A client over a fake Helper, a temp store and a clock the test moves. */
export function rig(options: Partial<LinkedInOptions> = {}, fake: FakeHelper = fakeHelper()): Rig {
  const store = options.store ?? tempStore();
  const time = clock();
  const ids = [..."abcdefghijklmnopqrstuvwxyz"].map(
    (letter) => `${letter.repeat(8)}-0000-4000-8000-000000000000`,
  );
  const client = new LinkedIn({
    helper: fake.api,
    store,
    now: time.now,
    newId: () => ids.shift() ?? crypto.randomUUID(),
    ...options,
  });
  return { client, fake, store, time };
}
