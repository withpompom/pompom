// Six faults claimed in a review of captures (19 December 2026): words lost, taken out or shown by a
// process that stopped for a moment, a rebuild cut short, or an answer given to a discarded capture.
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test, vi } from "vitest";
import { Vault } from "../vault/vault.ts";
import { VaultWriter } from "../write/writer.ts";
import { checkCapture } from "./check.ts";
import { keepCapture, keepWhenChecked, unkeepCapture, withoutAdded } from "./keep.ts";
import { housekeep, letGo, listCaptures, markSeen, recheckCapture, SEEN_MS } from "./lifecycle.ts";
import { CaptureQueue } from "./queue.ts";
import { journalOf, keyOf } from "./settle.ts";
import { type SubmitInput, submitCapture } from "./submit.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-capture-races-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

function setup() {
  const dir = mkdtempSync(join(work, "v-"));
  const root = join(dir, "vault");
  mkdirSync(root, { recursive: true });
  const vault = new Vault(root);
  const writer = new VaultWriter(vault, join(dir, "cache"));
  const options = {
    root: join(dir, "captures", "vaultid0000000000"),
    vaultId: "vaultid0000000000",
    vaultPath: root,
    vaultIdAt: (): string | undefined => undefined,
    journal: () => journalOf(writer),
  };
  const q = CaptureQueue.open(options);
  const staged = (input: SubmitInput) => submitCapture(q, input, { route: "terminal" }).id;
  const done = () => {
    q.close();
    writer.close();
  };
  return { vault, writer, q, options, staged, done };
}

test("a Keep that stopped before moving the folder leaves a capture undone meanwhile in its place", async () => {
  const { vault, writer, q, options, staged, done } = setup();
  const id = staged({ kind: "text", text: "Bread and milk" });
  await checkCapture(q, id);
  const row = q.get(id);
  if (!row) throw new Error("no row");
  const key = keyOf(id, row.revision, row.attempt + 1);
  const other = CaptureQueue.open(options);
  const fence = q.fenced.bind(q);
  let stopped = false;
  // Stopped once the note is written, just before its own folder moves: another process settles
  // the Keep, and the user undoes it there.
  const pause = vi.spyOn(q, "fenced").mockImplementation((fn) => {
    if (!stopped && writer.changeKeyed(key)?.state === "done") {
      stopped = true;
      q.db.prepare("update captures set claim_until = 0 where id = ?").run(id);
      other.recover();
      expect(other.get(id)?.state).toBe("kept");
      expect(unkeepCapture(other, writer, id, { author: "Me" }).state).toBe("ready");
    }
    return fence(fn);
  });
  try {
    expect(() => keepCapture(q, vault, writer, id, { to: { to: "inbox" }, author: "Me" })).toThrow(
      /undone since/,
    );
  } finally {
    pause.mockRestore();
  }
  expect(stopped).toBe(true);
  expect(q.get(id)?.state).toBe("ready");
  expect(existsSync(join(q.root, id))).toBe(true);
  expect(existsSync(join(q.root, "kept", id))).toBe(false);
  other.close();
  done();
});

test("Undo never takes the start of another capture's words for the block it added", () => {
  const before = "Plan\n";
  const first = "\n09:42 · Lunch\n\nbread\n";
  const edited = "\n09:42 · Lunch\n\nbread and cheese\n";
  const second = "\n09:42 · Lunch\n\nbread\nmilk\n";
  const undo = (now: string) =>
    withoutAdded(Buffer.from(now), Buffer.from(before), Buffer.from(before + first))?.toString();
  expect(undo(before + edited + second)).toBeUndefined();
  // Also when the other's own words have a heading next.
  expect(undo(`${before}${edited}\n09:42 · Lunch\n\nbread\n## Drinks\nmilk\n`)).toBeUndefined();
  // A longer name that begins alike is another name: Undo goes ahead.
  const box = "\n09:42 · Lunchbox\n\nrice\n";
  expect(undo(`${before}${box}${first}My own words\n`)).toBe(`${before}${box}My own words\n`);
  // With a heading, as a capture added to the day's note by name is, in CRLF and Chinese.
  const crlf = (t: string) => Buffer.from(t.replaceAll("\n", "\r\n"));
  const named = "\n## 午饭\n\n面包\n";
  expect(
    withoutAdded(
      crlf(`${before}\n## 午饭\n\n面包和奶酪\n\n## 午饭\n\n面包\n牛奶\n`),
      crlf(before),
      crlf(before + named),
    ),
  ).toBeNull();
  // The block as it was, with another capture of the same minute and name below it, still goes.
  const tea = "\n09:42 · Lunch\n\ntea\n";
  expect(undo(before + first + tea)).toBe(before + tea);
  // And the user's own words right under a block that is the only one.
  expect(undo(`${before}${first}milk\n`)).toBe(`${before}milk\n`);
});

test("an unread capture kept privately stays private after Undo and a clear check", async () => {
  const { vault, writer, q, staged, done } = setup();
  const id = staged({ kind: "link", url: "https://example.com/place" });
  await checkCapture(q, id, { read: async () => ({ ok: false, message: "stopped" }) });
  expect(q.get(id)?.privacy).toBe("unread");
  keepCapture(q, vault, writer, id, {
    to: { to: "private" },
    author: "Me",
    seesPrivate: true,
  });
  expect(unkeepCapture(q, writer, id, { author: "Me" }).state).toBe("ready");
  recheckCapture(q, id);
  await checkCapture(q, id);
  expect(q.get(id)?.state).toBe("ready");
  expect(q.get(id)?.privacy).toBe("private");
  expect(listCaptures(q, { scoped: true }).captures).toEqual([]);
  done();
});

test("an unread capture saved the ordinary way is not taken for private by choice", async () => {
  const { vault, writer, q, staged, done } = setup();
  const save = [{ to: "inbox" }, { to: "today", privateToInbox: true }] as const;
  for (const [i, to] of save.entries()) {
    const id = staged({ kind: "link", url: `https://example.com/ordinary-${i}` });
    await checkCapture(q, id, { read: async () => ({ ok: false, message: "stopped" }) });
    expect(keepCapture(q, vault, writer, id, { to, author: "Me" }).private).toBe(true);
    unkeepCapture(q, writer, id, { author: "Me" });
    recheckCapture(q, id);
    await checkCapture(q, id);
    expect(q.get(id)?.privacy).toBe("clear");
  }
  done();
});

test("a copied vault is refused after a rebuild that stopped before the queue was bound", () => {
  const { q, options, staged, done } = setup();
  const id = staged({ kind: "text", text: "a" });
  done();
  // As a stop between the rebuild's first rows leaves it: not finished, no captures, no vault.
  const cut = CaptureQueue.open(options);
  cut.db.exec(
    "delete from captures; delete from meta where key = 'vault_path'; update meta set value = '0' where key = 'finished'",
  );
  cut.close();
  const copy = {
    ...options,
    vaultPath: "/a/copy",
    vaultIdAt: (p: string) => (p === options.vaultPath ? options.vaultId : undefined),
  };
  expect(() => CaptureQueue.open(copy).close()).toThrow(/copied vault cannot take captures/);
  const back = CaptureQueue.open(options);
  expect(back.get(id)?.state).toBe("checking");
  back.close();
  expect(q.root).toBe(options.root);
});

test("a Keep recorded while housekeeping holds an expired capture saves it from going", () => {
  const { q, staged, done } = setup();
  const id = staged({ kind: "text", text: "Wanted after all" });
  const now = Date.now();
  markSeen(q, [id], now - SEEN_MS - 1);
  const purge = q.purge.bind(q);
  const pause = vi.spyOn(q, "purge").mockImplementationOnce((...a) => {
    expect(keepWhenChecked(q, id, { to: { to: "inbox" } }, now)).toBe("pending");
    return purge(...a);
  });
  expect(housekeep(q, now).expired).toBe(0);
  expect(pause).toHaveBeenCalled();
  pause.mockRestore();
  expect(q.get(id)?.state).toBe("checking");
  expect(q.get(id)?.pending_answer).not.toBeNull();
  expect(existsSync(join(q.root, id))).toBe(true);
  done();
});

test("a Keep of a discarded capture still being checked is refused, not promised", () => {
  const { q, staged, done } = setup();
  const id = staged({ kind: "text", text: "Let go too soon" });
  letGo(q, id);
  expect(() => keepWhenChecked(q, id, { to: { to: "inbox" } })).toThrow(/discarded/);
  expect(q.get(id)?.pending_answer).toBeNull();
  // Nor one being removed, whose row goes next.
  const going = staged({ kind: "text", text: "On its way out" });
  q.db.prepare("update captures set state = 'purging' where id = ?").run(going);
  expect(() => keepWhenChecked(q, going, { to: { to: "inbox" } })).toThrow(/No such capture/);
  done();
});
