// The quotation check with PDFs (docs/capture-step4-1b-plan.md, section 5, build step 3): a private
// or unknown PDF's text joins the corpus from the PDF text store, by the hash the index holds, its
// pages as one continuous text and everything else its reader found; the check holds while a private
// PDF is still being read, or was left partly unread for a reason the table says holds; a public PDF
// never holds it; and a store written since the last update holds the check until one covers it.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PDF_READER_VERSION } from "../capture/pdf/pdf-capture.ts";
import { pdfJobStep, readVersionIntoStore } from "../capture/pdf/pdf-job.ts";
import type { PdfRead } from "../capture/pdf/pdf-reader.ts";
import { PdfStore, type StoredNotRead } from "../capture/pdf/pdf-store.ts";
import { READ_VERSION } from "../capture/read/picture-capture.ts";
import { trashOps } from "../files/trash.ts";
import { Git } from "../history/git.ts";
import { VaultHistory } from "../history/history.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { VaultWriter } from "../write/writer.ts";
import {
  checkQuote,
  type KeyStore,
  PDF_HISTORY_READING,
  PDF_NOT_READ,
  PDF_STILL_READING,
  QuoteFingerprints,
  quoteCheckStarting,
  quotePdfHold,
  waitForQuoteCheck,
} from "./quotes.ts";

const VAULT_ID = "qpdfv4c1t0k2zzzz";
let dir: string;
let root: string;
let cache: string;
let index: SearchIndex;
let fp: QuoteFingerprints | undefined;

function keys(): KeyStore {
  const store = new Map<string, string>();
  return {
    get: async (a: string) => store.get(a) ?? null,
    set: async (a: string, s: string | Uint8Array) => {
      store.set(a, typeof s === "string" ? s : Buffer.from(s).toString());
    },
  };
}

const put = (p: string, body: string | Buffer) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), body);
};

/** A "PDF" whose pages are its lines after the first; a line "META: …" is what else it holds. */
const pdfOf = (pages: string[], meta = "") =>
  Buffer.from(`%PDF-1.7\n${pages.join("\n")}${meta ? `\nMETA: ${meta}` : ""}\n`);

async function read(file: string): Promise<PdfRead> {
  const lines = readFileSync(file, "utf8").split("\n").slice(1, -1);
  const pages = lines.filter((l) => !l.startsWith("META: "));
  const meta = lines.find((l) => l.startsWith("META: "))?.slice(6) ?? "";
  return {
    pages: pages.length,
    title: "",
    check: meta,
    embedded: false,
    xfa: false,
    read: pages.map((text, i) => ({
      n: i + 1,
      lines: [{ text, y: 700, size: 10 }],
      check: "",
      state: "read" as const,
    })),
    unreached: [],
  };
}

async function readPdfs() {
  index.sync();
  const store = PdfStore.open(cache);
  const skip = new Set<string>();
  // Kept between steps: a PDF refused (too large) is not taken again.
  const refused = new Map<string, string>();
  let steps = 0;
  while (
    ++steps < 50 &&
    (await pdfJobStep({
      index,
      store,
      vaultRoot: root,
      tmp: join(dir, "tmp"),
      read,
      skip,
      refused,
    }))
  );
  store.close();
  if (steps >= 50) throw new Error("readPdfs looped");
}

const SECRET = "the board will close the Leeds plant before the summer holidays begin";
const OPEN = "the gripper friction was halved in simulation during the long spring trials";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-quotes-pdf-"));
  root = join(dir, "vault");
  cache = join(dir, "cache");
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [secret]\n`);
  put(
    "Private/Board.pdf",
    pdfOf(
      [
        "Cover page.",
        `Minutes. ${SECRET}.`,
        "It ends with these words: the new owners asked us",
        "to keep every single word of this quiet until March.",
      ],
      "Author: the finance director wrote this outline heading",
    ),
  );
  put("Papers/Open.pdf", pdfOf([`Results. ${OPEN}.`]));
  put("Reading.md", "# Reading\n\n![[Papers/Open.pdf]]\n");
  index = new SearchIndex(new Vault(root), cache);
});
afterEach(() => {
  fp?.close();
  fp = undefined;
  index.close();
  rmSync(dir, { recursive: true, force: true });
});

async function fingerprints() {
  fp = await QuoteFingerprints.open({
    vault: new Vault(root),
    vaultId: VAULT_ID,
    cacheDir: cache,
    keychain: keys(),
  });
  await fp.update({ vault: new Vault(root), index });
  return fp;
}

const hashOf = (path: string) =>
  (index.db.prepare("select hash from files where path = ?").get(path) as { hash: string }).hash;

describe("A private PDF in the quotation check", () => {
  test("eight words copied from a private PDF's page are refused; from a public PDF they are not", async () => {
    await readPdfs();
    const f = await fingerprints();
    expect(f.notReadyBecause).toEqual([]);
    expect(f.check(`Did you know ${SECRET}?`)).toBe("quotes");
    expect(f.check(`Summarise: ${OPEN}.`)).toBe("ok");
    // Fewer than eight words: not caught, as for notes.
    expect(f.check("the board will close the Leeds plant")).toBe("ok");
  });

  test("eight words running over a page break are refused", async () => {
    await readPdfs();
    const f = await fingerprints();
    expect(f.check("the new owners asked us to keep every single word")).toBe("quotes");
  });

  test("words only in what else the reader found (metadata, outline) are refused", async () => {
    await readPdfs();
    const f = await fingerprints();
    expect(f.check("the finance director wrote this outline heading here today")).toBe("ok");
    expect(f.check("Author: the finance director wrote this outline heading")).toBe("quotes");
  });

  test("held while a private PDF is still being read; a public one unread never holds", async () => {
    index.sync();
    const f = await fingerprints();
    expect(f.ready).toBe(false);
    expect(f.notReadyBecause).toContain(PDF_STILL_READING);
    expect(f.check("anything at all")).toBe("unavailable");
    await readPdfs();
    await f.update({ vault: new Vault(root), index });
    expect(f.ready).toBe(true);
    // A new public PDF not yet read: the check stays ready.
    put("Papers/New.pdf", pdfOf(["Fresh public words."]));
    index.sync();
    await f.update({ vault: new Vault(root), index });
    expect(f.ready).toBe(true);
    // A private one changed since it was read: held until it is read again.
    put("Private/Board.pdf", pdfOf(["Cover page.", "New minutes entirely, other words."]));
    index.sync();
    await f.update({ vault: new Vault(root), index });
    expect(f.notReadyBecause).toContain(PDF_STILL_READING);
    await readPdfs();
    await f.update({ vault: new Vault(root), index });
    expect(f.ready).toBe(true);
    expect(f.check(`Did you know ${SECRET}?`)).toBe("ok");
  });

  test("an older reader's text holds the check but stays in it meanwhile", async () => {
    await readPdfs();
    const store = PdfStore.open(cache);
    const hash = hashOf("Private/Board.pdf");
    // As an older Pompom's reader left it (put never replaces a newer reading with an older one).
    store.drop([hash]);
    store.put(hash, PDF_READER_VERSION - 1, {
      pages: 1,
      text: [{ n: 1, text: `Old reading. ${SECRET}.` }],
      check: "",
      notRead: [],
    });
    store.close();
    const f = await fingerprints();
    expect(f.notReadyBecause).toContain(PDF_STILL_READING);
    expect(f.ready).toBe(false);
    expect(f.check(`Did you know ${SECRET}?`)).toBe("unavailable");
  });

  test("where Pompom Read reads, a private PDF's scanned pages hold the check until read; where it does not, they never do", async () => {
    await readPdfs();
    const hash = hashOf("Private/Board.pdf");
    const store = PdfStore.open(cache);
    store.drop([hash]);
    store.put(hash, PDF_READER_VERSION, {
      pages: 5,
      text: [{ n: 2, text: `Minutes. ${SECRET}.` }],
      check: "",
      notRead: [{ why: "scanned", pages: [[5, 5]] }],
    });
    store.close();
    const open = async (canRead: boolean) => {
      fp?.close();
      fp = await QuoteFingerprints.open({
        vault: new Vault(root),
        vaultId: VAULT_ID,
        cacheDir: cache,
        keychain: keys(),
      });
      fp.canReadPictures = () => canRead;
      await fp.update({ vault: new Vault(root), index });
      return fp;
    };
    const without = await open(false);
    expect(without.notReadyBecause).not.toContain(PDF_STILL_READING);
    expect(without.ready).toBe(true);
    const withRead = await open(true);
    expect(withRead.notReadyBecause).toContain(PDF_STILL_READING);
    // Its words already read stay in the check meanwhile.
    expect(withRead.check(`Did you know ${SECRET}?`)).toBe("unavailable");
    // Left out (while a reader could not read), it stays out when the reader is well again.
    const out = PdfStore.open(cache);
    out.leaveOut(hash, "Private/Board.pdf");
    await withRead.update({ vault: new Vault(root), index });
    expect(withRead.notReadyBecause).not.toContain(PDF_STILL_READING);
    out.putBack(hash);
    out.close();
    // Page 5 read from a picture: the check is ready, its words in it.
    const after = PdfStore.open(cache);
    after.put(hash, PDF_READER_VERSION, {
      pages: 5,
      text: [
        { n: 2, text: `Minutes. ${SECRET}.` },
        { n: 5, text: "Signed by the chair on the last page of the minutes today.", picture: true },
      ],
      check: "",
      notRead: [],
      readVersion: READ_VERSION,
    });
    after.close();
    await withRead.update({ vault: new Vault(root), index });
    expect(withRead.ready).toBe(true);
    expect(withRead.check("Signed by the chair on the last page of the minutes")).toBe("quotes");
  });

  test("each unread reason holds or not as the table says", async () => {
    await readPdfs();
    const hash = hashOf("Private/Board.pdf");
    const cases: [StoredNotRead, boolean][] = [
      [{ why: "locked" }, true],
      [{ why: "failed", pages: [[2, 2]] }, true],
      [{ why: "time", pages: [[3, 4]] }, true],
      [{ why: "garbled", pages: [[1, 1]] }, true],
      [{ why: "past-500" }, true],
      [{ why: "too-much" }, true],
      [{ why: "too-large" }, true],
      [{ why: "unreadable" }, true],
      [{ why: "scanned", pages: [[1, 1]] }, false],
      [{ why: "embedded" }, false],
      [{ why: "xfa" }, false],
    ];
    const f = await fingerprints();
    for (const [notRead, holds] of cases) {
      const store = PdfStore.open(cache);
      store.put(hash, PDF_READER_VERSION, {
        pages: 4,
        text: [{ n: 2, text: SECRET }],
        check: "",
        notRead: [notRead],
      });
      store.close();
      await f.update({ vault: new Vault(root), index });
      expect([notRead.why, f.notReadyBecause.includes(PDF_NOT_READ)]).toEqual([notRead.why, holds]);
      expect([notRead.why, f.ready]).toEqual([notRead.why, !holds]);
    }
  });

  test("a PDF read again under the same reader, now in full, has its new words in the check", async () => {
    await readPdfs();
    const hash = hashOf("Private/Board.pdf");
    let store = PdfStore.open(cache);
    store.put(
      hash,
      PDF_READER_VERSION,
      {
        pages: 4,
        text: [{ n: 1, text: "Cover page." }],
        check: "",
        notRead: [{ why: "failed", pages: [[2, 4]] }],
      },
      undefined,
      1000,
    );
    store.close();
    const f = await fingerprints();
    expect(f.notReadyBecause).toContain(PDF_NOT_READ);
    store = PdfStore.open(cache);
    store.put(
      hash,
      PDF_READER_VERSION,
      { pages: 4, text: [{ n: 2, text: SECRET }], check: "", notRead: [] },
      undefined,
      2000,
    );
    store.close();
    await f.update({ vault: new Vault(root), index });
    expect(f.ready).toBe(true);
    expect(f.check(`Did you know ${SECRET}?`)).toBe("quotes");
  });

  test("a store written since the update holds the check, and asks for an update", async () => {
    await readPdfs();
    const f = await fingerprints();
    let asked = 0;
    f.onStale = () => {
      asked += 1;
    };
    expect(f.check("nothing private here at all, just eight plain words")).toBe("ok");
    put("Papers/Later.pdf", pdfOf(["Later public words."]));
    await readPdfs();
    expect(f.check("nothing private here at all, just eight plain words")).toBe("unavailable");
    expect(asked).toBe(1);
    await f.update({ vault: new Vault(root), index });
    expect(f.check("nothing private here at all, just eight plain words")).toBe("ok");
    // Release the index's reader before deleting the store, as Windows requires. The live
    // quotation check must still notice that the store it covered has gone.
    index.pdfText()?.close();
    rmSync(join(cache, "pdf-text.db"), { force: true });
    rmSync(join(cache, "pdf-text.db-wal"), { force: true });
    rmSync(join(cache, "pdf-text.db-shm"), { force: true });
    expect(f.check("nothing private here at all, just eight plain words")).toBe("unavailable");
  });

  test("the same bytes at a public and a private path: the private one's text is in the check", async () => {
    put("Papers/Copy.pdf", readFileSync(join(root, "Private/Board.pdf")));
    put("Reading.md", "# Reading\n\n![[Papers/Open.pdf]] ![[Papers/Copy.pdf]]\n");
    await readPdfs();
    const f = await fingerprints();
    expect(f.check(`Did you know ${SECRET}?`)).toBe("quotes");
  });

  test("a private PDF too large to read holds as one that could not be read, not as one being read", async () => {
    put("Private/Huge.pdf", "%PDF-1.7\n");
    truncateSync(join(root, "Private/Huge.pdf"), 201 * 1024 * 1024);
    await readPdfs();
    const f = await fingerprints();
    expect(f.notReadyBecause).toContain(PDF_NOT_READ);
    expect(f.notReadyBecause).not.toContain(PDF_STILL_READING);
  });

  test("a PDF of unknown privacy (a note failed to index, nothing refers to it) holds the check", async () => {
    put("Loose.pdf", pdfOf([`Loose page. ${OPEN} and more`]));
    await readPdfs();
    let f = await fingerprints();
    expect(f.check(`Summarise: ${OPEN}.`)).toBe("ok");
    fp?.close();
    index.db.prepare("insert into failed(path) values (?)").run("Broken.md");
    f = await fingerprints();
    // Unknown: in the corpus (the update itself is not ready, since the index is not complete).
    expect(index.attachmentPrivacy("Loose.pdf")).toBe("unknown");
    expect(f.ready).toBe(false);
  });
});

describe("Private PDFs' versions in the trash and in history", () => {
  let writer: VaultWriter;
  let history: VaultHistory;
  let clock: number;
  beforeEach(async () => {
    clock = Date.UTC(2026, 10, 6, 9);
    writer = new VaultWriter(new Vault(root), cache, { now: () => clock });
    history = new VaultHistory(root, cache, writer.records, { now: () => clock });
    expect((await history.open()).state).toBe("ready");
    await history.catchUp();
  });
  afterEach(() => writer.close());

  const update = (f: QuoteFingerprints) =>
    f.update({ vault: new Vault(root), index, records: writer.records, history });

  /** Read every version the check waits on, as the server's job does after the vault's PDFs. */
  async function readVersions(f: QuoteFingerprints) {
    const store = PdfStore.open(cache);
    for (const v of f.pdfVersionsWanted())
      await readVersionIntoStore(store, v, { tmp: join(dir, "tmp"), read });
    store.close();
  }

  async function opened() {
    fp = await QuoteFingerprints.open({
      vault: new Vault(root),
      vaultId: VAULT_ID,
      cacheDir: cache,
      keychain: keys(),
    });
    return fp;
  }

  test("a private PDF in the trash, read before it went, is still in the check", async () => {
    await readPdfs();
    const f = await opened();
    await update(f);
    expect(f.ready).toBe(true);
    const { ops } = trashOps(writer, "Private/Board.pdf", {
      now: clock,
      author: "you",
      private: true,
    });
    writer.change({ kind: "trash", author: "you", reason: "Moved to the trash", ops });
    index.sync();
    await update(f);
    expect(f.notReadyBecause).toEqual([]);
    expect(f.check(`Did you know ${SECRET}?`)).toBe("quotes");
  });

  test("a private PDF in the trash never read holds the check until the job reads it from its bytes", async () => {
    // Trashed before the job ever read it.
    index.sync();
    const { ops } = trashOps(writer, "Private/Board.pdf", {
      now: clock,
      author: "you",
      private: true,
    });
    writer.change({ kind: "trash", author: "you", reason: "Moved to the trash", ops });
    await readPdfs();
    const f = await opened();
    await update(f);
    expect(f.notReadyBecause).toContain(PDF_HISTORY_READING);
    expect(f.pdfVersionsWanted()).toHaveLength(1);
    await readVersions(f);
    await update(f);
    expect(f.pdfVersionsWanted()).toEqual([]);
    expect(f.notReadyBecause).toEqual([]);
    expect(f.check(`Did you know ${SECRET}?`)).toBe("quotes");
  });

  test("a private PDF's past version in history is read from its bytes and held until read", async () => {
    // History has the first Board.pdf; the vault now has another.
    put("Private/Board.pdf", pdfOf(["Cover page.", "Entirely new minutes with other words."]));
    clock += 3600_000;
    await history.catchUp();
    await readPdfs();
    const f = await opened();
    await update(f);
    expect(f.notReadyBecause).toContain(PDF_HISTORY_READING);
    // Left out, it stays out when a reader is well again, and is read all the same.
    const out = PdfStore.open(cache);
    const hash = f.pdfVersionsWanted()[0]?.hash as string;
    out.leaveOut(hash, "Private/Board.pdf");
    await update(f);
    expect(f.notReadyBecause).not.toContain(PDF_HISTORY_READING);
    expect(f.pdfVersionsWanted()).toHaveLength(1);
    out.putBack(hash);
    out.close();
    await update(f);
    expect(f.notReadyBecause).toContain(PDF_HISTORY_READING);
    await readVersions(f);
    await update(f);
    expect(f.notReadyBecause).toEqual([]);
    expect(f.check(`Did you know ${SECRET}?`)).toBe("quotes");
  });

  test("a past version read after its update ends opens no batch reader it leaves running (Windows: the vault's folder stayed held)", async () => {
    // Every `git cat-file --batch` opened, and each one closed: a reader opened after the update's
    // own closed (by the job reading a version later) was never closed, and on Windows its process
    // kept the vault's folder (Codex diagnosis, 30 November 2026, 45 of ~120 Windows runs).
    let readersOpened = 0;
    let readersClosed = 0;
    const real = Git.prototype.objectReader;
    const spy = vi.spyOn(Git.prototype, "objectReader").mockImplementation(async function (
      this: Git,
    ) {
      readersOpened++;
      const r = await real.call(this);
      const close = r.close.bind(r);
      r.close = async () => {
        await close();
        readersClosed++;
      };
      return r;
    });
    try {
      put("Private/Board.pdf", pdfOf(["Cover page.", "Entirely new minutes with other words."]));
      clock += 3600_000;
      await history.catchUp();
      await readPdfs();
      const f = await opened();
      // The first update hashes the version through its batch reader; the second knows the hash.
      await update(f);
      await update(f);
      expect(f.pdfVersionsWanted()).toHaveLength(1);
      // The job's reads open no reader of their own, and every one opened before is closed.
      const beforeJob = readersOpened;
      await readVersions(f);
      expect(readersOpened).toBe(beforeJob);
      expect(readersOpened).toBeGreaterThan(0);
      expect(readersClosed).toBe(readersOpened);
      await update(f);
      expect(f.notReadyBecause).toEqual([]);
      expect(f.check(`Did you know ${SECRET}?`)).toBe("quotes");
    } finally {
      spy.mockRestore();
    }
  });

  test("a public PDF that could not be read, moved, leaves no version holding the check; once that public copy is gone, the version holds again (6 November 2026)", async () => {
    await readPdfs();
    // Open.pdf could not be read (locked), as a broken PDF would be.
    const hash = hashOf("Papers/Open.pdf");
    const store = PdfStore.open(cache);
    store.put(hash, PDF_READER_VERSION, {
      pages: 1,
      text: [],
      check: "",
      notRead: [{ why: "locked" }],
    });
    store.close();
    // Its folder renamed: recent undo keeps the move, its old path no longer in the index, so of
    // unknown privacy on its own.
    mkdirSync(join(root, "Read"), { recursive: true });
    writer.change({
      kind: "move",
      author: "you",
      reason: "Renamed",
      ops: [
        {
          op: "move",
          from: "Papers/Open.pdf",
          to: "Read/Open.pdf",
          expected: hash,
        },
      ],
    } as never);
    writeFileSync(join(root, "Reading.md"), "# Reading\n\n![[Read/Open.pdf]]\n");
    await readPdfs();
    expect(hashOf("Read/Open.pdf")).toBe(hash);
    const f = await opened();
    await update(f);
    // The same bytes are public in the vault: the old copy holds nothing back.
    expect(f.notReadyBecause).toEqual([]);
    expect(f.pdfsHeld()).toEqual([]);
    expect(f.ready).toBe(true);
    // The public copy gone from the vault: the version is judged again on its own, and holds
    // (where the version is kept, not the vault's copy, which is gone).
    rmSync(join(root, "Read/Open.pdf"));
    index.sync();
    await update(f);
    expect(f.notReadyBecause).toContain(PDF_NOT_READ);
    expect(f.pdfsHeld()).toEqual([{ path: "Papers/Open.pdf", hash, where: "version" }]);
  });

  test("a public copy changed with its size and time kept no longer lets a private version off (Codex review, 6 November 2026)", async () => {
    await readPdfs();
    const board = readFileSync(join(root, "Private/Board.pdf"));
    const { ops } = trashOps(writer, "Private/Board.pdf", {
      now: clock,
      author: "you",
      private: true,
    });
    writer.change({ kind: "trash", author: "you", reason: "Moved to the trash", ops });
    // The same bytes, public in the vault: the private version in the trash holds nothing back.
    put("Papers/Copy.pdf", board);
    // A whole second, so setting it again below gives the index the very same mtime (a Date
    // carries milliseconds only, and the index compares the disk's own, finer value).
    const kept = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
    utimesSync(join(root, "Papers/Copy.pdf"), kept, kept);
    writeFileSync(
      join(root, "Reading.md"),
      "# Reading\n\n![[Papers/Open.pdf]] ![[Papers/Copy.pdf]]\n",
    );
    await readPdfs();
    const f = await opened();
    await update(f);
    expect(f.ready).toBe(true);
    // Its bytes replaced while Pompom was stopped, its size and time kept: the index cannot tell.
    const before = statSync(join(root, "Papers/Copy.pdf")).mtimeMs;
    writeFileSync(join(root, "Papers/Copy.pdf"), Buffer.alloc(board.length, "x"));
    utimesSync(join(root, "Papers/Copy.pdf"), kept, kept);
    expect(statSync(join(root, "Papers/Copy.pdf")).mtimeMs).toBe(before);
    index.sync();
    await update(f);
    expect(f.check(`Did you know ${SECRET}?`)).toBe("quotes");
  });

  test("a public PDF's past version is not in the check, and never holds it", async () => {
    put("Papers/Open.pdf", pdfOf(["Results changed; the old sentence is gone now."]));
    clock += 3600_000;
    await history.catchUp();
    await readPdfs();
    const f = await opened();
    await update(f);
    // Board.pdf's version is the bytes the vault holds (read already); Open.pdf's old one is
    // public, so nothing waits.
    expect(f.pdfVersionsWanted()).toEqual([]);
    expect(f.ready).toBe(true);
    expect(f.check(`Summarise: ${OPEN}.`)).toBe("ok");
  });
});

describe("A private PDF that could not be read (D21), left out by Ask without checking it", () => {
  /** Board.pdf read, then its reading marked locked, as a reader that could not open it would. */
  async function locked() {
    await readPdfs();
    const hash = hashOf("Private/Board.pdf");
    const store = PdfStore.open(cache);
    store.put(hash, PDF_READER_VERSION, {
      pages: 4,
      text: [{ n: 2, text: SECRET }],
      check: "",
      notRead: [{ why: "locked" }],
    });
    store.close();
    return hash;
  }

  test("it holds, and is named with its hash; the counts say how many private PDFs are read", async () => {
    const hash = await locked();
    const f = await fingerprints();
    expect(f.notReadyBecause).toContain(PDF_NOT_READ);
    expect(f.pdfsHeld()).toEqual([{ path: "Private/Board.pdf", hash, where: "vault" }]);
    expect(f.pdfsRead()).toEqual({ read: 1, of: 1 });
    // As Ask asks for it, by the vault's folder.
    expect(quotePdfHold(new Vault(root).root)).toEqual({
      held: [{ path: "Private/Board.pdf", hash, where: "vault" }],
      ready: false,
      read: 1,
      of: 1,
      reading: false,
      unwell: false,
    });
    expect(quotePdfHold(join(dir, "elsewhere"))).toBeUndefined();
  });

  describe("waiting for the check (docs/ask-check-plan.md, part 3)", () => {
    const LONG = "one two three four five six seven eight";
    const at = () => new Vault(root).root;
    const soon = (ms: number) => Date.now() + ms;

    test("a check catching up is waited for, and the question goes as soon as it is ready", async () => {
      await readPdfs();
      const f = await fingerprints();
      await f.update({ vault: new Vault(root), index });
      expect(f.ready).toBe(true);
      f.invalidate();
      expect(checkQuote(at(), LONG)).toBe("unavailable");
      let done = false;
      const waiting = waitForQuoteCheck(at(), LONG, { until: soon(10_000) }).then(() => {
        done = true;
      });
      await new Promise((r) => setTimeout(r, 50));
      expect(done).toBe(false);
      await f.update({ vault: new Vault(root), index });
      await waiting;
      expect(checkQuote(at(), LONG)).toBe("ok");
    });

    test("a lasting reason is said at once; a change since makes it catching up again", async () => {
      await locked();
      const f = await fingerprints();
      expect(f.notReadyBecause).toContain(PDF_NOT_READ);
      expect(f.lastingHold).toBe(true);
      const from = Date.now();
      await waitForQuoteCheck(at(), LONG, { until: soon(10_000) });
      expect(Date.now() - from).toBeLessThan(1000);
      f.invalidate();
      expect(f.lastingHold).toBe(false);
      f.noteUpdateAsked(true);
      expect(f.lastingHold).toBe(false);
    });

    test("it ends at the limit, and at once when the user leaves", async () => {
      const f = await fingerprints();
      await f.update({ vault: new Vault(root), index });
      f.invalidate();
      const from = Date.now();
      await waitForQuoteCheck(at(), LONG, { until: soon(120) });
      expect(Date.now() - from).toBeGreaterThanOrEqual(100);
      const stop = new AbortController();
      const waiting = waitForQuoteCheck(at(), LONG, { until: soon(10_000), signal: stop.signal });
      const stopped = Date.now();
      stop.abort();
      await waiting;
      expect(Date.now() - stopped).toBeLessThan(1000);
    });

    test("with no check open there is nothing to wait for, unless the server is starting", async () => {
      const from = Date.now();
      await waitForQuoteCheck(join(dir, "elsewhere"), LONG, { until: soon(10_000) });
      expect(Date.now() - from).toBeLessThan(1000);
      const starting = join(dir, "starting");
      quoteCheckStarting(starting, true);
      try {
        const began = Date.now();
        await waitForQuoteCheck(starting, LONG, { until: soon(120) });
        expect(Date.now() - began).toBeGreaterThanOrEqual(100);
      } finally {
        quoteCheckStarting(starting, false);
      }
    });

    test("asking the check does not ask for a second update while one is queued", async () => {
      const hash = await locked();
      const f = await fingerprints();
      const store = PdfStore.open(cache);
      store.leaveOut(hash, "Private/Board.pdf", 1_000);
      store.close();
      await f.update({ vault: new Vault(root), index });
      const later = PdfStore.open(cache);
      later.leaveOut("b".repeat(64), "Private/Other.pdf", 2_000);
      later.close();
      let asked = 0;
      f.onStale = () => {
        asked++;
      };
      f.noteUpdateAsked(true);
      expect(f.check(LONG)).toBe("unavailable");
      expect(asked).toBe(0);
      f.noteUpdateAsked(false);
      expect(f.check(LONG)).toBe("unavailable");
      expect(asked).toBe(1);
    });
  });

  test("asking how things stand while an update is under way queues no second one", async () => {
    const hash = await locked();
    const f = await fingerprints();
    const store = PdfStore.open(cache);
    store.leaveOut(hash, "Private/Board.pdf", 1_000);
    store.close();
    let asked = 0;
    f.onStale = () => {
      asked++;
    };
    // The store is newer than the last update: the look asks for one.
    f.refreshIfStale();
    expect(asked).toBe(1);
    const running = f.update({ vault: new Vault(root), index });
    f.refreshIfStale();
    expect(asked).toBe(1);
    await running;
    expect(f.ready).toBe(true);
    f.refreshIfStale();
    expect(asked).toBe(1);
    expect(quotePdfHold(new Vault(root).root)?.ready).toBe(true);
    // Written to since: a question would find it held, so it does not say ready.
    const later = PdfStore.open(cache);
    later.leaveOut("a".repeat(64), "Private/Other.pdf", 2_000);
    later.close();
    expect(quotePdfHold(new Vault(root).root)?.ready).toBe(false);
  });

  test("a question held by a failed PDF asks for an update once the store has moved", async () => {
    const hash = await locked();
    const f = await fingerprints();
    let asked = 0;
    f.onStale = () => {
      asked++;
    };
    // Held, and nothing has moved: no update is asked for, so a question cannot start a loop.
    expect(f.check("hello")).toBe("unavailable");
    expect(asked).toBe(0);
    const store = PdfStore.open(cache);
    store.leaveOut(hash, "Private/Board.pdf", 1_000);
    store.close();
    expect(f.check("hello")).toBe("unavailable");
    expect(asked).toBe(1);
    // An update on its way is not asked for again: the check cannot queue a second pass.
    const running = f.update({ vault: new Vault(root), index });
    expect(f.check("hello")).toBe("unavailable");
    expect(asked).toBe(1);
    await running;
    expect(f.ready).toBe(true);
    expect(f.check("hello")).toBe("ok");
  });

  test("left out, the check is ready and its words read are still refused; new bytes hold it again", async () => {
    const hash = await locked();
    const f = await fingerprints();
    const store = PdfStore.open(cache);
    store.leaveOut(hash, "Private/Board.pdf", 1_000);
    expect(store.leftOut()).toEqual([{ hash, path: "Private/Board.pdf", at: 1_000 }]);
    store.close();
    // The store written since the update: held until an update reads the leave-out.
    expect(f.check("hello")).toBe("unavailable");
    await f.update({ vault: new Vault(root), index });
    expect(f.notReadyBecause).toEqual([]);
    expect(f.pdfsHeld()).toEqual([]);
    expect(f.check(`Did you know ${SECRET}?`)).toBe("quotes");
    // The PDF changes: its new bytes are not left out.
    put("Private/Board.pdf", pdfOf(["Cover page.", "A new page."]));
    await readPdfs();
    const again = PdfStore.open(cache);
    const now = hashOf("Private/Board.pdf");
    expect(now).not.toBe(hash);
    again.put(now, PDF_READER_VERSION, {
      pages: 2,
      text: [],
      check: "",
      notRead: [{ why: "locked" }],
    });
    again.close();
    await f.update({ vault: new Vault(root), index });
    expect(f.notReadyBecause).toContain(PDF_NOT_READ);
  });

  test("put back, it holds again; deleting the cache's store brings the hold back", async () => {
    const hash = await locked();
    const f = await fingerprints();
    const store = PdfStore.open(cache);
    store.leaveOut(hash, "Private/Board.pdf");
    await f.update({ vault: new Vault(root), index });
    expect(f.ready).toBe(true);
    expect(store.putBack(hash)).toBe(true);
    expect(store.putBack(hash)).toBe(false);
    await f.update({ vault: new Vault(root), index });
    expect(f.notReadyBecause).toContain(PDF_NOT_READ);
    store.leaveOut(hash, "Private/Board.pdf");
    store.close();
    await f.update({ vault: new Vault(root), index });
    expect(f.ready).toBe(true);
    // The writer above is closed; release the index's reader too before removing its files.
    index.pdfText()?.close();
    for (const x of ["", "-wal", "-shm"]) rmSync(join(cache, `pdf-text.db${x}`), { force: true });
    await f.update({ vault: new Vault(root), index });
    expect(f.ready).toBe(false);
    await locked();
    await f.update({ vault: new Vault(root), index });
    expect(f.notReadyBecause).toContain(PDF_NOT_READ);
  });

  test("a private PDF too large to read is named in what holds, with the hash the index has", async () => {
    put("Private/Huge.pdf", "%PDF-1.7\n");
    truncateSync(join(root, "Private/Huge.pdf"), 201 * 1024 * 1024);
    await readPdfs();
    const f = await fingerprints();
    const huge = f.pdfsHeld().find((h) => h.path === "Private/Huge.pdf");
    expect(huge?.where).toBe("vault");
    // With a hash it can be left out, as any other; with none it holds until it changes or goes.
    if (huge?.hash) {
      const store = PdfStore.open(cache);
      store.leaveOut(huge.hash, huge.path);
      store.close();
      await f.update({ vault: new Vault(root), index });
      expect(f.pdfsHeld().map((h) => h.path)).not.toContain("Private/Huge.pdf");
    }
  });
});

describe("A cloud question held on private PDFs hurries the job", () => {
  test("a check held while a private PDF is read asks to hurry; held for another reason, or ready, it does not", async () => {
    index.sync();
    const f = await fingerprints();
    let asked = 0;
    f.onPdfWait = () => asked++;
    expect(f.notReadyBecause).toContain(PDF_STILL_READING);
    expect(f.check("anything at all")).toBe("unavailable");
    expect(asked).toBe(1);
    await readPdfs();
    await f.update({ vault: new Vault(root), index });
    expect(f.ready).toBe(true);
    f.check("anything at all");
    // Held, but not on PDFs: nothing to hurry.
    f.invalidate();
    expect(f.check("anything at all")).toBe("unavailable");
    expect(asked).toBe(1);
  });
});
