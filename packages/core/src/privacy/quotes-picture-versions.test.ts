// Private pictures' versions in the quotation check (docs/capture-step5-plan.md, part B item 4;
// merge 2b): a private picture in the trash, in recent undo or in history keeps its words in the
// check, by the hash of its bytes, as a PDF's version does; where Pompom Read reads, one never
// read holds the check until the job reads it from its own bytes; where it cannot, nothing holds;
// a public picture's version never joins the check or holds it.
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PdfStore } from "../capture/pdf/pdf-store.ts";
import { type PictureReading, READ_VERSION } from "../capture/read/picture-capture.ts";
import { readPictureVersionIntoStore } from "../capture/read/picture-job.ts";
import { trashOps } from "../files/trash.ts";
import { Git } from "../history/git.ts";
import { VaultHistory } from "../history/history.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import { TRASH, VaultWriter } from "../write/writer.ts";
import { type KeyStore, PICTURES_HISTORY_READING, QuoteFingerprints } from "./quotes.ts";

const VAULT_ID = "qpicvers1t0kzzzz";
const SECRET = "the board will close the Leeds plant before the summer holidays begin";
const OPEN = "the gripper friction was halved in simulation during the long spring trials";

let dir: string;
let root: string;
let cache: string;
let index: SearchIndex;
let fp: QuoteFingerprints | undefined;
let writer: VaultWriter;
let history: VaultHistory;
let clock: number;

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

/** A PNG's signature and header (400 x 300), then the words the stub reader "reads" in it. */
function png(words: string): Buffer {
  const head = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
  head.writeUInt32BE(13, 8);
  head.write("IHDR", 12, "latin1");
  head.writeUInt32BE(400, 16);
  head.writeUInt32BE(300, 20);
  return Buffer.concat([head, Buffer.from(`WORDS:${words}`)]);
}

/** Pompom Read stubbed: a staged picture's words are the text after its header. */
function stubReading(): PictureReading {
  const staged = new Map<string, Buffer>();
  let n = 0;
  return {
    stage: (path) => {
      const name = `job-${n++}`;
      staged.set(name, readFileSync(path));
      return name;
    },
    stageBytes: () => "unused",
    drop: (name) => {
      staged.delete(name);
    },
    read: async (name) => {
      const b = staged.get(name) ?? Buffer.alloc(0);
      const words = b.subarray(b.indexOf("WORDS:") + 6).toString("utf8");
      return {
        ok: true,
        lines: [{ text: words, box: [0.1, 0.1, 0.5, 0.05], confidence: 1 }],
        codes: [],
        width: 400,
        height: 300,
        frames: 1,
        complete: true,
      };
    },
  };
}

const BOARD = png(SECRET);
const OPEN_SHOT = png(OPEN);

function remember(bytes: Buffer, text: string) {
  const store = PdfStore.open(cache);
  store.putPicture(sha256(bytes), {
    reader: READ_VERSION,
    bytes: bytes.length,
    text,
    complete: true,
  });
  store.close();
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-quotes-picture-versions-"));
  root = join(dir, "vault");
  cache = join(dir, "cache");
  mkdirSync(cache, { recursive: true });
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\n`);
  put("Private/Attachments/Board.png", BOARD);
  put("Attachments/Open.png", OPEN_SHOT);
  put("Reading.md", "# Reading\n\n![[Attachments/Open.png]]\n");
  index = new SearchIndex(new Vault(root), cache);
  index.sync();
  clock = Date.UTC(2026, 10, 7, 9);
  writer = new VaultWriter(new Vault(root), cache, { now: () => clock });
  history = new VaultHistory(root, cache, writer.records, { now: () => clock });
  expect((await history.open()).state).toBe("ready");
  await history.catchUp();
});
afterEach(() => {
  fp?.close();
  fp = undefined;
  writer.close();
  index.close();
  rmSync(dir, { recursive: true, force: true });
});

async function opened(reads: boolean) {
  fp?.close();
  fp = await QuoteFingerprints.open({
    vault: new Vault(root),
    vaultId: VAULT_ID,
    cacheDir: cache,
    keychain: keys(),
  });
  fp.canReadPictures = () => reads;
  return fp;
}

const update = async (f: QuoteFingerprints, o: { history?: boolean; records?: boolean } = {}) => {
  index.sync();
  await f.update({
    vault: new Vault(root),
    index,
    ...(o.records === false ? {} : { records: writer.records }),
    ...(o.history === false ? {} : { history }),
  });
};

/** Read every version the check waits on, as the server's job does after the vault's own. */
async function readVersions(f: QuoteFingerprints) {
  const store = PdfStore.open(cache);
  for (const v of f.pdfVersionsWanted()) {
    expect(v.picture).toBeDefined();
    await readPictureVersionIntoStore(store, v, {
      tmp: join(dir, "tmp"),
      reading: stubReading(),
    });
  }
  store.close();
}

function trash(path: string, isPrivate = true) {
  const { ops } = trashOps(writer, path, { now: clock, author: "you", private: isPrivate });
  writer.change({ kind: "trash", author: "you", reason: "Moved to the trash", ops });
}

describe("A private picture's versions in the quotation check (merge 2b)", () => {
  test("a private picture in the trash, read before it went, is still in the check", async () => {
    remember(BOARD, SECRET);
    const f = await opened(true);
    await update(f);
    expect(f.check(`Did you know ${SECRET}?`)).toBe("quotes");
    trash("Private/Attachments/Board.png");
    await update(f);
    expect(f.notReadyBecause).toEqual([]);
    expect(f.check(`Did you know ${SECRET}?`)).toBe("quotes");
  });

  test("kept by recent undo alone (the trash emptied), its words still count", async () => {
    remember(BOARD, SECRET);
    trash("Private/Attachments/Board.png");
    rmSync(join(root, TRASH), { recursive: true, force: true });
    const f = await opened(false);
    await update(f, { history: false });
    expect(f.check(`Did you know ${SECRET}?`)).toBe("quotes");
  });

  test("never read: where Read reads it holds the check until the job reads it from its bytes", async () => {
    trash("Private/Attachments/Board.png");
    const f = await opened(true);
    await update(f);
    expect(f.notReadyBecause).toContain(PICTURES_HISTORY_READING);
    // Left out, it stays out when a reader is well again, and is read all the same.
    const out = PdfStore.open(cache);
    out.leaveOut(sha256(BOARD), "Private/Attachments/Board.png");
    await update(f);
    expect(f.notReadyBecause).not.toContain(PICTURES_HISTORY_READING);
    expect(f.pdfVersionsWanted()).toHaveLength(1);
    out.putBack(sha256(BOARD));
    out.close();
    await update(f);
    expect(f.notReadyBecause).toContain(PICTURES_HISTORY_READING);
    // A question waiting on it hurries the job through the user's writing (Codex review of 2b).
    let hurried = 0;
    f.onPdfWait = () => hurried++;
    expect(f.check(`Did you know ${SECRET}?`)).toBe("unavailable");
    expect(hurried).toBe(1);
    expect(f.pdfVersionsWanted()).toHaveLength(1);
    await readVersions(f);
    await update(f);
    expect(f.pdfVersionsWanted()).toEqual([]);
    expect(f.notReadyBecause).toEqual([]);
    expect(f.check(`Did you know ${SECRET}?`)).toBe("quotes");
  });

  test("never read, where Read cannot read: nothing holds", async () => {
    trash("Private/Attachments/Board.png");
    const f = await opened(false);
    await update(f);
    expect(f.notReadyBecause).toEqual([]);
    expect(f.pdfVersionsWanted()).toEqual([]);
  });

  test("a private picture's past version in history is read from its bytes and held until read", async () => {
    // History has the first Board.png; the vault now has another picture there.
    put("Private/Attachments/Board.png", png("other words entirely in the newer picture"));
    clock += 3600_000;
    await history.catchUp();
    remember(
      readFileSync(join(root, "Private/Attachments/Board.png")),
      "other words entirely in the newer picture",
    );
    const f = await opened(true);
    await update(f);
    expect(f.notReadyBecause).toContain(PICTURES_HISTORY_READING);
    await readVersions(f);
    await update(f);
    expect(f.notReadyBecause).toEqual([]);
    expect(f.check(`Did you know ${SECRET}?`)).toBe("quotes");
  });

  test("a past version read after its update ends opens no batch reader it leaves running", async () => {
    // As for a PDF's (quotes-pdf.test.ts): a reader opened by the job after the update's own had
    // closed was never closed, and on Windows kept the vault's folder.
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
      put("Private/Attachments/Board.png", png("other words entirely in the newer picture"));
      clock += 3600_000;
      await history.catchUp();
      remember(
        readFileSync(join(root, "Private/Attachments/Board.png")),
        "other words entirely in the newer picture",
      );
      const f = await opened(true);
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

  test("a public picture's versions never join the check nor hold it", async () => {
    put("Attachments/Open.png", png("a later public picture"));
    clock += 3600_000;
    await history.catchUp();
    // Its earlier version is judged by the picture its moves led to, public now. (A public picture
    // deleted is judged as unknown and joins the check, as a deleted PDF's versions do.)
    const f = await opened(true);
    remember(BOARD, SECRET);
    await update(f);
    expect(f.notReadyBecause).not.toContain(PICTURES_HISTORY_READING);
    expect(f.check(`Summarise: ${OPEN}.`)).toBe("ok");
  });

  test("a trash record from before attachments were judged never lets a private picture off (Codex, 2b)", async () => {
    // Outside Private, private because only a private note shows it.
    const scan = png("the auditors found the second ledger in the basement archive room");
    put("Attachments/Scan.png", scan);
    put("Private/Audit.md", "# Audit\n\n![[Attachments/Scan.png]]\n");
    remember(scan, "the auditors found the second ledger in the basement archive room");
    index.sync();
    trash("Attachments/Scan.png", false);
    // An older record: judged by folder alone, it says public.
    for (const id of readdirSync(join(root, TRASH))) {
      const m = join(root, TRASH, id, "manifest.yaml");
      writeFileSync(m, readFileSync(m, "utf8").replace(/^attachments: judged\n/m, ""));
    }
    const f = await opened(false);
    await update(f, { records: false, history: false });
    expect(f.check("Did you know the auditors found the second ledger in the basement?")).toBe(
      "quotes",
    );
  });

  test("a public picture just pasted, kept by undo, holds nothing before the job hashes it (Claude review, 2b)", async () => {
    const pasted = png("slides from the public robotics meetup on soft grippers and sensors");
    put("Reading.md", "# Reading\n\n![[Attachments/Open.png]]\n![[Attachments/Pasted.png]]\n");
    writer.change({
      kind: "paste",
      author: "you",
      reason: "Pasted a picture",
      ops: [{ op: "create", path: "Attachments/Pasted.png", content: pasted }],
    });
    remember(BOARD, SECRET);
    const f = await opened(true);
    await update(f, { history: false });
    expect(f.notReadyBecause).not.toContain(PICTURES_HISTORY_READING);
    expect(f.pdfVersionsWanted()).toEqual([]);
  });

  describe("a past version read only in part", () => {
    const FIRST = "the first frame says the board will meet on the second Tuesday of March";
    const OLD = png("old animated cover");
    const NOW = png("the cover now");
    const COVER = "Attachments/Cover.gif";

    function storeOld(why: "frames" | "partly" | "failed" | "time" | "too-large", text = FIRST) {
      const store = PdfStore.open(cache);
      store.putPicture(sha256(OLD), {
        reader: READ_VERSION,
        bytes: OLD.length,
        text,
        complete: false,
        why,
      });
      store.close();
    }

    /** `path` private when first saved, by the private note showing it, then replaced. */
    async function pastVersion(
      path: string,
      why: Parameters<typeof storeOld>[0],
      after: "public" | "still private" = "public",
    ) {
      remember(BOARD, SECRET);
      remember(NOW, "");
      put(path, OLD);
      put("Cover note.md", `# Cover\n\n![[${path}]]\n`);
      put("Private/Shows it.md", `# Shows it\n\n![[${path}]]\n`);
      index.sync();
      clock += 3600_000;
      await history.catchUp();
      put(path, NOW);
      rmSync(join(root, after === "public" ? "Private/Shows it.md" : "Cover note.md"));
      index.sync();
      clock += 3600_000;
      await history.catchUp();
      storeOld(why, why === "frames" || why === "partly" ? FIRST : "");
      const f = await opened(true);
      await update(f);
      return f;
    }
    const held = (f: QuoteFingerprints) => f.pdfsHeld().map((h) => h.path);

    test("only its later frames missing, and not private now: holds nothing, first frame checked", async () => {
      const f = await pastVersion(COVER, "frames");
      expect(held(f)).not.toContain(COVER);
      expect(f.notReadyBecause).toEqual([]);
      expect(f.check(`Did you know ${FIRST}?`)).toBe("quotes");
    });

    test("in the Private folder, it still holds", async () => {
      expect(held(await pastVersion("Private/Cover.gif", "frames"))).toContain("Private/Cover.gif");
    });

    test("shown only by a private note, it still holds", async () => {
      expect(held(await pastVersion(COVER, "frames", "still private"))).toContain(COVER);
    });

    for (const why of ["partly", "failed", "time", "too-large"] as const)
      test(`a reading that ended '${why}' still holds`, async () => {
        expect(held(await pastVersion(COVER, why))).toContain(COVER);
      });

    test("in the trash, its path gone, it is a past version: holds nothing, first frame checked", async () => {
      remember(BOARD, SECRET);
      storeOld("frames");
      put(COVER, OLD);
      put("Private/Shows it.md", `# Shows it\n\n![[${COVER}]]\n`);
      index.sync();
      trash(COVER);
      const f = await opened(true);
      await update(f);
      expect(held(f)).not.toContain(COVER);
      expect(f.check(`Did you know ${FIRST}?`)).toBe("quotes");
    });

    test("deleted from the Private folder, its path gone, it holds nothing", async () => {
      remember(BOARD, SECRET);
      storeOld("frames");
      put("Private/Cover.gif", OLD);
      index.sync();
      trash("Private/Cover.gif");
      const f = await opened(true);
      await update(f);
      expect(held(f)).not.toContain("Private/Cover.gif");
    });

    test("its picture moved to the Private folder and another now at its old path, it holds", async () => {
      const step = async () => {
        index.sync();
        clock += 3600_000;
        await history.catchUp();
      };
      remember(BOARD, SECRET);
      remember(NOW, "");
      remember(OPEN_SHOT, OPEN);
      storeOld("frames");
      put(COVER, OLD);
      put("Private/Shows it.md", `# Shows it\n\n![[${COVER}]]\n`);
      await step();
      const f = await opened(true);
      await update(f);
      mkdirSync(join(root, "Private/Moved"), { recursive: true });
      renameSync(join(root, COVER), join(root, "Private/Moved/Cover.gif"));
      await step();
      await update(f);
      put("Private/Moved/Cover.gif", NOW);
      await step();
      await update(f);
      put(COVER, OPEN_SHOT);
      put("Open cover.md", `# Open\n\n![[${COVER}]]\n`);
      await step();
      await update(f);
      // The move saved the same bytes at its new path, a version of its own there, which holds.
      expect(held(f)).toContain("Private/Moved/Cover.gif");
    });

    test("replaced, then moved to the Private folder, with another at its old path, it holds", async () => {
      const f = await pastVersion(COVER, "frames");
      expect(held(f)).not.toContain(COVER);
      // History follows it to the Private folder; a public picture now has its old path.
      put("Private/Moved.gif", NOW);
      index.sync();
      const Database = (await import("better-sqlite3")).default;
      const db = new Database(join(cache, "quotes.db"));
      expect(
        db.prepare("update versions set cur = 'Private/Moved.gif' where path = ?").run(COVER)
          .changes,
      ).toBeGreaterThan(0);
      db.close();
      await update(f);
      expect(held(f)).toContain(COVER);
    });

    test("a part reading over a part reading keeps what only the old one found, and holds", async () => {
      const store = PdfStore.open(cache);
      const h = sha256(OLD);
      const put1 = (text: string, why: "frames" | "partly") =>
        store.putPicture(h, { reader: READ_VERSION, bytes: 1, text, complete: false, why });
      put1("line A\nline B", "partly");
      put1("line A", "frames");
      expect(store.picture(h)).toMatchObject({ why: "partly" });
      expect(store.picture(h)?.text).toContain("line B");
      // A longer word is not the same word: "line B" is not kept by "line Bx".
      put1("line A\nline Bx", "frames");
      expect(store.picture(h)).toMatchObject({ why: "partly" });
      expect(store.picture(h)?.text.split("\n")).toContain("line B");
      store.close();
    });

    test("the same words again leave the new reading's reason standing", () => {
      const store = PdfStore.open(cache);
      const h = sha256(OLD);
      const put1 = (text: string, why: "frames" | "partly") =>
        store.putPicture(h, { reader: READ_VERSION, bytes: 1, text, complete: false, why });
      put1("line A\nline B", "partly");
      put1("line A\nline B", "frames");
      expect(store.picture(h)).toMatchObject({ why: "frames" });
      // Read again takes one too.
      expect(store.drop()).toContain(h);
      store.close();
    });

    test("a saved copy moved into the Private folder is judged at both ends, and holds", async () => {
      remember(BOARD, SECRET);
      storeOld("frames");
      put("Private/Cover.gif", NOW);
      index.sync();
      const f = await opened(true);
      const stored = vi
        .spyOn(writer.records, "storedTexts")
        .mockReturnValue([
          { hash: sha256(OLD), path: COVER, toPath: "Private/Cover.gif" },
        ] as unknown as ReturnType<typeof writer.records.storedTexts>);
      await update(f);
      stored.mockRestore();
      expect(held(f)).toContain(COVER);
    });
  });

  test("Read again takes a picture read only in part (Codex, 2b)", () => {
    const store = PdfStore.open(cache);
    store.putPicture(sha256(BOARD), {
      reader: READ_VERSION,
      bytes: 1,
      text: "part",
      complete: false,
      why: "partly",
    });
    expect(store.drop()).toContain(sha256(BOARD));
    expect(store.picture(sha256(BOARD))).toMatchObject({ reader: 0, text: "part" });
    store.close();
  });

  test("history moving on does not follow unchanged pictures' moves again (Claude review, 2b)", async () => {
    remember(BOARD, SECRET);
    const f = await opened(false);
    await update(f);
    put("Later.md", "# Later\n\nA note written later.\n");
    clock += 3600_000;
    await history.catchUp();
    const spy = vi.spyOn(history.privacy, "versionFacts");
    await update(f);
    const pictures = spy.mock.calls.filter((c) => /\.png$/.test(String(c[0])));
    expect(pictures).toEqual([]);
    spy.mockRestore();
  });

  test("a version is never let off through a link at its old path to the same bytes (Codex recheck, 2b)", async () => {
    // Private by the private note that shows it, trashed unread.
    const scan = png("the auditors found the second ledger in the basement archive room");
    put("Attachments/Scan.png", scan);
    put("Private/Audit.md", "# Audit\n\n![[Attachments/Scan.png]]\n");
    index.sync();
    trash("Attachments/Scan.png");
    // Its path now a link, shown by a public note, to the same bytes kept under another name.
    put("Private/scan.bin", scan);
    symlinkSync(join(root, "Private/scan.bin"), join(root, "Attachments/Scan.png"));
    put("Reading.md", "# Reading\n\n![[Attachments/Open.png]]\n![[Attachments/Scan.png]]\n");
    remember(BOARD, SECRET);
    const f = await opened(true);
    await update(f, { history: false });
    expect(f.notReadyBecause).toContain(PICTURES_HISTORY_READING);
  });

  test("a public picture put where a private one was does not let the old one's history off (Codex recheck, 2b)", async () => {
    const v1 = png("the auditors found the second ledger in the basement archive room");
    const v2 = png("a plain diagram of the office floor plan with no words of note");
    put("Attachments/Scan.png", v1);
    put("Private/Audit.md", "# Audit\n\n![[Attachments/Scan.png]]\n");
    clock += 60_000;
    await history.catchUp();
    put("Attachments/Scan.png", v2);
    clock += 60_000;
    await history.catchUp();
    remember(v1, "the auditors found the second ledger in the basement archive room");
    remember(v2, "a plain diagram of the office floor plan with no words of note");
    remember(BOARD, SECRET);
    const f = await opened(false);
    await update(f);
    const QUOTE = "Did you know the auditors found the second ledger in the basement?";
    expect(f.check(QUOTE)).toBe("quotes");
    // Moved into Private, then an unrelated public picture put at the old path.
    mkdirSync(join(root, "Private/Attachments"), { recursive: true });
    renameSync(join(root, "Attachments/Scan.png"), join(root, "Private/Attachments/Scan.png"));
    put("Private/Audit.md", "# Audit\n\n![[Private/Attachments/Scan.png]]\n");
    clock += 60_000;
    await history.catchUp();
    put("Attachments/Scan.png", OPEN_SHOT);
    put("Reading.md", "# Reading\n\n![[Attachments/Scan.png]]\n");
    clock += 60_000;
    await history.catchUp();
    await update(f);
    expect(f.check(QUOTE)).toBe("quotes");
  });

  test("a version's bytes that are no longer its hash keep nothing under it (Codex recheck, 2b)", async () => {
    const store = PdfStore.open(cache);
    const r = await readPictureVersionIntoStore(
      store,
      { hash: sha256(BOARD), bytes: async () => OPEN_SHOT, picture: { ending: "png" } },
      { tmp: join(dir, "tmp"), reading: stubReading() },
    );
    expect(r.done).toBe("lost");
    expect(store.picture(sha256(BOARD))).toBeUndefined();
    expect(store.picture(sha256(OPEN_SHOT))).toBeUndefined();
    store.close();
  });
});
