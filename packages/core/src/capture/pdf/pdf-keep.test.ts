// Keeping a PDF (docs/capture-step4-plan.md, part B), with the reader stubbed: the note's shape,
// its properties, the picture and the PDF beside it, a private PDF in Private, Add to today with
// only a few lines, and Undo taking every file out.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { parseNote } from "../../markdown/parse.ts";
import { dayOn } from "../../tasks/task-writes.ts";
import { dailyPathOf } from "../../tasks/tasks.ts";
import { Vault } from "../../vault/vault.ts";
import { sha256 } from "../../write/records.ts";
import { VaultWriter } from "../../write/writer.ts";
import { checkCapture } from "../check.ts";
import { carryOut, keepCapture, keepWhenChecked, unkeepCapture } from "../keep.ts";
import { listCaptures } from "../lifecycle.ts";
import { CaptureQueue } from "../queue.ts";
import { type PictureReading, READ_VERSION } from "../read/picture-capture.ts";
import { submitCapture } from "../submit.ts";
import { PDF_READER_VERSION, type PdfPage, type PdfRead } from "./pdf-reader.ts";
import type { ScannedPage } from "./pdf-scanned.ts";
import { PdfStore } from "./pdf-store.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-pdf-keep-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** A one-pixel PNG. */
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
    "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082",
  "hex",
);

const lines = (texts: string[]) => texts.map((text, i) => ({ text, y: 700 - i * 12, size: 10 }));
const pageOf = (n: number, texts: string[], state: PdfPage["state"] = "read"): PdfPage => ({
  n,
  lines: lines(texts),
  check: "",
  state,
});

function fakeRead(r: Partial<PdfRead>) {
  return async (): Promise<PdfRead> => ({
    pages: 0,
    title: "",
    check: "",
    embedded: false,
    xfa: false,
    read: [],
    unreached: [],
    ...r,
  });
}

function setup() {
  const dir = mkdtempSync(join(work, "v-"));
  const root = join(dir, "vault");
  mkdirSync(root, { recursive: true });
  const vault = new Vault(root);
  const writer = new VaultWriter(vault, join(dir, "cache"));
  const q = CaptureQueue.open({
    root: join(dir, "captures", "vaultid0000000000"),
    vaultId: "vaultid0000000000",
    vaultPath: root,
    vaultIdAt: () => undefined,
  });
  const captured = async (r: Partial<PdfRead>, name = "paper.pdf") => {
    const data = Buffer.from("%PDF-1.7\nstub\n").toString("base64");
    const { id } = submitCapture(q, { kind: "file", name, data }, { route: "browser" });
    await checkCapture(q, id, { readPdf: fakeRead(r) });
    return id;
  };
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  const done = () => {
    q.close();
    writer.close();
  };
  return { root, vault, writer, q, captured, read, done };
}

const paper = (pages: number): Partial<PdfRead> => ({
  pages,
  title: "Grasp success by chunk length",
  read: Array.from({ length: pages }, (_, i) =>
    pageOf(
      i + 1,
      i === 0
        ? ["We study how the length of action chunks changes grasp success."]
        : [`Page ${i + 1} words.`],
    ),
  ),
  picture: { png: PNG, width: 1, height: 1 },
});

describe("Keeping a PDF", () => {
  test("its note: properties with pages, its name, the picture, the excerpt, the link, the folds", async () => {
    const s = setup();
    const id = await s.captured(paper(24));
    expect(s.q.get(id)?.privacy).toBe("clear");
    const out = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    expect(out.path).toBe("Inbox/Grasp success by chunk length.md");
    const note = s.read(out.path);
    expect(note).toMatch(/\npages: 24\n---\n/);
    expect(note).toContain(
      [
        "# Grasp success by chunk length",
        "",
        "![[Attachments/Grasp success by chunk length, page 1.png]]",
        "",
        "We study how the length of action chunks changes grasp success.",
        "",
        "[[Attachments/Grasp success by chunk length.pdf]] · 24 pages",
        "",
        "> [!note]- Pages 1 to 10",
        "> ### Page 1",
      ].join("\n"),
    );
    expect(note).toContain("> [!note]- Pages 21 to 24");
    expect(existsSync(join(s.root, "Attachments/Grasp success by chunk length.pdf"))).toBe(true);
    expect(existsSync(join(s.root, "Attachments/Grasp success by chunk length, page 1.png"))).toBe(
      true,
    );
    const parsed = parseNote(out.path, note);
    expect(parsed.links.map((l) => l.target).sort()).toEqual([
      "Attachments/Grasp success by chunk length, page 1.png",
      "Attachments/Grasp success by chunk length.pdf",
    ]);
    s.done();
  });

  test("a PDF not read in full goes in Private, its picture and the PDF too", async () => {
    const s = setup();
    const id = await s.captured({
      ...paper(2),
      read: [pageOf(1, [], "scanned"), pageOf(2, ["x"])],
    });
    expect(s.q.get(id)?.privacy).toBe("unread");
    const out = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    expect(out.path.startsWith("Private/Inbox/")).toBe(true);
    expect(s.read(out.path)).toContain("> Page 1 is scanned and not read yet.");
    expect(readdirSync(join(s.root, "Private/Attachments")).sort()).toEqual([
      "Grasp success by chunk length, page 1.png",
      "Grasp success by chunk length.pdf",
    ]);
    expect(existsSync(join(s.root, "Attachments"))).toBe(false);
    s.done();
  });

  test("Add to today puts in only the picture, the excerpt and the link", async () => {
    const s = setup();
    const id = await s.captured(paper(24));
    const out = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "today" }, author: "you" });
    expect(out.path).toBe(dailyPathOf(dayOn(Date.now())));
    const today = s.read(out.path);
    expect(today).toContain("[[Attachments/Grasp success by chunk length.pdf]] · 24 pages");
    expect(today).not.toContain("[!note]-");
    expect(today).not.toContain("Page 2 words.");
    s.done();
  });

  test("Add to today keeps every other part whole beside a PDF's few lines", async () => {
    const s = setup();
    const parts = [
      { file: "text.txt", as: "text" },
      { file: "file", as: "file", name: "paper.pdf" },
    ];
    const id = s.q.stage({
      kind: "file",
      route: "terminal",
      files: new Map<string, Uint8Array>([
        ["text.txt", Buffer.from("My own words about the paper.")],
        ["file", Buffer.from("%PDF-1.7\nstub\n")],
        ["parts.json", Buffer.from(`${JSON.stringify(parts)}\n`)],
      ]),
    });
    await checkCapture(s.q, id, { readPdf: fakeRead(paper(24)) });
    const out = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "today" }, author: "you" });
    const today = s.read(out.path);
    expect(today).toContain("My own words about the paper.");
    // A mixed capture is named by its words, so its files are too.
    expect(today).toContain("[[Attachments/My own words about the paper.pdf]] · 24 pages");
    expect(today).not.toContain("Page 2 words.");
    s.done();
  });

  test("two PDFs and a long text: the whole note stays under 60 KB, each PDF's text sharing it", async () => {
    const s = setup();
    const parts = [
      { file: "text.txt", as: "text" },
      { file: "a", as: "file", name: "a.pdf" },
      { file: "b", as: "file", name: "b.pdf" },
    ];
    const long = (pages: number): Partial<PdfRead> => ({
      ...paper(pages),
      read: Array.from({ length: pages }, (_, i) =>
        pageOf(i + 1, [`Page ${i + 1} ${"words of a long page ".repeat(20)}`]),
      ),
    });
    const id = s.q.stage({
      kind: "file",
      route: "terminal",
      files: new Map<string, Uint8Array>([
        ["text.txt", Buffer.from("My own words. ".repeat(1_400))],
        ["a", Buffer.from("%PDF-1.7\nstub a\n")],
        ["b", Buffer.from("%PDF-1.7\nstub b\n")],
        ["parts.json", Buffer.from(`${JSON.stringify(parts)}\n`)],
      ]),
    });
    await checkCapture(s.q, id, { readPdf: fakeRead(long(300)) });
    const out = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    const note = s.read(out.path);
    expect(Buffer.byteLength(note)).toBeLessThan(60 * 1024);
    expect(note).toContain("My own words.");
    // Both PDFs are in the note, each with some of its text and the line for the rest.
    expect(note.match(/\.pdf\]\] · 300 pages/g)?.length).toBe(2);
    expect(note.match(/> \[!note\]- Pages 1 to/g)?.length).toBe(2);
    expect(note.match(/are not in this note: they are in the PDF\./g)?.length).toBe(2);
    s.done();
  });

  test("two PDFs: each link says its own page count, each fold its own pages", async () => {
    const s = setup();
    const parts = [
      { file: "a", as: "file", name: "a.pdf" },
      { file: "b", as: "file", name: "b.pdf" },
    ];
    const id = s.q.stage({
      kind: "file",
      route: "terminal",
      files: new Map<string, Uint8Array>([
        ["a", Buffer.from("%PDF-1.7\nstub a\n")],
        ["b", Buffer.from("%PDF-1.7\nstub b\n")],
        ["parts.json", Buffer.from(`${JSON.stringify(parts)}\n`)],
      ]),
    });
    const one = fakeRead(paper(1));
    const thirty = fakeRead(paper(30));
    await checkCapture(s.q, id, {
      readPdf: (file: string) => (file.endsWith("/a") || file.endsWith("\\a") ? one() : thirty()),
    });
    const out = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    const note = s.read(out.path);
    expect(note).toMatch(/\.pdf\]\] · 1 page\n/);
    expect(note).toMatch(/\.pdf\]\] · 30 pages\n/);
    expect(note).toContain("> [!note]- Pages 21 to 30");
    s.done();
  });

  test("Undo takes out the note, the PDF and the picture together", async () => {
    const s = setup();
    const id = await s.captured(paper(3));
    const kept = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    unkeepCapture(s.q, s.writer, id, { author: "you" });
    expect(existsSync(join(s.root, kept.path))).toBe(false);
    const attachments = join(s.root, "Attachments");
    expect(existsSync(attachments) ? readdirSync(attachments) : []).toEqual([]);
    s.done();
  });

  test("a PDF that could not be opened: its link says no page count, and it has no pages property", async () => {
    const s = setup();
    const id = await s.captured({ failed: "locked" }, "locked.pdf");
    const out = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    const note = s.read(out.path);
    expect(note).not.toContain("0 pages");
    expect(note).not.toMatch(/\npages:/);
    expect(note).toContain("locked.pdf]]");
    s.done();
  });

  test("no picture drawn: no picture in the note, never an error", async () => {
    const s = setup();
    const { picture: _, ...noPicture } = paper(1);
    const id = await s.captured(noPicture);
    const out = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    expect(s.read(out.path)).not.toContain("page 1.png");
    expect(s.read(out.path)).toContain("· 1 page");
    s.done();
  });
});

describe("A PDF's progress while it is checked", () => {
  test("published for the card only: never firing a pending Keep, gone with the result", async () => {
    const s = setup();
    const data = Buffer.from("%PDF-1.7\nstub\n").toString("base64");
    const { id } = submitCapture(
      s.q,
      { kind: "file", name: "long.pdf", data },
      { route: "browser" },
    );
    expect(keepWhenChecked(s.q, id, { to: { to: "inbox" } })).toBe("pending");
    let t = 1_000_000;
    const seen: unknown[] = [];
    const listed = () => listCaptures(s.q).captures.find((c) => c.id === id);
    const read = async (_file: string, o: { onPage?: (page: number, of: number) => void } = {}) => {
      o.onPage?.(1, 240);
      seen.push(listed()?.reading);
      // The pending Keep waits: the capture is still checking, nothing kept or offered as Clear.
      expect(listed()).toMatchObject({ state: "checking", privacy: "checking" });
      expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toBeNull();
      t += 200;
      o.onPage?.(2, 240); // within a second of the last: not published
      seen.push(listed()?.reading);
      t += 1_000;
      o.onPage?.(12, 240);
      seen.push(listed()?.reading);
      return fakeRead(paper(3))();
    };
    expect(await checkCapture(s.q, id, { readPdf: read, now: () => t })).toEqual({
      checked: true,
      pending: true,
    });
    expect(seen).toEqual([
      { page: 1, of: 240 },
      { page: 1, of: 240 },
      { page: 12, of: 240 },
    ]);
    const after = listed();
    expect(after?.reading).toBeUndefined();
    expect(after).toMatchObject({ state: "ready", privacy: "clear", pages: 3 });
    // Never once the capture is no longer checking, nor for a claim that is not held.
    const row = s.q.get(id);
    expect(row && s.q.reading(id, row.claim_gen, row.revision, { page: 2, of: 3 })).toBe(false);
    expect(listed()?.reading).toBeUndefined();
    expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toMatchObject({
      state: "kept",
    });
    s.done();
  });

  test("Keep puts the PDF's text in the PDF text store, under its bytes' hash, so it is never read again (1b)", async () => {
    const s = setup();
    const store = PdfStore.open(join(s.root, "..", "pdf-cache"));
    const id = await s.captured({ ...paper(3), check: "Author: Ada" });
    const out = keepCapture(s.q, s.vault, s.writer, id, {
      to: { to: "inbox" },
      author: "you",
      pdfStore: store,
    });
    const hash = sha256(
      readFileSync(join(s.root, "Attachments/Grasp success by chunk length.pdf")),
    );
    expect(out.state).toBe("kept");
    expect(store.get(hash)).toMatchObject({ reader: PDF_READER_VERSION, pages: 3 });
    expect(store.pages(hash).map((p) => p.n)).toEqual([1, 2, 3]);
    expect(store.pages(hash)[1]?.text).toBe("Page 2 words.");
    expect(store.checkText(hash)).toContain("Author: Ada");
    // With no store given, nothing is written, and the job reads it later.
    const other = setup();
    const id2 = await other.captured(paper(2), "other.pdf");
    const before = store.revision();
    keepCapture(other.q, other.vault, other.writer, id2, { to: { to: "inbox" }, author: "you" });
    expect(store.revision()).toBe(before);
    store.close();
    other.done();
    s.done();
  });
});

describe("A PDF's scanned pages, read by Pompom Read (capture step 5, merge 1b)", () => {
  /** Pompom Read as the checker sees it; the page's reading itself is `readScanned`'s. */
  const pictures = (): PictureReading => ({
    read: async () => ({ ok: false, reason: "failed" }),
    stage: () => "job",
    stageBytes: () => "job",
    drop: () => {},
  });
  /** Page 1 the PDF's own words, the pages after it scanned. */
  const scan = (pages: number): Partial<PdfRead> => ({
    ...paper(pages),
    read: Array.from({ length: pages }, (_, i) =>
      i === 0
        ? pageOf(1, ["We study how the length of action chunks changes grasp success."])
        : pageOf(i + 1, [], "scanned"),
    ),
  });
  const readAs =
    (words: (n: number) => string[], calls: number[] = []) =>
    async (_file: string, n: number): Promise<ScannedPage> => {
      calls.push(n);
      return {
        n,
        ok: true,
        lines: words(n).map((text, i) => ({ text, y: 100 + 40 * i, size: 30 })),
        codes: [],
        complete: true,
      };
    };
  const submitted = (s: ReturnType<typeof setup>) =>
    submitCapture(
      s.q,
      { kind: "file", name: "scan.pdf", data: Buffer.from("%PDF-1.7\nscan\n").toString("base64") },
      { route: "browser" },
    ).id;

  test("read after the capture's pictures; the note marked as a screenshot; an add takes only the PDF's own words; the store keeps them as read from a picture", async () => {
    const s = setup();
    const id = submitted(s);
    const calls: number[] = [];
    await checkCapture(s.q, id, {
      readPdf: fakeRead(scan(3)),
      pictures: pictures(),
      readScanned: readAs((n) => [`Kingfisher table, page ${n}`], calls),
    });
    expect(calls).toEqual([2, 3]);
    const row = s.q.get(id);
    expect(row?.privacy).toBe("clear");
    const result = join(s.q.root, id, row?.result_dir as string);
    const kept = JSON.parse(readFileSync(join(result, "file.pages.json"), "utf8"));
    expect(kept.pages[1]).toMatchObject({ n: 2, text: "Kingfisher table, page 2", picture: true });
    expect(kept.readVersion).toBe(READ_VERSION);
    // The pages read so far went with the check's result.
    expect(readdirSync(join(s.q.root, id)).some((f) => f.startsWith("pages-"))).toBe(false);
    const store = PdfStore.open(join(s.root, "..", "pdf-cache"));
    const out = keepCapture(s.q, s.vault, s.writer, id, {
      to: { to: "inbox" },
      author: "you",
      pdfStore: store,
    });
    const note = s.read(out.path);
    expect(note).toMatch(/\nscreenshot: true\n/);
    expect(note).toContain("Kingfisher table, page 3");
    const pdf = readdirSync(join(s.root, "Attachments")).find((f) => f.endsWith(".pdf")) ?? "";
    const hash = sha256(readFileSync(join(s.root, "Attachments", pdf)));
    expect(store.get(hash)).toMatchObject({
      fromPicture: true,
      complete: true,
      readVersion: READ_VERSION,
    });
    expect(store.pictureAt(hash, 2)).toBe(true);
    expect(store.pictureAt(hash, 1)).toBe(false);
    store.close();
    // Add to today: no mark goes there, so no word read from a picture either.
    const t = submitted(s);
    await checkCapture(s.q, t, {
      readPdf: fakeRead({ ...scan(2), title: "" }),
      pictures: pictures(),
      readScanned: readAs(() => ["Kingfisher receipt"]),
    });
    const today = s.read(
      keepCapture(s.q, s.vault, s.writer, t, { to: { to: "today" }, author: "you" }).path,
    );
    expect(today).toContain("We study how the length of action chunks");
    expect(today).not.toContain("Kingfisher");
    s.done();
  });

  test("a card number on a scanned page makes the capture Private", async () => {
    const s = setup();
    const id = submitted(s);
    await checkCapture(s.q, id, {
      readPdf: fakeRead(scan(2)),
      pictures: pictures(),
      readScanned: readAs(() => ["Card 4111 1111 1111 1111", "Exp 12/29"]),
    });
    expect(s.q.get(id)?.privacy).toBe("private");
    s.done();
  });

  test("with no Pompom Read the scanned pages stay unread, as before step 5", async () => {
    const s = setup();
    const id = submitted(s);
    const calls: number[] = [];
    await checkCapture(s.q, id, {
      readPdf: fakeRead(scan(2)),
      pictures: null,
      readScanned: readAs(() => ["x"], calls),
    });
    expect(calls).toEqual([]);
    expect(s.q.get(id)?.privacy).toBe("unread");
    s.done();
  });

  test("a check stopped half-way goes on from the next page; a page is kept only under the claim and revision", async () => {
    const s = setup();
    const id = submitted(s);
    const calls: number[] = [];
    const words = readAs((n) => [`Page ${n} read`], calls);
    await expect(
      checkCapture(s.q, id, {
        readPdf: fakeRead(scan(4)),
        pictures: pictures(),
        readScanned: async (f, n) => {
          if (n === 3) throw new Error("Pompom stopped");
          return words(f, n);
        },
      }),
    ).rejects.toThrow(/stopped/);
    expect(calls).toEqual([2]);
    const row = s.q.get(id);
    expect(row?.state).toBe("checking");
    const revision = row?.revision ?? 0;
    expect([...s.q.scannedPages(id, revision, "file").keys()]).toEqual([2]);
    // Housekeeping keeps this revision's pages, and takes an older revision's.
    mkdirSync(join(s.q.root, id, `pages-${revision + 7}`));
    s.q.recover({ scan: true });
    const names = readdirSync(join(s.q.root, id)).filter((f) => f.startsWith("pages-"));
    expect(names).toEqual([`pages-${revision}`]);
    // A malformed page is read again, never trusted.
    const dir = join(s.q.root, id, `pages-${revision}`);
    const [file] = readdirSync(dir);
    writeFileSync(join(dir, (file ?? "").replace(/-2\.json$/, "-4.json")), '{"n":4,"ok":true}');
    expect([...s.q.scannedPages(id, revision, "file").keys()]).toEqual([2]);
    // Not kept for another revision, nor without the claim.
    const claimed = s.q.claim(id, ["checking"], Date.now());
    expect(claimed).toBeTruthy();
    const gen = claimed?.claim_gen ?? 0;
    const page: ScannedPage = { n: 3, ok: false, why: "failed" };
    expect(s.q.keepScanned(id, gen, revision + 1, "file", page)).toBe(false);
    expect(s.q.keepScanned(id, gen + 1, revision, "file", page)).toBe(false);
    s.q.release(id, gen);
    expect(s.q.scannedPages(id, revision, "file").has(3)).toBe(false);
    // Checked again: page 2 is not read again.
    await checkCapture(s.q, id, {
      readPdf: fakeRead(scan(4)),
      pictures: pictures(),
      readScanned: words,
    });
    expect(calls).toEqual([2, 3, 4]);
    const after = s.q.get(id);
    expect(after?.state).toBe("ready");
    const result = join(s.q.root, id, after?.result_dir as string);
    const kept = JSON.parse(readFileSync(join(result, "file.pages.json"), "utf8"));
    expect(kept.pages.map((p: { text: string }) => p.text)).toEqual([
      "We study how the length of action chunks changes grasp success.",
      "Page 2 read",
      "Page 3 read",
      "Page 4 read",
    ]);
    s.done();
  });
});
