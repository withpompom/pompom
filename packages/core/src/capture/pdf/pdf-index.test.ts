// The job between the vault's PDFs, the store and the index (docs/capture-step4-1b-plan.md,
// sections 3 and 4), with the real index and a stub reader: a PDF's text copied in under its path;
// a change or removal taking it out at once; private PDFs first; a store made again dropping what
// came from the old one; a copy refused when the PDF changed under it, leaving nothing behind.
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { textPdf } from "@pompom/testkit";
import { afterAll, describe, expect, test } from "vitest";
import { SearchIndex } from "../../search/store.ts";
import { Vault } from "../../vault/vault.ts";
import { type PictureReading, READER_NAME } from "../read/picture-capture.ts";
import { pdfJobStep, readPdfsAgain, textVersion } from "./pdf-job.ts";
import { type PdfRead, readPdf } from "./pdf-reader.ts";
import { PDF_STORE_FILE, PdfStore } from "./pdf-store.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-pdf-index-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const pdfWith = (words: string) => Buffer.from(`%PDF-1.7\n${words}\n`);
function stubReader() {
  const calls: string[] = [];
  const read = async (file: string): Promise<PdfRead> => {
    calls.push(file);
    const words = readFileSync(file, "utf8").split("\n")[1] ?? "";
    return {
      pages: 1,
      title: "",
      check: "",
      embedded: false,
      xfa: false,
      read: [{ n: 1, lines: [{ text: words, y: 700, size: 10 }], check: "", state: "read" }],
      unreached: [],
    };
  };
  return { read, calls };
}

const sizeTime = (root: string, path: string): [number, number] => {
  const st = statSync(join(root, path));
  return [st.size, st.mtimeMs];
};

let n = 0;
function setup(files: Record<string, string>) {
  const dir = join(work, String(n++));
  const root = join(dir, "vault");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), path.endsWith(".pdf") ? pdfWith(text) : text);
  }
  const vault = new Vault(root);
  const cache = join(dir, "cache");
  const index = new SearchIndex(vault, cache);
  expect(index.sync().failed).toEqual([]);
  let store = PdfStore.open(cache);
  const r = stubReader();
  const step = (skip = new Set<string>()) =>
    pdfJobStep({
      index,
      store,
      vaultRoot: root,
      tmp: join(dir, "tmp"),
      read: r.read,
      skip,
      refused: new Map(),
    });
  const drain = async () => {
    const skip = new Set<string>();
    while (await step(skip));
  };
  const hits = (word: string) =>
    (
      index.db
        .prepare(
          `select p.path, p.n from pdf_fts join pdf_pages p on p.id = pdf_fts.rowid
           join pdf_docs d on d.path = p.path and d.gen = p.gen where pdf_fts match ? order by p.path`,
        )
        .all(word) as { path: string; n: number }[]
    ).map((h) => `${h.path}#${h.n}`);
  const remakeStore = () => {
    store.close();
    for (const f of [PDF_STORE_FILE, `${PDF_STORE_FILE}-wal`, `${PDF_STORE_FILE}-shm`])
      rmSync(join(cache, f), { force: true });
    store = PdfStore.open(cache);
  };
  return {
    root,
    index,
    get store() {
      return store;
    },
    r,
    step,
    drain,
    hits,
    remakeStore,
  };
}

describe("The job, the store and the index", () => {
  test("a PDF's text is copied in under its path, Chinese too, and read once", async () => {
    const t = setup({
      "Papers/grasp.pdf": "Grasp success rises 抓取成功率",
      "Note.md": "No link.",
    });
    await t.drain();
    expect(t.hits("grasp")).toEqual(["Papers/grasp.pdf#1"]);
    expect(t.hits('"抓取"')).toEqual(["Papers/grasp.pdf#1"]);
    expect(t.r.calls).toHaveLength(1);
    expect(t.index.pdfsWanting(1, t.store.epoch)).toEqual([]);
    // Nothing more to do: a second drain reads nothing.
    await t.drain();
    expect(t.r.calls).toHaveLength(1);
  });

  test("a changed PDF's old text goes at once, and the new is read; a removed one's goes", async () => {
    const t = setup({ "a.pdf": "Original zebrafinch words" });
    await t.drain();
    expect(t.hits("zebrafinch")).toEqual(["a.pdf#1"]);
    writeFileSync(join(t.root, "a.pdf"), pdfWith("Revised ocelot words, longer than before"));
    t.index.sync();
    expect(t.hits("zebrafinch")).toEqual([]);
    expect(t.index.pdfsWanting(1, t.store.epoch).map((p) => p.hash)).toEqual([null]);
    await t.drain();
    expect(t.hits("ocelot")).toEqual(["a.pdf#1"]);
    rmSync(join(t.root, "a.pdf"));
    t.index.sync();
    expect(t.hits("ocelot")).toEqual([]);
    expect(t.index.db.prepare("select count(*) c from pdf_pages").get()).toEqual({ c: 0 });
  });

  test("a moved PDF is found at its new path without a second reading", async () => {
    const t = setup({ "a.pdf": "Moving heron words" });
    await t.drain();
    mkdirSync(join(t.root, "Archive"));
    writeFileSync(join(t.root, "Archive", "a.pdf"), readFileSync(join(t.root, "a.pdf")));
    rmSync(join(t.root, "a.pdf"));
    t.index.sync();
    await t.drain();
    expect(t.hits("heron")).toEqual(["Archive/a.pdf#1"]);
    expect(t.r.calls).toHaveLength(1);
  });

  test("private PDFs are read first", async () => {
    const t = setup({ "Public.pdf": "Open words", "Private/Secret.pdf": "Hidden words" });
    const before = await t.step();
    expect(before?.privateLeft).toBe(0);
    expect(t.r.calls[0]).toBeDefined();
    expect(t.hits("hidden")).toEqual(["Private/Secret.pdf#1"]);
    expect(t.hits("open")).toEqual([]);
  });

  test("a store made again: what came from the old one goes, and is read again", async () => {
    const t = setup({ "a.pdf": "Epoch kingfisher words" });
    await t.drain();
    expect(t.hits("kingfisher")).toEqual(["a.pdf#1"]);
    t.remakeStore();
    expect(t.index.pdfsWanting(1, t.store.epoch)).toHaveLength(1);
    await t.step();
    expect(t.r.calls).toHaveLength(2);
    expect(t.hits("kingfisher")).toEqual(["a.pdf#1"]);
  });

  test("a copy refused when the PDF changed under it leaves nothing behind", async () => {
    const t = setup({ "a.pdf": "First lemur words" });
    await t.drain();
    const hash = (
      t.index.db.prepare("select hash from files where path = 'a.pdf'").get() as { hash: string }
    ).hash;
    writeFileSync(join(t.root, "a.pdf"), pdfWith("Second lemur words, changed"));
    t.index.sync();
    // An old copy arriving late for the path, after its PDF changed: refused, nothing kept.
    const pages = t.store.pages(hash);
    const many = Array.from({ length: 45 }, (_, i) => ({
      n: i + 1,
      text: `${pages[0]?.text} page ${i + 1}`,
    }));
    expect(t.index.putPdfText("a.pdf", hash, 1, t.store.epoch, many)).toBe(false);
    expect(t.hits("lemur")).toEqual([]);
    expect(t.index.db.prepare("select count(*) c from pdf_pages").get()).toEqual({ c: 0 });
    // And a hash recorded only where the row is still the one snapshotted.
    expect(t.index.setPdfHash("a.pdf", 1, 1, hash)).toBe(false);
  });

  test("a PDF's text already copied is kept when it is hashed again, and copied anew after Read again", async () => {
    const t = setup({ "a.pdf": "Beaver words" });
    await t.drain();
    const hash = t.index.pdfHashOf("a.pdf") ?? "";
    const ids = () => t.index.db.prepare("select id from pdf_pages where path = 'a.pdf'").all();
    const before = ids();
    // The same bytes at the same reader: nothing copied again (Codex review of merge 1b, finding 2).
    expect(t.index.putPdfText("a.pdf", hash, 1, t.store.epoch, [{ n: 1, text: "Other" }])).toBe(
      true,
    );
    expect(ids()).toEqual(before);
    expect(t.hits("beaver")).toEqual(["a.pdf#1"]);
    // Read again forgets it: the new reading is copied in, though its hash and reader are the same.
    t.index.forgetPdfHashes([hash]);
    expect(t.index.setPdfHash("a.pdf", ...sizeTime(t.root, "a.pdf"), hash)).toBe(true);
    expect(t.index.putPdfText("a.pdf", hash, 1, t.store.epoch, [{ n: 1, text: "Weasel" }])).toBe(
      true,
    );
    expect(t.hits("beaver")).toEqual([]);
    expect(t.hits("weasel")).toEqual(["a.pdf#1"]);
  });

  test("what PDF search reads moves with each batch copied, Read again and the store, which the counter may not", async () => {
    const t = setup({ "a.pdf": "Otter words" });
    await t.drain();
    const hash = t.index.pdfHashOf("a.pdf") ?? "";
    const seen = [t.index.pdfSearchState()];
    t.index.forgetPdfHashes([hash]);
    expect(t.index.setPdfHash("a.pdf", ...sizeTime(t.root, "a.pdf"), hash)).toBe(true);
    // A copy in three batches: each batch's rows change the ranking's statistics before the last.
    const many = Array.from({ length: 45 }, (_, i) => ({ n: i + 1, text: `Otter page ${i + 1}` }));
    const counter: number[] = [];
    expect(
      t.index.putPdfText("a.pdf", hash, 1, t.store.epoch, many, () => {
        seen.push(t.index.pdfSearchState());
        counter.push(t.index.changeCounter());
      }),
    ).toBe(true);
    seen.push(t.index.pdfSearchState());
    // The store's own writes too, with nothing in the index changed.
    t.store.drop([hash]);
    seen.push(t.index.pdfSearchState());
    expect(new Set(seen).size).toBe(seen.length);
    // The batches before the last leave the counter where it was: the state is what tells.
    expect(new Set(counter).size).toBe(1);
  });

  test("two copies of one PDF at once: the later wins whole, the earlier removes only its own rows", async () => {
    const t = setup({ "a.pdf": "Otter words" });
    await t.drain();
    const hash = t.index.pdfHashOf("a.pdf") ?? "";
    const many = Array.from({ length: 45 }, (_, i) => ({ n: i + 1, text: `Otter page ${i + 1}` }));
    // A second process's index on the same cache (Codex review of merge 1b, finding 5).
    const other = new SearchIndex(new Vault(t.root), join(t.root, "..", "cache"));
    try {
      let once = false;
      const first = t.index.putPdfText("a.pdf", hash, 99_999, t.store.epoch, many, () => {
        if (once) return;
        once = true;
        expect(other.putPdfText("a.pdf", hash, 99_999, t.store.epoch, many)).toBe(true);
      });
      expect(first).toBe(false);
    } finally {
      other.close();
    }
    const rows = t.index.db
      .prepare("select gen, count(*) c from pdf_pages where path = 'a.pdf' group by gen")
      .all() as { gen: number; c: number }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.c).toBe(45);
    const doc = t.index.db.prepare("select gen from pdf_docs where path = 'a.pdf'").get();
    expect(doc).toEqual({ gen: rows[0]?.gen });
    expect(t.hits("otter")).toHaveLength(45);
  });

  test("a hash taken before the index took the file in again is not recorded, though size and time are back", async () => {
    const t = setup({ "a.pdf": "Marmot words" });
    await t.drain();
    const hash = t.index.pdfHashOf("a.pdf") ?? "";
    // The job's look at the row, then the file taken in again (same size and time put back) before
    // the job records what it read (Codex recheck of merge 1b, finding 2).
    t.index.syncPaths(["a.pdf"]);
    const row = t.index.pdfsWanting(1, t.store.epoch).find((p) => p.path === "a.pdf");
    if (!row) throw new Error("a.pdf not wanted");
    t.index.syncPaths(["a.pdf"]);
    expect(t.index.setPdfHash("a.pdf", row.size, row.mtime, hash, row.seen)).toBe(false);
    expect(t.index.pdfHashOf("a.pdf")).toBeNull();
    // The row as it is now takes it.
    const now = t.index.pdfsWanting(1, t.store.epoch).find((p) => p.path === "a.pdf");
    expect(t.index.setPdfHash("a.pdf", row.size, row.mtime, hash, now?.seen)).toBe(true);
  });

  test("a copy whose rows were all removed meanwhile never takes up again under a reused generation", async () => {
    // Never copied before, so its first copy is the path's first generation.
    const t = setup({ "a.pdf": "Shrew words" });
    const hash = "c".repeat(64);
    expect(t.index.setPdfHash("a.pdf", ...sizeTime(t.root, "a.pdf"), hash)).toBe(true);
    const file = join(t.root, "a.pdf");
    const many = Array.from({ length: 45 }, (_, i) => ({ n: i + 1, text: `Shrew page ${i + 1}` }));
    const other = new SearchIndex(new Vault(t.root), join(t.root, "..", "cache"));
    try {
      let once = false;
      const first = t.index.putPdfText("a.pdf", hash, 99_999, t.store.epoch, many, () => {
        if (once) return;
        once = true;
        // Its time changes: every row of the path goes (Codex recheck, finding 5); then another
        // process hashes the same bytes again and copies them whole.
        const later = new Date(Date.now() + 60_000);
        utimesSync(file, later, later);
        other.syncPaths(["a.pdf"]);
        const [size, mtime] = sizeTime(t.root, "a.pdf");
        expect(other.setPdfHash("a.pdf", size, mtime, hash)).toBe(true);
        expect(other.putPdfText("a.pdf", hash, 99_999, t.store.epoch, many)).toBe(true);
      });
      expect(first).toBe(false);
    } finally {
      other.close();
    }
    const rows = t.index.db
      .prepare("select gen, count(*) c from pdf_pages where path = 'a.pdf' group by gen")
      .all() as { gen: number; c: number }[];
    expect(rows).toEqual([{ gen: rows[0]?.gen, c: 45 }]);
    expect(t.hits("shrew")).toHaveLength(45);
  });

  test("Read again: a failed PDF read once more, and one named by its path; nothing else", async () => {
    const t = setup({ "good.pdf": "Fine heron words", "bad.pdf": "Broken lynx words" });
    await t.drain();
    expect(t.r.calls).toHaveLength(2);
    // bad.pdf's reading is recorded as failed, as a crashed reader leaves it.
    const bad = t.index.pdfHashOf("bad.pdf") ?? "";
    expect(bad).toMatch(/^[0-9a-f]{64}$/);
    t.store.put(bad, 1, {
      pages: 1,
      text: [],
      check: "",
      notRead: [{ why: "failed", pages: [[1, 1]] }],
    });
    // Without Read again, nothing is read twice.
    await t.drain();
    expect(t.r.calls).toHaveLength(2);
    expect(await readPdfsAgain(t.index, t.store)).toBe(true);
    await t.drain();
    expect(t.r.calls).toHaveLength(3);
    expect(t.r.calls.at(-1)).toBeTruthy();
    expect(t.hits("lynx")).toEqual(["bad.pdf#1"]);
    // One by its path, read again though it was read well.
    expect(await readPdfsAgain(t.index, t.store, "good.pdf")).toBe(true);
    await t.drain();
    expect(t.r.calls).toHaveLength(4);
    expect(t.hits("heron")).toEqual(["good.pdf#1"]);
    // A path the index has no PDF hash for.
    expect(await readPdfsAgain(t.index, t.store, "none.pdf")).toBe(false);
  });

  test("a real reader that crashes: recorded, not read again, then read by Read again", async () => {
    const t = setup({ "note.md": "A note." });
    writeFileSync(join(t.root, "crash.pdf"), textPdf(3));
    t.index.sync();
    let crashes = true;
    const launches: string[] = [];
    // The real reader; while `crashes`, its processes get a heap too small to start, so each one
    // dies as a reader that crashed does (an exit that is not its own).
    const read = (file: string, o?: Parameters<typeof readPdf>[1]) => {
      launches.push(file);
      return readPdf(file, { ...o, ...(crashes ? { limits: { heapMb: 1 } } : {}) });
    };
    const drain = async () => {
      const skip = new Set<string>();
      for (;;) {
        const left = await pdfJobStep({
          index: t.index,
          store: t.store,
          vaultRoot: t.root,
          tmp: join(t.root, "..", "tmp"),
          read,
          skip,
          refused: new Map(),
        });
        if (!left) break;
      }
    };
    await drain();
    expect(launches).toHaveLength(1);
    const hash = t.index.pdfHashOf("crash.pdf") ?? "";
    const kept = t.store.get(hash);
    expect(kept?.notRead.some((x) => x.why === "unreadable" || x.why === "failed")).toBe(true);
    expect(t.store.pages(hash)).toEqual([]);
    // Recorded, so not read again by itself, however often the job looks.
    await drain();
    await drain();
    expect(launches).toHaveLength(1);
    // Read again: read once more, and this time it reads.
    crashes = false;
    expect(await readPdfsAgain(t.index, t.store)).toBe(true);
    await drain();
    expect(launches).toHaveLength(2);
    expect(t.store.pages(t.index.pdfHashOf("crash.pdf") ?? "")).toHaveLength(3);
  }, 120_000);

  test("Pompom Read arriving: every PDF copied in again from the store, only scanned pages read, none snapshotted", async () => {
    const t = setup({ "a.pdf": "Otter words", "b.pdf": "Scanned" });
    // b.pdf's one page is scanned: the text reader finds nothing on it.
    const read = async (file: string): Promise<PdfRead> => {
      const words = readFileSync(file, "utf8").split("\n")[1] ?? "";
      return {
        pages: 1,
        title: "",
        check: "",
        embedded: false,
        xfa: false,
        read: [
          words === "Scanned"
            ? { n: 1, lines: [], check: "", state: "scanned" }
            : { n: 1, lines: [{ text: words, y: 700, size: 10 }], check: "", state: "read" },
        ],
        unreached: [],
      };
    };
    const tmp = join(t.root, "..", "tmp");
    const scannedRead: number[] = [];
    // A reader busy for the moment: the page is left for later.
    let later = false;
    const drain = async (pictures?: PictureReading) => {
      const skip = new Set<string>();
      for (;;) {
        const left = await pdfJobStep({
          index: t.index,
          store: t.store,
          vaultRoot: t.root,
          tmp,
          read,
          skip,
          refused: new Map(),
          ...(pictures
            ? {
                pictures,
                readScanned: async (_f: string, n: number) => {
                  scannedRead.push(n);
                  if (later) return { n, ok: false as const, why: "later" as const };
                  return {
                    n,
                    ok: true as const,
                    lines: [{ text: "Kingfisher receipt", y: 10, size: 10 }],
                    codes: [],
                    complete: true,
                  };
                },
              }
            : {}),
        });
        if (!left) break;
      }
    };
    await drain();
    expect(t.hits("otter")).toEqual(["a.pdf#1"]);
    expect(t.hits("kingfisher")).toEqual([]);
    expect(t.index.pdfsWanting(textVersion(1, false), t.store.epoch)).toEqual([]);
    // Read is here: the index wants every PDF at the new text version.
    const pictures: PictureReading = {
      read: async () => ({ ok: false, reason: "failed" }),
      stage: () => "job",
      stageBytes: () => "job",
      drop: () => {},
    };
    expect(t.index.pdfsWanting(textVersion(1, true), t.store.epoch)).toHaveLength(2);
    // a.pdf cannot be opened now: copied from the store all the same, never snapshotted.
    later = true;
    chmodSync(join(t.root, "a.pdf"), 0o000);
    try {
      await drain(pictures);
    } finally {
      chmodSync(join(t.root, "a.pdf"), 0o644);
    }
    // b.pdf's page left for later: tried once this round, still wanted for the next.
    expect(scannedRead).toEqual([1]);
    expect(t.hits("otter")).toEqual(["a.pdf#1"]);
    expect(t.index.pdfsWanting(textVersion(1, true), t.store.epoch).map((p) => p.path)).toEqual([
      "b.pdf",
    ]);
    later = false;
    await drain(pictures);
    expect(scannedRead).toEqual([1, 1]);
    expect(t.hits("otter")).toEqual(["a.pdf#1"]);
    expect(t.hits("kingfisher")).toEqual(["b.pdf#1"]);
    expect(t.index.pdfsWanting(textVersion(1, true), t.store.epoch)).toEqual([]);
  });
});

// Choice 21 (docs/capture-step4-1b-plan.md): a contentless_delete table keeps deleted rows in bm25's
// totals; the job mends them by filling a new table from the pages and the store and swapping it in.
describe("bm25's totals for the PDF tables, mended", () => {
  const rank = (index: SearchIndex, word: string) =>
    (
      index.db
        .prepare("select rank from pdf_fts where pdf_fts match ? order by rank limit 1")
        .get(word) as { rank: number } | undefined
    )?.rank;
  const many = (n: number) =>
    Object.fromEntries(
      Array.from({ length: n }, (_, i) => [
        `p${i}.pdf`,
        `filler${i} words ${"padding ".repeat(i)}`,
      ]),
    );

  test("deleted rows stay counted until mended; mended, ranking is a fresh index's", async () => {
    const t = setup({ ...many(6), "keep.pdf": "lynx words here" });
    await t.drain();
    for (let i = 0; i < 6; i++) rmSync(join(t.root, `p${i}.pdf`));
    t.index.sync();
    expect(t.index.pdfFtsCounts()).toEqual({ counted: 7, real: 1 });
    // Under the slack, nothing is done.
    expect(t.index.mendPdfFts(20, 1000)).toBe(false);
    expect(t.index.pdfFtsCounts().counted).toBe(7);
    const fresh = setup({ "keep.pdf": "lynx words here" });
    await fresh.drain();
    expect(rank(t.index, "lynx")).not.toBe(rank(fresh.index, "lynx"));
    while (t.index.mendPdfFts(20, 0));
    expect(t.index.pdfFtsCounts()).toEqual({ counted: 1, real: 1 });
    expect(rank(t.index, "lynx")).toBe(rank(fresh.index, "lynx"));
    expect(t.hits("lynx")).toEqual(["keep.pdf#1"]);
    expect(t.hits("filler1")).toEqual([]);
    // Nothing more to mend, and nothing of the mending left behind.
    expect(t.index.mendPdfFts(20, 0)).toBe(false);
    expect(
      t.index.db.prepare("select name from sqlite_master where name like 'pdf_fts_mend%'").all(),
    ).toEqual([]);
  });

  test("pages copied in and removed while it mends are taken in at the swap", async () => {
    const t = setup({ ...many(8), "a.pdf": "aardvark words", "b.pdf": "badger words" });
    await t.drain();
    for (let i = 0; i < 8; i++) rmSync(join(t.root, `p${i}.pdf`));
    t.index.sync();
    const first = t.index.db.prepare("select path from pdf_pages order by id limit 1").get() as {
      path: string;
    };
    const other = first.path === "a.pdf" ? "b.pdf" : "a.pdf";
    // Begun, and the first page copied (one page a step).
    expect(t.index.mendPdfFts(1, 0)).toBe(true);
    expect(t.index.mendPdfFts(1, 0)).toBe(true);
    // Meanwhile the PDF copied is removed and c.pdf arrives.
    rmSync(join(t.root, first.path));
    writeFileSync(join(t.root, "c.pdf"), pdfWith("cormorant words"));
    t.index.sync();
    await t.drain();
    while (t.index.mendPdfFts(1, 0));
    const word = (p: string) => (p === "a.pdf" ? "aardvark" : "badger");
    expect(t.hits(word(first.path))).toEqual([]);
    // Not even left in the table, where only the join to its pages would hide it.
    expect(
      t.index.db.prepare("select rowid from pdf_fts where pdf_fts match ?").all(word(first.path)),
    ).toEqual([]);
    expect(t.hits(word(other))).toEqual([`${other}#1`]);
    expect(t.hits("cormorant")).toEqual(["c.pdf#1"]);
    expect(t.index.pdfFtsCounts().real).toBe(2);
  });

  test("a full rebuild of the index drops a mending left half-way", async () => {
    const t = setup({ ...many(4), "a.pdf": "aardvark words" });
    await t.drain();
    for (let i = 0; i < 4; i++) rmSync(join(t.root, `p${i}.pdf`));
    t.index.sync();
    expect(t.index.mendPdfFts(1, 0)).toBe(true);
    // An index from another schema is rebuilt as it opens.
    t.index.db.prepare("update meta set v = '0' where k = 'schema'").run();
    t.store.close();
    t.index.close();
    const again = new SearchIndex(new Vault(t.root), join(t.root, "..", "cache"));
    try {
      expect(
        again.db.prepare("select name from sqlite_master where name like 'pdf_fts_mend%'").all(),
      ).toEqual([]);
      expect(again.mendPdfFts(1, 0)).toBe(false);
    } finally {
      again.close();
    }
  });

  test("a store made again by another reader is seen at once by the index's own handle", () => {
    const t = setup({ "a.pdf": "Words" });
    const cache = dirname(t.store.file);
    const before = t.index.pdfText()?.epoch;
    const name = READER_NAME === "vision" ? ("paddle" as const) : ("vision" as const);
    const other = PdfStore.open(cache, { readerName: name });
    expect(other.epoch).not.toBe(before);
    expect(t.index.pdfText()?.epoch).toBe(other.epoch);
    other.close();
  });
});
