// A whole check in parts (docs/save-wait-step3-plan.md, Part D): begin, slices, end, with a save
// read between two slices.
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test, vi } from "vitest";
import { Vault } from "../vault/vault.ts";
import { SearchIndex } from "./store.ts";

const temps: string[] = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "pompom-slices-"));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

function vaultWith(files: Record<string, string>) {
  const root = temp();
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(join(root, p, ".."), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  return { root, index: new SearchIndex(new Vault(root), join(temp(), "cache")) };
}

const notes = (n: number) =>
  Object.fromEntries(
    Array.from({ length: n }, (_, i) => [
      `Shelf ${i % 3}/n${i}.md`,
      `# n${i}\n\nSee [[n${(i + 1) % n}]] and [[Missing ${i % 5}]].\n`,
    ]),
  );
const links = (index: SearchIndex) =>
  index.db
    .prepare(
      "select n.path as src, l.raw, l.status, l.dest from links l join notes n on n.id = l.src order by src, raw",
    )
    .all();
const folders = (index: SearchIndex) => index.db.prepare("select * from folders order by 1").all();

test("a first build read one note a slice ends as a whole sync does: counts, links, folders", () => {
  const files = notes(40);
  const whole = vaultWith(files);
  const wholeResult = whole.index.sync();
  const sliced = vaultWith(files);
  const run = sliced.index.syncBegin();
  let slices = 0;
  while (sliced.index.syncSlice(run, 0)) slices++;
  const result = sliced.index.syncEnd(run);
  // A budget of nothing still reads one note a slice, never none.
  expect(slices + 1).toBe(40);
  expect(result.added).toBe(wholeResult.added);
  expect(result.failed).toEqual([]);
  expect(links(sliced.index)).toEqual(links(whole.index));
  expect(folders(sliced.index)).toEqual(folders(whole.index));
});

test("moves are read in begin: a folder renamed outside keeps every id, and slices read the rest", () => {
  const { root, index } = vaultWith(notes(30));
  index.sync();
  const ids = new Map(
    (index.db.prepare("select path, id from notes").all() as { path: string; id: number }[]).map(
      (r) => [r.path, r.id],
    ),
  );
  renameSync(join(root, "Shelf 1"), join(root, "Shelf moved"));
  writeFileSync(join(root, "Shelf 0/n0.md"), "# n0\n\nChanged words.\n");
  const run = index.syncBegin();
  // Every moved note is read already, before any slice.
  for (const [p, id] of ids)
    if (p.startsWith("Shelf 1/"))
      expect(
        index.db
          .prepare("select id from notes where path = ?")
          .get(p.replace("Shelf 1/", "Shelf moved/")),
      ).toEqual({ id });
  expect(run.todo.map((f) => f.path)).toEqual(["Shelf 0/n0.md"]);
  while (index.syncSlice(run)) {}
  const result = index.syncEnd(run);
  expect(result.moved).toBe(10);
  expect(result.changed).toBe(1);
  expect(result.added).toBe(10);
});

test("a save read between two slices of a first build is in the index, its links right, once it ends", () => {
  const { root, index } = vaultWith(notes(20));
  const run = index.syncBegin();
  expect(index.syncSlice(run, 0)).toBe(true);
  // A save between slices: a note the build has not reached yet, read by itself.
  writeFileSync(join(root, "Shelf 2/n5.md"), "# n5\n\nNow see [[n6]] only.\n");
  index.syncPaths(["Shelf 2/n5.md"]);
  while (index.syncSlice(run, 0)) {}
  index.syncEnd(run);
  const fromN5 = index.db
    .prepare(
      "select l.raw, l.status, l.dest from links l join notes n on n.id = l.src where n.path = 'Shelf 2/n5.md'",
    )
    .all();
  expect(fromN5).toEqual([{ raw: "n6", status: "ok", dest: "Shelf 0/n6.md" }]);
  expect(index.db.prepare("select count(*) as c from notes").get()).toEqual({ c: 20 });
  expect(index.db.prepare("select count(*) as c from failed").get()).toEqual({ c: 0 });
});

test("a first build dropped after two slices: the next check, no longer a first build, counts folders and visibility whole", () => {
  const files = notes(30);
  const whole = vaultWith(files);
  whole.index.sync();
  const { index } = vaultWith(files);
  const run = index.syncBegin();
  index.syncSlice(run, 0);
  index.syncSlice(run, 0);
  // Dropped there, as a slice that threw would be; then a later whole check.
  index.sync();
  expect(folders(index)).toEqual(folders(whole.index));
  expect(
    index.db
      .prepare(
        "select k, v from meta where k in ('answers_whole', 'folders_whole', 'vis_whole') order by k",
      )
      .all(),
  ).toEqual([
    { k: "answers_whole", v: "1" },
    { k: "folders_whole", v: "1" },
    { k: "vis_whole", v: "1" },
  ]);
});

test("a save between two slices relinks only the keys it touched; the check's end relinks the rest", () => {
  const { root, index } = vaultWith(notes(20));
  const run = index.syncBegin();
  index.syncSlice(run, 0);
  index.syncSlice(run, 0);
  const pending = () =>
    (index.db.prepare("select key from pending_relink").all() as { key: string }[]).map(
      (r) => r.key,
    );
  const before = pending();
  expect(before.length).toBeGreaterThan(0);
  writeFileSync(join(root, "Saved.md"), "# Saved\n\nSee [[n3]].\n");
  index.syncPaths(["Saved.md"]);
  // What the slices touched is still waiting for the end.
  for (const k of before) expect(pending()).toContain(k);
  while (index.syncSlice(run, 0)) {}
  index.syncEnd(run);
  expect(pending()).toEqual([]);
  expect(
    index.db
      .prepare(
        "select l.status, l.dest from links l join notes n on n.id = l.src where n.path = 'Saved.md'",
      )
      .all(),
  ).toEqual([{ status: "ok", dest: "Shelf 0/n3.md" }]);
});

test("a note a save read between slices is passed over by its slice, its row keeping the save's size and time", () => {
  const { root, index } = vaultWith(notes(12));
  index.sync();
  // Every note changed, so the check reads them all; then one is saved before its slice.
  for (let i = 0; i < 12; i++)
    writeFileSync(join(root, `Shelf ${i % 3}/n${i}.md`), `# n${i}\n\nChanged ${i}.\n`);
  const run = index.syncBegin();
  index.syncSlice(run, 0);
  const late = run.todo.at(-1)?.path as string;
  writeFileSync(join(root, late), "# Late\n\nSaved between slices, and longer than before.\n");
  const t = new Date(Date.now() + 60_000);
  utimesSync(join(root, late), t, t);
  index.syncPaths([late]);
  while (index.syncSlice(run, 0)) {}
  index.syncEnd(run);
  const row = index.db.prepare("select size, mtime from files where path = ?").get(late) as {
    size: number;
    mtime: number;
  };
  const disk = statSync(join(root, late));
  expect(row).toEqual({ size: disk.size, mtime: disk.mtimeMs });
});

test("a case-only rename read between slices is never read again under its old spelling by a slice", () => {
  // Each note carries an id, so one edited and renamed is still known by it.
  const withId = (i: number, words: string) => `---\nid: note-${i}\n---\n# n${i}\n\n${words}\n`;
  const { root, index } = vaultWith(
    Object.fromEntries(
      Array.from({ length: 9 }, (_, i) => [`Shelf ${i % 3}/n${i}.md`, withId(i, "First.")]),
    ),
  );
  index.sync();
  for (let i = 0; i < 9; i++)
    writeFileSync(join(root, `Shelf ${i % 3}/n${i}.md`), withId(i, `Changed ${i}.`));
  const run = index.syncBegin();
  index.syncSlice(run, 0);
  const old = run.todo.at(-1)?.path as string;
  const id = (index.db.prepare("select id from notes where path = ?").get(old) as { id: number })
    .id;
  const renamed = old.replace(/n(\d+)\.md$/, "N$1.md");
  renameSync(join(root, old), join(root, renamed));
  index.syncPaths([old, renamed]);
  while (index.syncSlice(run, 0)) {}
  index.syncEnd(run);
  expect(index.db.prepare("select id from notes where path = ?").get(old)).toBeUndefined();
  expect(index.db.prepare("select id from notes where path = ?").get(renamed)).toEqual({ id });
});

// A slice gives way after the note it is reading once a save waits, however long its budget, and
// otherwise reads up to 500 notes in one transaction (Stream C, 18 November 2026: slices of 200 ms
// cut a 10,000-note first build into hundreds of commits, 763 s against 134 s on Linux).
test("a slice with time to spare reads 500 notes, and ends after one note once a save is waiting", () => {
  const { index } = vaultWith(notes(1200));
  const run = index.syncBegin();
  expect(index.syncSlice(run, 600_000, () => false, 0)).toBe(true);
  expect(run.at).toBe(500);
  let asked = 0;
  expect(index.syncSlice(run, 600_000, () => ++asked > 2, 0)).toBe(true);
  // Asked after each note: the third answer said a save waits, so three notes were read.
  expect(run.at).toBe(503);
  // Before its least time has passed, a waiting save does not end the slice.
  expect(index.syncSlice(run, 600_000, () => true, 600_000)).toBe(true);
  expect(run.at).toBe(1003);
  while (index.syncSlice(run, 600_000, () => false));
  const result = index.syncEnd(run);
  expect(result.added).toBe(1200);
});

// On a slow disk late in a big first build a note may take 60 ms: the default slice still reads
// its 500 notes in one transaction while nobody waits (19 November 2026: slices of 2 s held about
// 30 notes there, and the 100,000-note build crawled).
test("a slice nobody waits on reads 500 notes by default, even at 60 ms a note", () => {
  const { index } = vaultWith(notes(600));
  const run = index.syncBegin();
  let clock = 0;
  const now = vi.spyOn(performance, "now").mockImplementation(() => (clock += 60));
  try {
    expect(index.syncSlice(run)).toBe(true);
  } finally {
    now.mockRestore();
  }
  expect(run.at).toBe(500);
});
