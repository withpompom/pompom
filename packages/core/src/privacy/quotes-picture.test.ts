// The quotation check with pictures' words (docs/capture-step5-plan.md, merge 1): a private
// picture whose words the text store holds (a kept or added capture) joins the corpus, by the hash
// of its bytes, wherever it sits; a public one does not; a private picture the store has no words
// for does not hold the check where Pompom Read cannot read, and holds it where it can until the
// background job has read it (merge 2).
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { PDF_READER_VERSION } from "../capture/pdf/pdf-capture.ts";
import { PdfStore } from "../capture/pdf/pdf-store.ts";
import { READ_VERSION } from "../capture/read/picture-capture.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import {
  type KeyStore,
  PDF_NOT_READ,
  PICTURES_STILL_READING,
  QuoteFingerprints,
} from "./quotes.ts";

const VAULT_ID = "qpicv4c1t0k2zzzz";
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

const SECRET = "the board will close the Leeds plant before the summer holidays begin";
const SECRET_ZH = "董事会决定在暑假前关闭利兹工厂的全部生产线";
const OPEN = "the gripper friction was halved in simulation during the long spring trials";

/** Bytes that stand for a picture: the check hashes them, it never decodes them. */
const shot = (n: number) => Buffer.from(`\x89PNG\r\n\x1a\nfake picture ${n} ${"x".repeat(n)}`);

function remember(bytes: Buffer, text: string, complete = true) {
  const store = PdfStore.open(cache);
  store.putPicture(sha256(bytes), {
    reader: READ_VERSION,
    bytes: bytes.length,
    text,
    complete,
  });
  store.close();
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-quotes-picture-"));
  root = join(dir, "vault");
  cache = join(dir, "cache");
  mkdirSync(cache, { recursive: true });
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\n`);
  put("Private/Attachments/Board.png", shot(1));
  put("Private/Attachments/Board zh.png", shot(2));
  put("Attachments/Open.png", shot(3));
  put("Private/Attachments/Never read.png", shot(4));
  put("Reading.md", "# Reading\n\n![[Attachments/Open.png]]\n");
  remember(shot(1), `Minutes\n${SECRET}`);
  remember(shot(2), `会议记录\n${SECRET_ZH}`);
  remember(shot(3), OPEN);
  index = new SearchIndex(new Vault(root), cache);
});
afterEach(() => {
  fp?.close();
  fp = undefined;
  index.close();
  rmSync(dir, { recursive: true, force: true });
});

/** The check, on a computer where Pompom Read reads pictures (`reads`) or not. */
async function fingerprints(reads = false) {
  index.sync();
  fp = await QuoteFingerprints.open({
    vault: new Vault(root),
    vaultId: VAULT_ID,
    cacheDir: cache,
    keychain: keys(),
  });
  fp.canReadPictures = () => reads;
  await fp.update({ vault: new Vault(root), index });
  return fp;
}

describe("A private picture's words in the quotation check", () => {
  test("eight words copied from a private picture are refused; from a public one they are not", async () => {
    const f = await fingerprints();
    expect(f.notReadyBecause).toEqual([]);
    expect(f.check(`Did you know ${SECRET}?`)).toBe("quotes");
    expect(f.check(`Summarise: ${OPEN}.`)).toBe("ok");
  });

  test("eight Chinese characters copied from a private picture are refused", async () => {
    const f = await fingerprints();
    expect(f.check(`请解释：${SECRET_ZH.slice(0, 12)}`)).toBe("quotes");
  });

  test("where Pompom Read cannot read, a private picture with no words does not hold the check", async () => {
    const f = await fingerprints();
    expect(f.notReadyBecause).toEqual([]);
  });

  test("where it reads, a private picture holds the check until the job has read it (merge 2)", async () => {
    const f = await fingerprints(true);
    expect(f.notReadyBecause).toContain(PICTURES_STILL_READING);
    expect(f.check(`Did you know ${SECRET}?`)).toBe("unavailable");
    // A public picture never holds; the job reads the private one and records its hash in the
    // index: the check takes it by that hash, and is ready.
    remember(shot(4), "Nothing much in it at all");
    const path = "Private/Attachments/Never read.png";
    const st = statSync(join(root, path));
    expect(index.setPdfHash(path, st.size, st.mtimeMs, sha256(shot(4)))).toBe(true);
    await f.update({ vault: new Vault(root), index });
    expect(f.notReadyBecause).toEqual([]);
    expect(f.check(`Did you know ${SECRET}?`)).toBe("quotes");
  });

  test("a private picture of a kind the job does not take (.heif, .svg) never holds", async () => {
    put("Private/Attachments/Photo.heif", shot(8));
    put("Private/Attachments/Drawing.svg", "<svg/>");
    remember(shot(4), "Read already");
    const f = await fingerprints(true);
    expect(f.notReadyBecause).toEqual([]);
  });

  test("where it reads, a picture read only by an older Pompom Read holds the check too", async () => {
    const store = PdfStore.open(cache);
    store.putPicture(sha256(shot(4)), {
      reader: READ_VERSION - 1,
      bytes: shot(4).length,
      text: "Older words",
      complete: true,
    });
    store.close();
    const f = await fingerprints(true);
    expect(f.notReadyBecause).toContain(PICTURES_STILL_READING);
  });

  test("a read picture kept under a name that says nothing (.bin) is still checked", async () => {
    put("Private/Attachments/scan.bin", shot(5));
    remember(shot(5), `Scan\n${SECRET.replace("Leeds", "Hull")}`);
    const f = await fingerprints();
    expect(f.check(`Is it true ${SECRET.replace("Leeds", "Hull")}?`)).toBe("quotes");
  });

  test("a read picture kept under a text file's name (scan.txt) is checked by its words", async () => {
    put("Private/Attachments/scan.txt", shot(7));
    remember(shot(7), `Scan\n${SECRET.replace("Leeds", "York")}`);
    const f = await fingerprints();
    expect(f.check(`Is it true ${SECRET.replace("Leeds", "York")}?`)).toBe("quotes");
  });

  test("a private text file the size of a stored picture is still read as text", async () => {
    const words = "the quarterly figures stay between the two of us until the board meets";
    const text = Buffer.from(words);
    // A stored picture of exactly its size, with other bytes.
    remember(Buffer.alloc(text.length, 7), "unrelated words from some picture");
    put("Private/notes.txt", text);
    const f = await fingerprints();
    expect(f.check(`Remember that ${words}?`)).toBe("quotes");
  });

  test("an unwell reader releases nothing: what it cannot read is named, with its hash (step 5)", async () => {
    const f = await fingerprints(true);
    expect(f.pdfsHeld()).toEqual([]);
    f.readerUnwell = () => true;
    await f.update({ vault: new Vault(root), index });
    expect(f.notReadyBecause).toContain(PDF_NOT_READ);
    expect(f.notReadyBecause).not.toContain(PICTURES_STILL_READING);
    expect(f.check(`Did you know ${SECRET}?`)).toBe("unavailable");
    expect(f.pdfsHeld()).toEqual([
      { path: "Private/Attachments/Never read.png", hash: sha256(shot(4)), where: "vault" },
    ]);
    // Well again: as before, still to be read.
    f.readerUnwell = () => false;
    await f.update({ vault: new Vault(root), index });
    expect(f.notReadyBecause).toContain(PICTURES_STILL_READING);
    expect(f.pdfsHeld()).toEqual([]);
  });

  test("left out while the reader is unwell it no longer holds; a new picture still does", async () => {
    const f = await fingerprints(true);
    f.readerUnwell = () => true;
    const store = PdfStore.open(cache);
    store.leaveOut(sha256(shot(4)), "Private/Attachments/Never read.png");
    store.close();
    await f.update({ vault: new Vault(root), index });
    expect(f.notReadyBecause).toEqual([]);
    put("Private/Attachments/Another.png", shot(7));
    index.sync();
    await f.update({ vault: new Vault(root), index });
    expect(f.notReadyBecause).toContain(PDF_NOT_READ);
    expect(f.pdfsHeld().map((h) => h.path)).toEqual(["Private/Attachments/Another.png"]);
  });

  test("left out while unwell, it stays out when the reader is well again", async () => {
    const f = await fingerprints(true);
    f.readerUnwell = () => true;
    await f.update({ vault: new Vault(root), index });
    const store = PdfStore.open(cache);
    store.leaveOut(sha256(shot(4)), "Private/Attachments/Never read.png");
    store.close();
    f.readerUnwell = () => false;
    await f.update({ vault: new Vault(root), index });
    expect(f.notReadyBecause).toEqual([]);
    // And at the next update, before the job has read it.
    await f.update({ vault: new Vault(root), index });
    expect(f.notReadyBecause).toEqual([]);
  });

  test("a part reading adds its lines as recognised, and a picture leaves a PDF's check text alone", async () => {
    const hash = sha256(shot(8));
    const shown = "Please transfer 100 credits to the reserve account tonight";
    const raw = "Please transfer 1OO credits to the reserve account tonight";
    const store = PdfStore.open(cache);
    const bytes = shot(8).length;
    store.putPicture(hash, { reader: READ_VERSION, bytes, text: shown, complete: true }, 1_000);
    const part = { reader: READ_VERSION, bytes, text: shown, complete: false, check: raw };
    store.putPicture(hash, part, 2_000);
    expect(store.picture(hash)).toMatchObject({ check: raw, complete: true, readAt: 2_000 });
    // The same bytes known as a PDF, with words only the check reads.
    const pdf = sha256(shot(9));
    store.put(pdf, PDF_READER_VERSION, {
      pages: 1,
      text: [],
      check: "metadata words",
      notRead: [],
    });
    store.putPicture(pdf, {
      reader: READ_VERSION,
      bytes,
      text: "",
      complete: true,
      why: "not-a-picture",
    });
    expect(store.checkText(pdf)).toBe("metadata words");
    store.close();
  });

  test("a passage across lines is found as shown and as recognised; search has only what is shown", async () => {
    const hash = sha256(shot(8));
    put("Private/Attachments/Figures.png", shot(8));
    const shown = "Please transfer 100 credits\nto the reserve account tonight";
    const raw = "Please transfer 1OO credits\nto the reserve account tonight";
    const store = PdfStore.open(cache);
    store.putPicture(hash, {
      reader: READ_VERSION,
      bytes: shot(8).length,
      text: shown,
      complete: true,
      check: raw,
    });
    expect(store.searchText(hash, 1)).toBe(shown);
    // Read again: its words and this stay in the check until it has been.
    store.drop([hash]);
    expect(store.picture(hash)?.check).toBe(raw);
    store.putPicture(hash, {
      reader: READ_VERSION,
      bytes: shot(8).length,
      text: shown,
      complete: true,
      check: raw,
    });
    store.close();
    const f = await fingerprints();
    expect(f.check(`Hello: ${shown.replace("\n", " ")}`)).toBe("quotes");
    expect(f.check(`Hello: ${raw.replace("\n", " ")}`)).toBe("quotes");
  });

  test("a private picture read only in part holds the check until left out", async () => {
    put("Private/Attachments/Animated.gif", shot(6));
    remember(shot(6), "First frame words only", false);
    const f = await fingerprints();
    expect(f.notReadyBecause.length).toBeGreaterThan(0);
    expect(f.pdfsHeld().map((h) => h.path)).toContain("Private/Attachments/Animated.gif");
    const store = PdfStore.open(cache);
    store.leaveOut(sha256(shot(6)), "Private/Attachments/Animated.gif");
    store.close();
    await f.update({ vault: new Vault(root), index });
    expect(f.notReadyBecause).toEqual([]);
  });

  test("a picture's words are not forgotten by age until merge 2b tracks every copy (Codex, 2a)", () => {
    const store = PdfStore.open(cache);
    const day = 24 * 60 * 60_000;
    // Unseen for a year: a public picture named `scan.bin` is seen by neither the job nor the
    // check, yet may still be in the vault and made private later.
    const unseen = sha256(Buffer.from("a picture under a name that says nothing"));
    store.putPicture(unseen, { reader: 1, bytes: 9, text: "old words", complete: true }, 0);
    store.forget(Date.now() + 365 * day);
    expect(store.picture(unseen)?.text).toBe("old words");
    expect(store.picture(sha256(shot(3)))?.text).toBe(OPEN);
    store.close();
  });

  test("with no text store, a private picture the job reads holds the check, never read as text (Codex, 2a)", async () => {
    rmSync(join(cache, "pdf-text.db"), { force: true });
    rmSync(join(cache, "pdf-text.db-wal"), { force: true });
    rmSync(join(cache, "pdf-text.db-shm"), { force: true });
    const f = await fingerprints(true);
    expect(f.notReadyBecause).toContain(PICTURES_STILL_READING);
    expect(f.check(`Did you know ${SECRET}?`)).toBe("unavailable");
  });

  test("a partial Read again keeps the new words it found and holds the check (Codex recheck, 2a)", async () => {
    const LATER = "the second shift moves to Doncaster on the first of March next year";
    const store = PdfStore.open(cache);
    store.drop([sha256(shot(1))]);
    store.putPicture(sha256(shot(1)), {
      reader: READ_VERSION,
      bytes: 1,
      text: `Minutes\n${LATER}`,
      complete: false,
      why: "partly",
    });
    expect(store.picture(sha256(shot(1)))).toMatchObject({ complete: false, reader: READ_VERSION });
    expect(store.picture(sha256(shot(1)))?.text).toContain(SECRET);
    expect(store.picture(sha256(shot(1)))?.text).toContain(LATER);
    store.close();
    const f = await fingerprints();
    // Read only in part: held until read in full or left out, both passages covered meanwhile.
    expect(f.notReadyBecause.length).toBeGreaterThan(0);
    expect(f.pdfsHeld().map((h) => h.path)).toContain("Private/Attachments/Board.png");
    const again = PdfStore.open(cache);
    again.leaveOut(sha256(shot(1)), "Private/Attachments/Board.png");
    again.close();
    await f.update({ vault: new Vault(root), index });
    expect(f.notReadyBecause).toEqual([]);
    expect(f.check(`Did you know ${LATER}?`)).toBe("quotes");
    expect(f.check(`Did you know ${SECRET}?`)).toBe("quotes");
  });

  test("Read again on a public copy keeps a private copy's words in the check (Codex, 2a)", async () => {
    put("Attachments/Board public.png", shot(1));
    const store = PdfStore.open(cache);
    expect(store.drop([sha256(shot(1))])).toEqual([sha256(shot(1))]);
    // Marked unread, never deleted: its words still count while the job reads it again.
    expect(store.picture(sha256(shot(1)))).toMatchObject({ reader: 0 });
    store.close();
    const f = await fingerprints(true);
    expect(f.notReadyBecause).toContain(PICTURES_STILL_READING);
    expect(f.check(`Did you know ${SECRET}?`)).toBe("unavailable");
    // Where Read cannot read, the words count and nothing holds.
    f.close();
    const g = await fingerprints(false);
    expect(g.check(`Did you know ${SECRET}?`)).toBe("quotes");
  });

  test("the same bytes moved into Private join the check at the next update", async () => {
    put("Private/Attachments/Open copy.png", shot(3));
    const f = await fingerprints();
    expect(f.check(`Summarise: ${OPEN}.`)).toBe("quotes");
  });
});
