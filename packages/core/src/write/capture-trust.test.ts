// What the capture queue asks of the journal (docs/capture-step2-plan.md parts A and D): every
// change under a capture's keys by a prefix, the records file's own id, the highest change id ever
// given and the highest one prune or forget removed, and a change fenced by a precondition asked
// under the writer's lock.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { journalOf } from "../capture/settle.ts";
import { Vault } from "../vault/vault.ts";
import { VaultLock } from "./lock.ts";
import { VaultWriter } from "./writer.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-capture-trust-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

function fresh() {
  const dir = mkdtempSync(join(work, "v-"));
  const root = join(dir, "vault");
  mkdirSync(root, { recursive: true });
  const cache = join(dir, "cache");
  return { root, cache, writer: new VaultWriter(new Vault(root), cache) };
}

const make = (w: VaultWriter, path: string, key?: string) =>
  w.change({
    kind: "test",
    author: "Me",
    reason: "test",
    ops: [{ op: "create", path, content: "x\n" }],
    ...(key ? { key } : {}),
  });

describe("the journal for captures", () => {
  test("changes under a prefix, and no other capture's", () => {
    const { writer } = fresh();
    make(writer, "a.md", "capture:aaaaaaaaaaaaaaaa:1:1");
    make(writer, "b.md", "capture:aaaaaaaaaaaaaaaa:1:2");
    make(writer, "c.md", "capture:aaaaaaaaaaaaaaab:1:1");
    make(writer, "d.md");
    const got = writer.changesKeyed("capture:aaaaaaaaaaaaaaaa:");
    expect(got.map((c) => c.key)).toEqual([
      "capture:aaaaaaaaaaaaaaaa:1:1",
      "capture:aaaaaaaaaaaaaaaa:1:2",
    ]);
    expect(got.every((c) => c.state === "done")).toBe(true);
    writer.close();
  });

  test("the records id stays with its file and differs for a new one", () => {
    const { root, cache, writer } = fresh();
    const id = writer.records.recordsId();
    expect(id).toMatch(/^[0-9a-f]{24}$/);
    writer.close();
    const again = new VaultWriter(new Vault(root), cache);
    expect(again.records.recordsId()).toBe(id);
    again.close();
    rmSync(cache, { recursive: true, force: true });
    const anew = new VaultWriter(new Vault(root), cache);
    expect(anew.records.recordsId()).not.toBe(id);
    anew.close();
  });

  test("the highest change id survives a removal; forget raises the removed mark", () => {
    const { writer } = fresh();
    make(writer, "a.md");
    const last = make(writer, "secret plan.md").id;
    expect(writer.records.highestChangeId()).toBe(last);
    expect(writer.records.prunedThroughId()).toBe(0);
    writer.records.forget({ words: ["secret plan"] });
    expect(writer.records.prunedThroughId()).toBe(last);
    expect(writer.records.highestChangeId()).toBe(last);
    writer.close();
  });

  test("prune raises the removed mark to the newest change it let go", () => {
    const { writer } = fresh();
    const first = make(writer, "a.md").id;
    make(writer, "b.md");
    writer.records.db
      .prepare("update changes set checkpointed = 1, at = 1 where id = ?")
      .run(first);
    writer.records.prune(10);
    expect(writer.records.prunedThroughId()).toBe(first);
    writer.close();
  });

  test("a precondition that says no writes nothing", () => {
    const { root, writer } = fresh();
    let asked = 0;
    expect(() =>
      writer.change({
        kind: "test",
        author: "Me",
        reason: "test",
        ops: [{ op: "create", path: "fenced.md", content: "x\n" }],
        precondition: () => {
          asked++;
          return false;
        },
      }),
    ).toThrow(/no longer yours/);
    expect(asked).toBe(1);
    expect(writer.hashOf("fenced.md")).toBeNull();
    expect(writer.records.highestChangeId()).toBe(0);
    const ok = writer.change({
      kind: "test",
      author: "Me",
      reason: "test",
      ops: [{ op: "create", path: "fenced.md", content: "x\n" }],
      precondition: () => true,
    });
    expect(ok.id).toBeGreaterThan(0);
    expect(root).toBeTruthy();
    writer.close();
  });
});

describe("the journal as the queue reads it (journalOf)", () => {
  test("keys, the note a change made and the trust values, read live", () => {
    const { writer } = fresh();
    const key = "capture:aaaaaaaaaaaaaaaa:1:1";
    const j = journalOf(writer);
    if (j === "later") throw new Error("expected a journal");
    const c = make(writer, "Inbox/Kept.md", key);
    expect(j.keyed(key)).toEqual({ id: c.id, state: "done" });
    expect(j.notePath(c.id)).toBe("Inbox/Kept.md");
    expect(j.recordsId).toBe(writer.records.recordsId());
    // Read when asked, not when made.
    expect(j.high).toBe(c.id);
    expect(j.prunedThrough).toBe(0);
    writer.close();
  });

  test("another program holding the vault's lock makes it later", () => {
    const { root, writer } = fresh();
    const held = VaultLock.tryAcquire(root, "another program");
    if (!(held instanceof VaultLock)) throw new Error("expected the lock");
    try {
      expect(journalOf(writer)).toBe("later");
    } finally {
      held.release();
      writer.close();
    }
  });
});
