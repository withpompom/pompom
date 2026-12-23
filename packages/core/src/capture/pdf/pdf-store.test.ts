// The PDF text store (docs/capture-step4-1b-plan.md, section 2): a reading kept whole by hash, an
// older reader never replacing a newer one, claims between processes, the epoch and revision, a
// damaged store made again, and forgetting.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, describe, expect, test } from "vitest";
import { FORGET_MS, PDF_STORE_FILE, PdfStore, type PdfText } from "./pdf-store.ts";

const require = createRequire(import.meta.url);
const work = mkdtempSync(join(tmpdir(), "pompom-pdf-store-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
let n = 0;
const fresh = () => {
  const dir = join(work, String(n++));
  return { dir, store: PdfStore.open(dir) };
};
const H1 = "a".repeat(64);
const H2 = "b".repeat(64);
const text = (words: string[]): PdfText => ({
  pages: words.length,
  text: words.map((t, i) => ({ n: i + 1, text: t })),
  check: "Running head · Author: someone",
  notRead: [],
});

describe("The PDF text store", () => {
  test("keeps a reading whole by its hash, with its check text apart from its pages", () => {
    const { store } = fresh();
    expect(store.get(H1)).toBeUndefined();
    const r0 = store.revision();
    expect(store.put(H1, 1, text(["Page one words.", "第二页的文字。"]))).toBe(true);
    expect(store.get(H1)).toMatchObject({ hash: H1, reader: 1, pages: 2, notRead: [] });
    expect(store.pages(H1)).toEqual([
      { n: 1, text: "Page one words." },
      { n: 2, text: "第二页的文字。" },
    ]);
    expect(store.checkText(H1)).toBe("Running head · Author: someone");
    expect(store.revision()).toBe(r0 + 1);
    // A second reading replaces the first's pages, never adds to them.
    store.put(H1, 1, text(["Only one page now."]));
    expect(store.pages(H1)).toEqual([{ n: 1, text: "Only one page now." }]);
    store.close();
  });

  test("an older reader's reading never replaces a newer one's", () => {
    const { store } = fresh();
    store.put(H1, 2, text(["New reader."]));
    store.put(H1, 1, text(["Old reader."]));
    expect(store.get(H1)?.reader).toBe(2);
    expect(store.pages(H1)[0]?.text).toBe("New reader.");
    store.close();
  });

  test("refuses what is not a hash", () => {
    const { store } = fresh();
    expect(() => store.get("../x")).toThrow(/hash/);
    expect(() => store.put("A".repeat(64), 1, text(["x"]))).toThrow(/hash/);
    store.close();
  });

  test("a claim held by another live process keeps this one off; a lost claim writes nothing", () => {
    const { dir, store } = fresh();
    const mine = store.claim(H1);
    expect(mine).toBeDefined();
    if (!mine) return;
    // Another live process takes it over (as a CLI run would, once this one's lease lapsed).
    const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"]);
    try {
      const db = new Database(join(dir, PDF_STORE_FILE));
      db.prepare("update claims set pid = ?, until = ?, gen = gen + 1 where hash = ?").run(
        other.pid,
        Date.now() + 60_000,
        H1,
      );
      db.close();
      expect(store.claim(H1)).toBeUndefined();
      expect(store.put(H1, 1, text(["Written under a lost claim."]), mine)).toBe(false);
      expect(store.get(H1)).toBeUndefined();
      expect(store.renew(mine)).toBe(false);
    } finally {
      other.kill();
    }
    store.close();
  });

  test("a claim whose process is gone, or whose lease lapsed, can be taken over", () => {
    const { store } = fresh();
    const first = store.claim(H2, 1_000);
    expect(first).toBeDefined();
    // Its lease lapsed long ago (now far past it): taken over with a newer generation.
    const second = store.claim(H2);
    expect(second?.gen).toBe((first?.gen ?? 0) + 1);
    if (first) expect(store.put(H2, 1, text(["x"]), first)).toBe(false);
    if (second) expect(store.put(H2, 1, text(["x"]), second)).toBe(true);
    store.close();
  });

  test("a store opened twice shares its epoch; one damaged or deleted is made again with a new epoch", () => {
    const { dir, store } = fresh();
    const again = PdfStore.open(dir);
    expect(again.epoch).toBe(store.epoch);
    store.put(H1, 1, text(["x"]));
    expect(again.get(H1)?.reader).toBe(1);
    again.close();
    const epoch = store.epoch;
    store.close();
    rmSync(join(dir, PDF_STORE_FILE), { force: true });
    rmSync(join(dir, `${PDF_STORE_FILE}-wal`), { force: true });
    rmSync(join(dir, `${PDF_STORE_FILE}-shm`), { force: true });
    const made = PdfStore.open(dir);
    expect(made.epoch).not.toBe(epoch);
    expect(made.get(H1)).toBeUndefined();
    made.close();
    writeFileSync(join(dir, PDF_STORE_FILE), "not a database at all");
    rmSync(join(dir, `${PDF_STORE_FILE}-wal`), { force: true });
    rmSync(join(dir, `${PDF_STORE_FILE}-shm`), { force: true });
    const remade = PdfStore.open(dir);
    expect(remade.epoch).not.toBe(made.epoch);
    remade.close();
  });

  test("a store another process is still making is waited for, never removed as damaged", async () => {
    const dir = join(work, String(n++));
    mkdirSync(dir, { recursive: true });
    const file = join(dir, PDF_STORE_FILE);
    // Another process makes the store: its transaction open, the meta table there but no epoch yet,
    // and its other tables made only after a pause (Codex review of merge 1b, finding 6).
    const child = spawn(
      process.execPath,
      [
        "-e",
        `const D = require(${JSON.stringify(require.resolve("better-sqlite3"))});
        const db = new D(${JSON.stringify(file)});
        db.pragma("journal_mode = WAL");
        db.exec("begin immediate; create table meta(key text primary key, value text not null);");
        process.stdout.write("ready\\n");
        setTimeout(() => {
          db.exec(\`create table docs(hash text primary key, reader integer not null, pages integer not null, not_read text not null, read_at integer not null, seen_at integer not null);
            create table pages(hash text not null, n integer not null, text text not null, primary key (hash, n));
            create table check_text(hash text primary key, text text not null);
            create table claims(hash text primary key, gen integer not null, pid integer, until integer);
            insert into meta values ('schema', '1'), ('epoch', 'theirs'), ('revision', '0');
            commit;\`);
          db.close();
        }, 700);`,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    await new Promise<void>((resolve) => child.stdout.once("data", () => resolve()));
    const store = PdfStore.open(dir);
    expect(store.epoch).toBe("theirs");
    store.put(H1, 1, text(["kept"]));
    store.close();
    await new Promise((resolve) => child.once("exit", resolve));
    const again = PdfStore.open(dir);
    expect(again.epoch).toBe("theirs");
    expect(again.get(H1)?.reader).toBe(1);
    again.close();
  });

  test("a store of another schema is made again; its epoch is not kept", () => {
    const dir = join(work, String(n++));
    mkdirSync(dir, { recursive: true });
    const db = new Database(join(dir, PDF_STORE_FILE));
    db.exec("create table meta(key text primary key, value text not null)");
    db.prepare("insert into meta values ('schema', '0'), ('epoch', 'old')").run();
    db.close();
    const store = PdfStore.open(dir);
    expect(store.epoch).not.toBe("old");
    expect(store.put(H1, 1, text(["x"]))).toBe(true);
    store.close();
  });

  test("a store missing a table is mended in place, its epoch and readings kept", () => {
    const { dir, store } = fresh();
    store.put(H1, 1, text(["kept"]));
    const epoch = store.epoch;
    store.close();
    const db = new Database(join(dir, PDF_STORE_FILE));
    db.exec("drop table claims; drop table left_out");
    db.close();
    // Missing tables are no damage (Codex recheck of merge 1b, finding 6): made again in place.
    const again = PdfStore.open(dir);
    expect(again.epoch).toBe(epoch);
    expect(again.get(H1)?.reader).toBe(1);
    expect(again.claim(H2)).toBeDefined();
    again.close();
  });

  test("forgets a hash no PDF has held for 30 days, and keeps one seen since", () => {
    const { store } = fresh();
    const long = Date.now() - FORGET_MS - 60_000;
    store.put(H1, 1, text(["Gone."]), undefined, long);
    store.put(H2, 1, text(["Still here."]), undefined, long);
    store.seen([H2]);
    expect(store.forget()).toBe(1);
    expect(store.get(H1)).toBeUndefined();
    expect(store.pages(H1)).toEqual([]);
    expect(store.checkText(H1)).toBe("");
    expect(store.get(H2)?.pages).toBe(1);
    store.close();
  });
});

describe("A PDF left out, read again", () => {
  test("is no longer left out once words it held have gone from the check", () => {
    const { store } = fresh();
    store.put(H1, 1, text(["Words read before the rest failed."]));
    store.leaveOut(H1, "Private/Board.pdf");
    expect(store.drop([H1])).toEqual([H1]);
    // Otherwise a next reading that fails leaves the check ready without those words.
    expect(store.isLeftOut(H1)).toBe(false);
    expect(store.leftOut()).toEqual([]);
  });

  test("stays left out when no words were read, so there is nothing to lose", () => {
    const { store } = fresh();
    store.put(H1, 1, {
      pages: 3,
      text: [],
      check: "",
      notRead: [{ why: "failed", pages: [[1, 3]] }],
    });
    store.leaveOut(H1, "Private/Board.pdf");
    expect(store.drop([H1])).toEqual([H1]);
    expect(store.isLeftOut(H1)).toBe(true);
  });

  test("is no longer left out when a newer reader's reading loses words it held", () => {
    const { store } = fresh();
    store.put(H1, 1, text(["Page one words.", "Page two words."]));
    store.leaveOut(H1, "Private/Board.pdf");
    store.put(H1, 2, {
      pages: 2,
      text: [{ n: 1, text: "Page one words." }],
      check: "Running head · Author: someone",
      notRead: [{ why: "failed", pages: [[2, 2]] }],
    });
    expect(store.isLeftOut(H1)).toBe(false);
  });

  test("stays left out when a reading holds all the words it had", () => {
    const { store } = fresh();
    store.put(H1, 1, text(["Page one words."]));
    store.leaveOut(H1, "Private/Board.pdf");
    store.put(H1, 2, text(["Page one words."]));
    expect(store.isLeftOut(H1)).toBe(true);
  });

  test("is no longer left out when a reading changes its words at all", () => {
    const { store } = fresh();
    store.put(H1, 1, text(["seven eight"]));
    store.leaveOut(H1, "Private/Board.pdf");
    // "eighty" contains "eight", but it is another word to the quotation check.
    store.put(H1, 2, text(["seven eighty"]));
    expect(store.isLeftOut(H1)).toBe(false);
  });

  test("the same when every failed PDF is read again at once", () => {
    const { store } = fresh();
    store.put(H1, 1, {
      pages: 3,
      text: [{ n: 1, text: "Page one was read." }],
      check: "",
      notRead: [{ why: "failed", pages: [[2, 3]] }],
    });
    store.leaveOut(H1, "Private/Board.pdf");
    expect(store.drop()).toEqual([H1]);
    expect(store.isLeftOut(H1)).toBe(false);
  });
});

describe("Pages read from a picture (capture step 5, merge 1b)", () => {
  const scanned = (readVersion?: number, unread = false): PdfText => ({
    pages: 2,
    text: [
      { n: 1, text: "Own words." },
      ...(unread ? [] : [{ n: 2, text: "Read from a picture.", picture: true }]),
    ],
    check: "",
    notRead: unread ? [{ why: "scanned", pages: [[2, 2]] }] : [],
    ...(readVersion ? { readVersion } : {}),
  });

  test("a page read from a picture is kept so, with Read's version; pictureAt fails closed", () => {
    const { store } = fresh();
    store.put(H1, 1, scanned(1));
    expect(store.get(H1)).toMatchObject({ readVersion: 1, fromPicture: true, complete: true });
    expect(store.pages(H1)).toEqual([
      { n: 1, text: "Own words." },
      { n: 2, text: "Read from a picture.", picture: true },
    ]);
    expect(store.pictureAt(H1, 2)).toBe(true);
    expect(store.pictureAt(H1, 1)).toBe(false);
    expect(store.pictureAt(H1, 3)).toBeUndefined();
    store.put(H2, 1, scanned(undefined, true));
    expect(store.get(H2)).toMatchObject({ readVersion: 0, fromPicture: false, complete: false });
    store.close();
  });

  test("a reading with its scanned pages unread, or by an older Read, never replaces a fuller one", () => {
    const { store } = fresh();
    store.put(H1, 1, scanned(2));
    // A capture checked where Read was not built yet, kept after the job had read the page.
    expect(store.put(H1, 1, scanned(undefined, true))).toBe(true);
    expect(store.get(H1)).toMatchObject({ readVersion: 2, complete: true });
    expect(store.page(H1, 2)).toBe("Read from a picture.");
    // An older Read's reading neither.
    store.put(H1, 1, { ...scanned(1), text: [{ n: 2, text: "Older.", picture: true }] });
    expect(store.page(H1, 2)).toBe("Read from a picture.");
    // A newer text reader's reading replaces it whatever it holds.
    store.put(H1, 2, scanned(undefined, true));
    expect(store.get(H1)).toMatchObject({ reader: 2, readVersion: 0, complete: false });
    // And an unread reading is filled in by a read one.
    store.put(H1, 2, scanned(1));
    expect(store.get(H1)).toMatchObject({ reader: 2, readVersion: 1, complete: true });
    store.close();
  });

  test("a reading missing a page another read from a picture never replaces it (two readings at once)", () => {
    const { store } = fresh();
    store.put(H1, 1, scanned(1));
    // The later reading's page 2 ran out of time.
    store.put(H1, 1, {
      pages: 2,
      text: [{ n: 1, text: "Own words." }],
      check: "",
      notRead: [{ why: "time", pages: [[2, 2]] }],
      readVersion: 1,
    });
    expect(store.page(H1, 2)).toBe("Read from a picture.");
    expect(store.get(H1)?.notRead).toEqual([]);
    store.close();
  });

  test("a store from before the columns: they are added in place, nothing read again or lost", () => {
    const { dir, store } = fresh();
    store.put(H1, 1, text(["Kept from before."]));
    const epoch = store.epoch;
    store.close();
    const db = new Database(join(dir, PDF_STORE_FILE));
    db.exec("alter table pages drop column picture; alter table docs drop column read_version");
    db.close();
    // Search's handle, opened before anything adds them: reads as no page from a picture.
    const search = PdfStore.openExisting(dir);
    expect(search?.get(H1)).toMatchObject({ reader: 1, readVersion: 0, fromPicture: false });
    expect(search?.pages(H1)).toEqual([{ n: 1, text: "Kept from before." }]);
    expect(search?.pictureAt(H1, 1)).toBe(false);
    const again = PdfStore.open(dir);
    expect(again.epoch).toBe(epoch);
    expect(again.pages(H1)).toEqual([{ n: 1, text: "Kept from before." }]);
    again.put(H2, 1, scanned(1));
    // The search handle sees the columns once another has added them.
    expect(search?.pictureAt(H2, 2)).toBe(true);
    expect(search?.get(H2)?.fromPicture).toBe(true);
    search?.close();
    again.close();
  });
});
