// The server's index fills completion's facts in the background (docs/completion-plan.md, section
// 15.7): an index made before the facts' tables gets them after its first sync, newest first,
// while searches are answered as before.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DamagedDatabase, SearchIndex, schemaWords, Vault } from "@pompom/core";
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";
import { IndexHost } from "./index-host.ts";

const dir = mkdtempSync(join(tmpdir(), "pompom-index-host-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it("fills the facts of an older index after its first sync, and search answers meanwhile", async () => {
  const root = join(dir, "vault");
  mkdirSync(root, { recursive: true });
  for (let i = 0; i < 120; i++) writeFileSync(join(root, `N${i}.md`), `Note ${i} #tag${i % 7}\n`);
  const cache = join(dir, "cache");
  const vault = new Vault(root);
  const first = new SearchIndex(vault, cache);
  first.sync();
  first.close();
  const w = new Database(join(cache, "index.db"));
  for (const t of ["facts_filled", "note_tags", "tag_totals"]) w.exec(`drop table ${t}`);
  w.exec("delete from meta where k = 'facts'");
  w.close();

  const host = await IndexHost.start(vault, cache);
  try {
    // Filling starts in the background at once, so a slow system may have a few in already
    // (2 on Windows, 11 November 2026): not yet all of them.
    expect(host.reader.factsProgress().filled).toBeLessThan(120);
    await host.syncAll();
    const deadline = Date.now() + 20_000;
    // Until the status says so too: the reader sees the last batch as soon as the worker writes
    // it, a moment before the worker's answer brings the status its count (11 left on Windows'
    // cloud runs, 21 November 2026).
    while (
      (host.reader.factsProgress().filled < 120 || host.status.factsLeft !== 0) &&
      Date.now() < deadline
    )
      await new Promise((r) => setTimeout(r, 50));
    expect(host.reader.factsProgress()).toEqual({ filled: 120, notes: 120 });
    expect(host.status.factsLeft).toBe(0);
    const tag = host.reader.db
      .prepare("select notes from tag_totals where part = 'tag3'")
      .get() as { notes: number };
    expect(tag.notes).toBe(17);
  } finally {
    await host.close();
  }
});

// A whole check in slices (docs/save-wait-step3-plan.md, Part D).
it("a save asked between two slices of a whole check is read before the next slice", async () => {
  const root = join(dir, "slices");
  mkdirSync(root, { recursive: true });
  for (let i = 0; i < 12; i++) writeFileSync(join(root, `S${i}.md`), `# S${i}\n\nFirst.\n`);
  const host = await IndexHost.start(new Vault(root), join(dir, "slices-cache"), { sliceMs: 0 });
  try {
    const order: string[] = [];
    let slices = 0;
    host.betweenSlices = () => {
      slices++;
      order.push(`slice ${slices}`);
      if (slices === 2) {
        writeFileSync(join(root, "Saved.md"), "# Saved\n\nWritten during the check.\n");
        void host.syncFiles(["Saved.md"]).then(() => order.push("save"));
      }
    };
    await host.syncAll();
    // One note a slice: the save went between the second and the third.
    expect(order.slice(0, 4)).toEqual(["slice 1", "slice 2", "save", "slice 3"]);
    expect(host.reader.db.prepare("select count(*) as c from notes").get()).toEqual({ c: 13 });
  } finally {
    await host.close();
  }
});

it("a second whole check asked while one is under way waits outside the queue, then reads what changed", async () => {
  const root = join(dir, "twice");
  mkdirSync(root, { recursive: true });
  for (let i = 0; i < 6; i++) writeFileSync(join(root, `T${i}.md`), `# T${i}\n`);
  const host = await IndexHost.start(new Vault(root), join(dir, "twice-cache"), { sliceMs: 0 });
  try {
    let second: Promise<unknown> | undefined;
    host.betweenSlices = () => {
      if (second) return;
      writeFileSync(join(root, "Late.md"), "# Late\n");
      second = host.syncAll();
    };
    await host.syncAll();
    host.betweenSlices = undefined;
    await second;
    expect(host.reader.db.prepare("select 1 as x from notes where path = 'Late.md'").get()).toEqual(
      {
        x: 1,
      },
    );
  } finally {
    await host.close();
  }
});

it("a whole check nobody waits on reads 500 notes a slice; a save queued during a slice cuts it short", async () => {
  const root = join(dir, "waiting");
  mkdirSync(root, { recursive: true });
  for (let i = 0; i < 1200; i++) writeFileSync(join(root, `W${i}.md`), `# W${i}\n\nWords ${i}.\n`);
  // A slice's own time limit never ends one here: only 500 notes, or a save waiting (at once, with
  // no least time, so a fast machine cannot read a whole slice before the first save is queued).
  const host = await IndexHost.start(new Vault(root), join(dir, "waiting-cache"), {
    sliceMs: 600_000,
    sliceMinMs: 0,
  });
  try {
    let slices = 0;
    host.betweenSlices = () => {
      slices++;
    };
    await host.syncAll();
    // 1,200 notes: three slices, the last ending the check, so two pauses between slices.
    expect(slices).toBe(2);
    for (let i = 0; i < 1200; i++)
      writeFileSync(join(root, `W${i}.md`), `# W${i}\n\nAgain ${i}.\n`);
    slices = 0;
    let saves = 0;
    let checking = true;
    const saving = (async () => {
      while (checking) {
        writeFileSync(join(root, "Saved.md"), `# Saved\n\n${saves}\n`);
        await host.syncFiles(["Saved.md"]);
        saves++;
      }
    })();
    await host.syncAll();
    checking = false;
    await saving;
    // Saves queued while a slice was being read ended slices early: more than the three of 500.
    expect(saves).toBeGreaterThan(2);
    expect(slices).toBeGreaterThan(2);
    // Once the saves are done nothing counts as waiting: slices of 500 again (Codex).
    for (let i = 0; i < 1200; i++)
      writeFileSync(join(root, `W${i}.md`), `# W${i}\n\nThird ${i}.\n`);
    slices = 0;
    await host.syncAll();
    expect(slices).toBe(2);
  } finally {
    await host.close();
  }
}, 120_000);

// A damaged index.db is met by the worker first, and SQLite's own words must reach the start: a
// schema this version cannot read counts towards going back to the version before, plain damage
// does not (docs/records-damaged-plan.md).
describe("a damaged index.db, met by the worker", () => {
  const damagedStart = async (name: string, damage: (file: string) => void) => {
    const root = join(dir, name);
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "A.md"), "One note\n");
    const cache = join(dir, `${name}-cache`);
    const vault = new Vault(root);
    const first = new SearchIndex(vault, cache);
    first.sync();
    first.close();
    damage(join(cache, "index.db"));
    const error = await IndexHost.start(vault, cache).then(
      async (host) => {
        await host.close();
        return undefined;
      },
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(DamagedDatabase);
    return error as DamagedDatabase;
  };

  it("a schema SQLite calls malformed is still known as one", async () => {
    const error = await damagedStart("schema", (file) => {
      const db = new Database(file);
      db.unsafeMode(true);
      db.pragma("writable_schema = 1");
      const changed = db
        .prepare("update sqlite_master set sql = 'create table (nonsense' where name = 'meta'")
        .run().changes;
      db.close();
      expect(changed).toBe(1);
    });
    expect(schemaWords(error)).toBe(true);
  });

  it("a file that is no database is damage, not a schema", async () => {
    const error = await damagedStart("garbage", (file) => {
      for (const end of ["-wal", "-shm"]) rmSync(file + end, { force: true });
      writeFileSync(file, "not a database ".repeat(400));
    });
    expect(schemaWords(error)).toBe(false);
  });
});
