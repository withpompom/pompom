// Ask's thread store: ownership, the 7 days, the cap, revisions, and what forgetting does to it.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { MAX_THREADS, THREAD_MS, type ThreadOwner, type ThreadTurn } from "./ask-threads.ts";
import { Records } from "./records.ts";

let dir: string;
let records: Records;
const T0 = Date.UTC(2026, 9, 31, 12);
const me: ThreadOwner = { vault: "/v/one", client: "browser" };
const turn = (question: string, extra: Partial<ThreadTurn> = {}): ThreadTurn => ({
  question,
  answer: [{ text: "An answer." }],
  sources: [],
  sent: { passages: [] },
  private: false,
  screenshotDerived: false,
  at: T0,
  ...extra,
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-threads-"));
  records = new Records(join(dir, "cache"));
});
afterEach(() => {
  records.db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("ownership", () => {
  test("a thread is found only by the vault and client that began it", () => {
    const t = records.threads.create(me, T0);
    expect(records.threads.get(t.id, me, T0)?.id).toBe(t.id);
    expect(records.threads.get(t.id, { ...me, client: "terminal" }, T0)).toBeNull();
    expect(records.threads.get(t.id, { ...me, vault: "/v/two" }, T0)).toBeNull();
    expect(records.threads.list({ ...me, client: "terminal" }, T0)).toEqual([]);
    // Nothing of another owner changes either.
    expect(
      records.threads.addTurn(t.id, { ...me, client: "terminal" }, 0, turn("x"), T0),
    ).toBeNull();
    expect(records.threads.forget(t.id, { ...me, vault: "/v/two" })).toBe(false);
    expect(records.threads.get(t.id, me, T0)?.turns).toEqual([]);
  });
});

describe("seven days and fifty threads", () => {
  test("a thread lasts 7 days from its last turn, then is gone and swept", () => {
    const t = records.threads.create(me, T0);
    records.threads.addTurn(t.id, me, 0, turn("first"), T0 + THREAD_MS - 1);
    expect(records.threads.get(t.id, me, T0 + 2 * THREAD_MS - 2)).not.toBeNull();
    expect(records.threads.get(t.id, me, T0 + 2 * THREAD_MS)).toBeNull();
    expect(records.threads.sweep(T0 + 2 * THREAD_MS)).toBe(1);
    expect(records.db.prepare("select count(*) n from ask_threads").get()).toEqual({ n: 0 });
  });

  test("at most 50 a vault: the oldest unkept goes first, and another vault is untouched", () => {
    const other = records.threads.create({ ...me, vault: "/v/two" }, T0);
    const first = records.threads.create(me, T0);
    const kept = records.threads.create(me, T0 + 1);
    records.threads.setKept(kept.id, me, 0, "Answers/Kept.md", T0 + 2);
    for (let i = 0; i < MAX_THREADS - 1; i++) records.threads.create(me, T0 + 10 + i);
    expect(records.threads.get(first.id, me, T0 + 100)).toBeNull();
    expect(records.threads.get(kept.id, me, T0 + 100)).not.toBeNull();
    expect(records.threads.list(me, T0 + 100)).toHaveLength(MAX_THREADS);
    expect(records.threads.get(other.id, { ...me, vault: "/v/two" }, T0 + 100)).not.toBeNull();
  });
});

describe("revisions", () => {
  test("a turn is written only at the revision it began from", () => {
    const t = records.threads.create(me, T0);
    const a = records.threads.addTurn(t.id, me, t.revision, turn("one"), T0);
    expect(a?.revision).toBe(1);
    // A second completion that began at the old revision is refused and writes nothing.
    expect(records.threads.addTurn(t.id, me, t.revision, turn("two"), T0)).toBeNull();
    expect(records.threads.get(t.id, me, T0)?.turns.map((x) => x.question)).toEqual(["one"]);
  });

  test("a late completion cannot bring back a forgotten thread", () => {
    const t = records.threads.create(me, T0);
    expect(records.threads.forget(t.id, me)).toBe(true);
    expect(records.threads.addTurn(t.id, me, 0, turn("late"), T0)).toBeNull();
    expect(records.threads.list(me, T0)).toEqual([]);
  });

  test("privacy only moves toward private, and moves the revision", () => {
    const t = records.threads.create(me, T0);
    const a = records.threads.addTurn(t.id, me, 0, turn("one"), T0);
    const b = records.threads.markPrivate(t.id, me, [0, 5], T0);
    expect(b?.turns[0]?.private).toBe(true);
    expect(b?.revision).toBe((a?.revision ?? 0) + 1);
    // A completion that began before the mark cannot overwrite it.
    expect(records.threads.addTurn(t.id, me, a?.revision ?? 0, turn("two"), T0)).toBeNull();
    // Marking again changes nothing back; there is no way to clear it.
    expect(records.threads.markPrivate(t.id, me, [], T0)?.turns[0]?.private).toBe(true);
  });

  test("Keep is bound to the revision it checked", () => {
    const t = records.threads.create(me, T0);
    records.threads.markPrivate(t.id, me, [], T0);
    expect(records.threads.setKept(t.id, me, t.revision, "Answers/X.md", T0)).toBeNull();
    expect(records.threads.setKept(t.id, me, 1, "Answers/X.md", T0)?.kept).toBe("Answers/X.md");
  });

  test("one turn at a time", () => {
    const t = records.threads.create(me, T0);
    expect(records.threads.beginTurn(t.id)).toBe(true);
    expect(records.threads.beginTurn(t.id)).toBe(false);
    records.threads.endTurn(t.id);
    expect(records.threads.beginTurn(t.id)).toBe(true);
  });
});

describe("forgetting", () => {
  test("pompom forget removes a thread that names a forgotten note or holds a forgotten word", () => {
    const a = records.threads.create(me, T0);
    records.threads.addTurn(
      a.id,
      me,
      0,
      turn("what", { sources: [{ path: "Notes/Secret plan.md" }] }),
      T0,
    );
    const b = records.threads.create(me, T0);
    records.threads.addTurn(b.id, me, 0, turn("about the zyxquantum project"), T0);
    const c = records.threads.create(me, T0);
    records.threads.addTurn(c.id, me, 0, turn("nothing to do with it"), T0);
    const out = records.forget({ paths: ["Notes/Secret plan.md"], words: ["zyxquantum"] });
    expect(out.left).toBe(0);
    expect(records.threads.get(a.id, me, T0)).toBeNull();
    expect(records.threads.get(b.id, me, T0)).toBeNull();
    expect(records.threads.get(c.id, me, T0)).not.toBeNull();
  });
});
