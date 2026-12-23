// A PDF's scanned pages read by Pompom Read (docs/capture-step5-plan.md, part A item 4), with the
// drawer and the reader stubbed: which pages are scanned; a page's reading as the PDF's page,
// marked as read from a picture, with what was not read said again; a page drawn, staged, read in
// the background and its drawing always removed, giving way to a capture's picture and waiting on a
// busy reader; and the job reading only scanned pages of a PDF the store already has.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { type PictureReading, READ_VERSION } from "../read/picture-capture.ts";
import type { PictureRead, ReadLine } from "../read/reader.ts";
import { pdfOutcome, textForStore } from "./pdf-capture.ts";
import { readIntoStore, storedCurrent, storedReadEnough, textVersion } from "./pdf-job.ts";
import type { PdfPage, PdfRead } from "./pdf-reader.ts";
import {
  readFromPicture,
  readScannedPage,
  type ScannedPage,
  scannedPagesOf,
  withScanned,
} from "./pdf-scanned.ts";
import { PdfStore, type StoredPdf } from "./pdf-store.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-pdf-scanned-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const pageOf = (n: number, texts: string[], state: PdfPage["state"] = "read"): PdfPage => ({
  n,
  lines: texts.map((text, i) => ({ text, y: 700 - i * 12, size: 10 })),
  check: "",
  state,
});

/** A PDF read by the text reader: page 1 its own words, the rest as given. */
const readOf = (pages: PdfPage[], title = ""): PdfRead => ({
  pages: pages.length,
  title,
  check: "",
  embedded: false,
  xfa: false,
  read: pages,
  unreached: [],
});

const ok = (n: number, texts: string[], codes: string[] = [], complete = true): ScannedPage => ({
  n,
  ok: true,
  lines: texts.map((text, i) => ({ text, y: 100 + i * 40, size: 30 })),
  codes,
  complete,
});

describe("Scanned pages, as the PDF's pages", () => {
  const outcome = pdfOutcome(
    readOf([
      pageOf(1, ["Our own words on page one."]),
      pageOf(2, [], "scanned"),
      pageOf(3, [], "scanned"),
      pageOf(4, [], "scanned"),
      pageOf(5, [], "scanned"),
      pageOf(6, [], "garbled"),
    ]),
    "scan.pdf",
  );

  test("the scanned pages are listed first to last", () => {
    expect(scannedPagesOf(outcome)).toEqual([2, 3, 4, 5]);
    expect(scannedPagesOf(pdfOutcome(readOf([pageOf(1, ["x"])]), "a.pdf"))).toEqual([]);
  });

  test("a page read becomes a page of text read from a picture; what was not read is said again", () => {
    const out = withScanned(outcome, [
      ok(2, ["Receipt", "Total 12.40"], ["https://example.com/r/1"]),
      { n: 3, ok: false, why: "failed" },
      { n: 4, ok: false, why: "time" },
      { n: 5, ok: false, why: "later" },
    ]);
    expect(out.pages.find((p) => p.n === 2)).toEqual({
      n: 2,
      text: "Receipt Total 12.40\n\nhttps://example.com/r/1",
      state: "read",
      picture: true,
    });
    // The page not read stays scanned; failed, late and garbled are each said as such.
    expect(out.pages.find((p) => p.n === 3)?.state).toBe("scanned");
    expect(out.facts.notRead).toEqual([
      { why: "garbled", pages: [[6, 6]] },
      { why: "scanned", pages: [[5, 5]] },
      { why: "failed", pages: [[3, 3]] },
      { why: "time", pages: [[4, 4]] },
    ]);
    expect(out.facts.picture).toEqual([[2, 2]]);
    expect(out.readVersion).toBe(READ_VERSION);
    expect(out.full).toBe(false);
    // The check reads the page's words and codes as well as the PDF's own.
    expect(out.check).toContain("Total 12.40");
    expect(out.check).toContain("https://example.com/r/1");
    expect(out.check).toContain("Our own words on page one.");
    expect(readFromPicture(out)).toBe(true);
    // The store is told which page came from a picture, and by which Read.
    const stored = textForStore(out);
    expect(stored.text.find((p) => p.n === 2)?.picture).toBe(true);
    expect(stored.text.find((p) => p.n === 1)?.picture).toBeUndefined();
    expect(stored.readVersion).toBe(READ_VERSION);
  });

  test("every scanned page read in full: read in full, nothing said", () => {
    const only = pdfOutcome(readOf([pageOf(1, [], "scanned"), pageOf(2, [], "scanned")]), "x.pdf");
    const out = withScanned(only, [ok(1, ["One"]), ok(2, ["Two"])]);
    expect(out.facts.notRead).toEqual([]);
    expect(out.full).toBe(true);
    expect(out.facts.picture).toEqual([[1, 2]]);
  });

  test("a page whose text was cut at the reader's 1 MB is said as not read in full", () => {
    const only = pdfOutcome(readOf([pageOf(1, [], "scanned")]), "x.pdf");
    const out = withScanned(only, [ok(1, ["Lots"], [], false)]);
    expect(out.facts.notRead).toEqual([{ why: "failed", pages: [[1, 1]] }]);
    expect(out.pages[0]?.text).toBe("Lots");
  });

  test("no reader for any page: the PDF as it was, nothing marked", () => {
    const out = withScanned(
      outcome,
      [2, 3, 4, 5].map((n) => ({ n, ok: false, why: "later" }) as ScannedPage),
    );
    expect(out.pages).toEqual(outcome.pages);
    expect(out.facts.picture).toBeUndefined();
    expect(out.readVersion).toBeUndefined();
    expect(out.facts.notRead).toContainEqual({ why: "scanned", pages: [[2, 5]] });
    expect(readFromPicture(out)).toBe(false);
    expect(withScanned(outcome, [])).toBe(outcome);
  });

  test("a PDF is never named from a page read from a picture: its name names its attachment too", () => {
    const scan = pdfOutcome(readOf([pageOf(1, [], "scanned")]), "IMG_0042.pdf");
    expect(scan.title).toBe("IMG_0042");
    expect(withScanned(scan, [ok(1, ["Tenancy agreement", "Flat 3"])]).title).toBe("IMG_0042");
  });
});

/** A Pompom Read stub: answers in turn, recording what was read, staged and dropped. */
function stubReading(answers: PictureRead[], o: { stageBytes?: boolean; throws?: boolean } = {}) {
  const reads: { name: string; background: boolean }[] = [];
  const staged: Uint8Array[] = [];
  const dropped: string[] = [];
  const reading: PictureReading = {
    read: async (name, opts) => {
      reads.push({ name, background: opts?.background === true });
      return answers.shift() ?? { ok: false, reason: "failed" };
    },
    stage: () => {
      throw new Error("a page is staged from its bytes");
    },
    drop: (name) => dropped.push(name),
  };
  if (o.stageBytes !== false)
    reading.stageBytes = (png) => {
      if (o.throws) throw new Error("no room");
      staged.push(png);
      return `job-${staged.length}`;
    };
  return { reading, reads, staged, dropped };
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const drawn = async () => ({ png: Buffer.from(PNG), width: 1700, height: 2200 });
const line = (text: string, y: number, h = 0.02): ReadLine => ({
  text,
  box: [0.1, y, 0.5, h],
  confidence: 1,
});
const readOk = (lines: ReadLine[], extra: Partial<Extract<PictureRead, { ok: true }>> = {}) =>
  ({
    ok: true,
    lines,
    codes: [],
    width: 1700,
    height: 2200,
    frames: 1,
    complete: true,
    ...extra,
  }) as PictureRead;

describe("Reading one scanned page", () => {
  test("drawn, staged, read in the background, its lines placed by their boxes, its drawing removed", async () => {
    const r = stubReading([
      readOk([line("second  line", 0.5), line("  ", 0.3), line("First", 0.1)], {
        codes: [{ kind: "qr", text: " https://a.example ", box: [0, 0, 0.1, 0.1] }],
      }),
    ]);
    const asked: [string, number][] = [];
    const page = await readScannedPage("/x.pdf", 3, {
      reading: r.reading,
      draw: async (pdf, n) => {
        asked.push([pdf, n]);
        return drawn();
      },
    });
    expect(asked).toEqual([["/x.pdf", 3]]);
    expect(r.reads).toEqual([{ name: "job-1", background: true }]);
    expect(r.dropped).toEqual(["job-1"]);
    expect(page).toEqual({
      n: 3,
      ok: true,
      lines: [
        { text: "First", y: 0.1 * 2200, size: 0.02 * 2200 },
        { text: "second line", y: 0.5 * 2200, size: 0.02 * 2200 },
      ],
      codes: ["https://a.example"],
      complete: true,
    });
  });

  test("given way to a capture's picture, it is read again at once; a busy reader is asked again", async () => {
    const r = stubReading([
      { ok: false, reason: "yielded" },
      { ok: false, reason: "busy" },
      readOk([line("Read at last", 0.1)]),
    ]);
    const page = await readScannedPage("/x.pdf", 1, { reading: r.reading, draw: drawn });
    expect(page.ok).toBe(true);
    expect(r.reads).toHaveLength(3);
    expect(r.reads.every((x) => x.name === "job-1" && x.background)).toBe(true);
    // Drawn and staged once, removed once.
    expect(r.staged).toHaveLength(1);
    expect(r.dropped).toEqual(["job-1"]);
  });

  test("failed, too slow, or no reader: why, and the drawing removed every time", async () => {
    for (const [reason, why] of [
      ["failed", "failed"],
      ["too-large", "failed"],
      ["time", "time"],
      ["no-reader", "later"],
      ["cancelled", "later"],
    ] as const) {
      const r = stubReading([{ ok: false, reason }]);
      expect(await readScannedPage("/x.pdf", 2, { reading: r.reading, draw: drawn })).toEqual({
        n: 2,
        ok: false,
        why,
      });
      expect(r.dropped).toEqual(["job-1"]);
    }
  });

  test("a page that keeps giving way ends at its one deadline, starved, never looping on (capture fixes D)", async () => {
    // Before, a yielded page was asked again with no deadline: this never ended.
    const r = stubReading([]);
    r.reading.read = async (name, opts) => {
      r.reads.push({ name, background: opts?.background === true });
      await new Promise((t) => setTimeout(t, 5));
      return { ok: false, reason: "yielded" };
    };
    const page = await readScannedPage("/x.pdf", 4, {
      reading: r.reading,
      draw: drawn,
      mostMs: 60,
      defer: true,
    });
    expect(page).toEqual({ n: 4, ok: false, why: "later", starved: true });
    expect(r.reads.length).toBeGreaterThan(1);
    expect(r.dropped).toEqual(["job-1"]);
  }, 5_000);

  test("a starved reading (its processor time unspent) is later and starved, so the check is tried again", async () => {
    const r = stubReading([{ ok: false, reason: "later" }]);
    expect(
      await readScannedPage("/x.pdf", 5, { reading: r.reading, draw: drawn, defer: true }),
    ).toEqual({
      n: 5,
      ok: false,
      why: "later",
      starved: true,
    });
  });

  test("a page the drawer could not draw is failed, and nothing is staged or read", async () => {
    const r = stubReading([readOk([])]);
    const page = await readScannedPage("/x.pdf", 2, {
      reading: r.reading,
      draw: async () => undefined,
    });
    expect(page).toEqual({ n: 2, ok: false, why: "failed" });
    expect(r.staged).toEqual([]);
    expect(r.reads).toEqual([]);
  });

  test("no reader that takes drawn pictures: not drawn at all", async () => {
    const r = stubReading([], { stageBytes: false });
    let draws = 0;
    const page = await readScannedPage("/x.pdf", 2, {
      reading: r.reading,
      draw: async () => {
        draws++;
        return drawn();
      },
    });
    expect(page).toEqual({ n: 2, ok: false, why: "later" });
    expect(draws).toBe(0);
  });

  test("staging that fails is failed; stopped meanwhile is failed and the drawing removed", async () => {
    const thrown = stubReading([], { throws: true });
    expect(await readScannedPage("/x.pdf", 1, { reading: thrown.reading, draw: drawn })).toEqual({
      n: 1,
      ok: false,
      why: "failed",
    });
    const stop = new AbortController();
    const r = stubReading([]);
    r.reading.read = async () => {
      stop.abort();
      return { ok: false, reason: "yielded" };
    };
    const page = await readScannedPage("/x.pdf", 1, {
      reading: r.reading,
      draw: drawn,
      signal: stop.signal,
    });
    expect(page).toEqual({ n: 1, ok: false, why: "failed" });
    expect(r.dropped).toEqual(["job-1"]);
  });

  test("a picture of more than one frame is not read in full", async () => {
    const r = stubReading([readOk([line("x", 0.1)], { frames: 2 })]);
    const page = await readScannedPage("/x.pdf", 1, { reading: r.reading, draw: drawn });
    expect(page.ok && page.complete).toBe(false);
  });
});

describe("When the store's reading is all there is", () => {
  const s = (o: Partial<StoredPdf>): StoredPdf => ({
    hash: "a".repeat(64),
    reader: 1,
    pages: 2,
    notRead: [],
    readAt: 0,
    seenAt: 0,
    readVersion: 0,
    fromPicture: false,
    complete: true,
    ...o,
  });

  test("an older reader's never is; where Pompom Read reads, scanned pages unread or read by an older Read are not", () => {
    expect(storedCurrent(s({ reader: 1 }), 2, false)).toBe(false);
    expect(storedCurrent(s({ reader: 2 }), 2, false)).toBe(true);
    // Where nothing reads pictures, a PDF with scanned pages is as read as it can be.
    expect(storedCurrent(s({ complete: false }), 1, false)).toBe(true);
    expect(storedCurrent(s({ complete: false }), 1, true)).toBe(false);
    expect(storedCurrent(s({ fromPicture: true, readVersion: READ_VERSION }), 1, true)).toBe(true);
    expect(storedCurrent(s({ fromPicture: true, readVersion: READ_VERSION - 1 }), 1, true)).toBe(
      false,
    );
    expect(storedCurrent(s({}), 1, true)).toBe(true);
  });

  test("the quotation check waits for unread scanned pages only, never for a newer Read's redo", () => {
    expect(storedReadEnough(s({ reader: 1 }), 2, true)).toBe(false);
    expect(storedReadEnough(s({ complete: false }), 1, false)).toBe(true);
    expect(storedReadEnough(s({ complete: false }), 1, true)).toBe(false);
    expect(storedReadEnough(s({ fromPicture: true, readVersion: READ_VERSION - 1 }), 1, true)).toBe(
      true,
    );
  });

  test("the index's text version moves when Pompom Read can read here", () => {
    expect(textVersion(1, false)).toBe(1000);
    expect(textVersion(1, true)).toBe(1000 + 2 * READ_VERSION);
    // Scanned pages left for later: one below, so the job takes it again.
    expect(textVersion(1, true, false)).toBe(textVersion(1, true) - 1);
    expect(textVersion(1, true, false)).toBeGreaterThan(textVersion(1, false));
    expect(textVersion(2, false)).toBeGreaterThan(textVersion(1, true));
  });
});

describe("The job and a PDF's scanned pages", () => {
  let n = 0;
  function setup() {
    const dir = join(work, `job-${n++}`);
    const vault = join(dir, "vault");
    mkdirSync(vault, { recursive: true });
    const store = PdfStore.open(join(dir, "cache"));
    const pdf = join(vault, "scan.pdf");
    writeFileSync(pdf, "%PDF-1.7\nscan\n");
    const textReads: string[] = [];
    const read = async (file: string): Promise<PdfRead> => {
      textReads.push(readFileSync(file, "utf8"));
      return readOf([pageOf(1, ["Cover words"]), pageOf(2, [], "scanned")]);
    };
    const pagesRead: number[] = [];
    let words = "Scanned words";
    const readScanned = async (_file: string, page: number): Promise<ScannedPage> => {
      pagesRead.push(page);
      return ok(page, [words]);
    };
    const pictures = stubReading([]).reading;
    return {
      store,
      pdf,
      tmp: join(dir, "tmp"),
      read,
      textReads,
      readScanned,
      pagesRead,
      pictures,
      setWords: (w: string) => {
        words = w;
      },
    };
  }

  test("a starved vault PDF is stored as time and subsequent job runs do not retry it", async () => {
    const t = setup();
    let calls = 0;
    t.pictures.read = async () => {
      calls++;
      return { ok: false, reason: "later" };
    };
    const options = {
      tmp: t.tmp,
      read: t.read,
      pictures: t.pictures,
      readScanned: (file: string, n: number, o: Parameters<typeof readScannedPage>[2]) =>
        readScannedPage(file, n, { ...o, draw: drawn }),
    };
    try {
      const first = await readIntoStore(t.store, t.pdf, options);
      expect(t.store.get(first.hash ?? "")?.notRead).toEqual([{ why: "time", pages: [[2, 2]] }]);
      expect((await readIntoStore(t.store, t.pdf, options)).done).toBe("known");
      expect(calls).toBe(1);
    } finally {
      t.store.close();
    }
  });

  test("with no Pompom Read: its scanned page left unread; once Read is here, only that page is read", async () => {
    const t = setup();
    const first = await readIntoStore(t.store, t.pdf, { tmp: t.tmp, read: t.read });
    expect(first.done).toBe("stored");
    const hash = first.hash ?? "";
    expect(t.store.get(hash)).toMatchObject({ complete: false, fromPicture: false });
    // Without Read, it is as read as it can be.
    expect((await readIntoStore(t.store, t.pdf, { tmp: t.tmp, read: t.read })).done).toBe("known");
    const second = await readIntoStore(t.store, t.pdf, {
      tmp: t.tmp,
      read: t.read,
      pictures: t.pictures,
      readScanned: t.readScanned,
    });
    expect(second.done).toBe("stored");
    // The text reader ran once only; Read read page 2 only.
    expect(t.textReads).toHaveLength(1);
    expect(t.pagesRead).toEqual([2]);
    expect(t.store.pages(hash)).toEqual([
      { n: 1, text: "Cover words" },
      { n: 2, text: "Scanned words", picture: true },
    ]);
    expect(t.store.get(hash)).toMatchObject({
      complete: true,
      fromPicture: true,
      readVersion: READ_VERSION,
    });
    expect(t.store.pictureAt(hash, 2)).toBe(true);
    expect(t.store.pictureAt(hash, 1)).toBe(false);
    // Now all there is: never read again.
    const third = await readIntoStore(t.store, t.pdf, {
      tmp: t.tmp,
      read: t.read,
      pictures: t.pictures,
      readScanned: t.readScanned,
    });
    expect(third.done).toBe("known");
    expect(t.pagesRead).toEqual([2]);
    t.store.close();
  });

  test("pages an older Pompom Read read are read again, and only those", async () => {
    const t = setup();
    const first = await readIntoStore(t.store, t.pdf, { tmp: t.tmp, read: t.read });
    const hash = first.hash ?? "";
    // As an older Read left it: page 2 read from a picture, by Read version 0.
    t.store.put(hash, 1, {
      pages: 2,
      text: [
        { n: 1, text: "Cover words" },
        { n: 2, text: "Old reading", picture: true },
      ],
      check: "Cover words\nOld reading",
      notRead: [],
    });
    expect(t.store.get(hash)).toMatchObject({ fromPicture: true, readVersion: 0 });
    t.setWords("New reading");
    const again = await readIntoStore(t.store, t.pdf, {
      tmp: t.tmp,
      read: t.read,
      pictures: t.pictures,
      readScanned: t.readScanned,
    });
    expect(again.done).toBe("stored");
    expect(t.textReads).toHaveLength(1);
    expect(t.pagesRead).toEqual([2]);
    expect(t.store.page(hash, 2)).toBe("New reading");
    expect(t.store.get(hash)?.readVersion).toBe(READ_VERSION);
    t.store.close();
  });

  test("a newer Read's redo that misses a page keeps the older reading whole", async () => {
    const t = setup();
    const first = await readIntoStore(t.store, t.pdf, { tmp: t.tmp, read: t.read });
    const hash = first.hash ?? "";
    t.store.put(hash, 1, {
      pages: 2,
      text: [
        { n: 1, text: "Cover words" },
        { n: 2, text: "Old reading", picture: true },
      ],
      check: "Cover words\nOld reading",
      notRead: [],
    });
    const again = await readIntoStore(t.store, t.pdf, {
      tmp: t.tmp,
      read: t.read,
      pictures: t.pictures,
      readScanned: async (_f, n) => ({ n, ok: false, why: "time" }),
    });
    expect(again.done).toBe("known");
    expect(t.store.page(hash, 2)).toBe("Old reading");
    expect(t.store.get(hash)).toMatchObject({ readVersion: 0, complete: true, fromPicture: true });
    t.store.close();
  });

  test("a page left for later (a busy reader) stays scanned in the store, to be read again", async () => {
    const t = setup();
    const out = await readIntoStore(t.store, t.pdf, {
      tmp: t.tmp,
      read: t.read,
      pictures: t.pictures,
      readScanned: async (_f, n) => ({ n, ok: false, why: "later" }),
    });
    expect(out.done).toBe("stored");
    expect(t.store.get(out.hash ?? "")).toMatchObject({ complete: false, fromPicture: false });
    t.store.close();
  });

  test("a stop while its scanned pages are read keeps nothing", async () => {
    const t = setup();
    const stop = new AbortController();
    const out = await readIntoStore(t.store, t.pdf, {
      tmp: t.tmp,
      read: t.read,
      pictures: t.pictures,
      signal: stop.signal,
      readScanned: async (_f, page) => {
        stop.abort();
        return ok(page, ["Half"]);
      },
    });
    expect(out.done).toBe("lost");
    expect(t.store.get(out.hash ?? "")).toBeUndefined();
    t.store.close();
  });
});

test("a pending page read is cancelled before its staged file is released", async () => {
  const events: string[] = [];
  let release: ((r: PictureRead) => void) | undefined;
  const reading: PictureReading = {
    stage: () => "page.png",
    stageBytes: () => "page.png",
    read: (_name, o) =>
      new Promise((resolve) => {
        release = resolve;
        const signal = (o as { signal?: AbortSignal })?.signal;
        signal?.addEventListener(
          "abort",
          () => {
            events.push("cancel");
            resolve({ ok: false, reason: "cancelled" });
          },
          { once: true },
        );
      }),
    drop: () => events.push("drop"),
  };
  let result: ScannedPage | undefined;
  const pending = readScannedPage("/scan.pdf", 1, { reading, draw: drawn, mostMs: 10 }).then(
    (r) => {
      result = r;
    },
  );
  await new Promise((r) => setTimeout(r, 50));
  try {
    expect(result).toMatchObject({ ok: false, why: "time" });
    expect(events).toEqual(["cancel", "drop"]);
  } finally {
    release?.({ ok: false, reason: "cancelled" });
    await pending;
  }
});

test("vault scanned starvation is terminal time, with no scanned pages to retry", async () => {
  const r = stubReading([{ ok: false, reason: "later" }]);
  const page = await readScannedPage("/scan.pdf", 1, { reading: r.reading, draw: drawn });
  expect(page).toEqual({ n: 1, ok: false, why: "time" });
  const out = withScanned(pdfOutcome(readOf([pageOf(1, [], "scanned")]), "scan.pdf"), [page]);
  expect(scannedPagesOf(out)).toEqual([]);
  expect(out.full).toBe(false);
});

test("a drawing kept waiting past the page's deadline is starved, and never read", async () => {
  // The deadline starts before the drawing (Codex recheck of part D): a page held in the lane
  // is stopped with the rest of its time, not left waiting on a busy lane.
  let read = false;
  const r = stubReading([]);
  const reading: PictureReading = {
    ...r.reading,
    read: async () => {
      read = true;
      return { ok: false, reason: "failed" };
    },
  };
  const waits = (_pdf: string, _n: number, o?: { signal?: AbortSignal }) =>
    new Promise<undefined>((resolve) => {
      o?.signal?.addEventListener("abort", () => resolve(undefined), { once: true });
    });
  const page = await readScannedPage("/scan.pdf", 1, {
    reading,
    draw: waits,
    mostMs: 20,
    defer: true,
  });
  expect(page).toEqual({ n: 1, ok: false, why: "later", starved: true });
  expect(read).toBe(false);
});
