// A text store holds one reader's readings (docs/picture-reader-plan.md, item 5; 8 November
// 2026): opened under another reader it is emptied and made again, as a fresh cache is, so a version
// is only ever compared with the same reader's. A store with no reader recorded is Vision's if it
// holds anything read from a picture, and this machine's if not.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, describe, expect, test } from "vitest";
import { PDF_STORE_FILE, PdfStore } from "../pdf/pdf-store.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-one-reader-store-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
let n = 0;
const H = "c".repeat(64);
const reading = { reader: 1, bytes: 10, text: "Words", complete: true };

function opened(readerName: "vision" | "paddle") {
  const dir = join(work, String(n++));
  const store = PdfStore.open(dir, { readerName });
  store.putPicture(H, reading);
  store.put(H, 1, {
    pages: 1,
    text: [{ n: 1, text: "Scanned", picture: true }],
    check: "Scanned",
    notRead: [],
    readVersion: 1,
  });
  const epoch = store.epoch;
  store.close();
  return { dir, epoch };
}

describe("A text store and its reader", () => {
  test("opened again under the same reader, it keeps its readings and epoch", () => {
    const { dir, epoch } = opened("paddle");
    const store = PdfStore.open(dir, { readerName: "paddle" });
    expect(store.epoch).toBe(epoch);
    expect(store.picture(H)?.text).toBe("Words");
    store.close();
  });

  test.each([
    ["vision", "paddle"],
    ["paddle", "vision"],
  ] as const)("made by %s and opened under %s, it is emptied, with a new epoch, once", (a, b) => {
    const { dir, epoch } = opened(a);
    const store = PdfStore.open(dir, { readerName: b });
    expect(store.epoch).not.toBe(epoch);
    expect(store.picture(H)).toBeUndefined();
    expect(store.get(H)).toBeUndefined();
    store.putPicture(H, reading);
    const next = store.epoch;
    store.close();
    const again = PdfStore.open(dir, { readerName: b });
    expect(again.epoch).toBe(next);
    expect(again.picture(H)?.text).toBe("Words");
    again.close();
  });

  /** A store as the last release left it on a Mac: no reader recorded, words from pictures. */
  function older() {
    const { dir, epoch } = opened("vision");
    const db = new Database(join(dir, PDF_STORE_FILE));
    db.exec("delete from meta where key = 'reader'");
    db.close();
    return { dir, epoch };
  }

  test("a store with no reader recorded and nothing read from a picture stays, under any reader, and is then that reader's", () => {
    const dir = join(work, String(n++));
    const first = PdfStore.open(dir, { readerName: "vision" });
    first.put(H, 1, { pages: 1, text: [{ n: 1, text: "Own words" }], check: "", notRead: [] });
    const epoch = first.epoch;
    first.close();
    const db = new Database(join(dir, PDF_STORE_FILE));
    db.exec("delete from meta where key = 'reader'");
    db.close();
    const store = PdfStore.open(dir, { readerName: "paddle" });
    expect(store.epoch).toBe(epoch);
    expect(store.get(H)).toBeDefined();
    // Recorded now: its own later pictures do not make it look like Vision's.
    store.putPicture(H, reading);
    store.close();
    const again = PdfStore.open(dir, { readerName: "paddle" });
    expect(again.epoch).toBe(epoch);
    expect(again.picture(H)?.text).toBe("Words");
    again.close();
  });

  test("a store with no reader recorded is Vision's: kept on a Mac", () => {
    const { dir, epoch } = older();
    const store = PdfStore.open(dir, { readerName: "vision" });
    expect(store.epoch).toBe(epoch);
    expect(store.picture(H)?.text).toBe("Words");
    store.close();
  });

  test("a store with no reader recorded, holding words from pictures, is emptied under Paddle", () => {
    const { dir, epoch } = older();
    const store = PdfStore.open(dir, { readerName: "paddle" });
    expect(store.epoch).not.toBe(epoch);
    expect(store.picture(H)).toBeUndefined();
    store.close();
  });

  test("a handle knows when another opener has made the store again", () => {
    const { dir } = opened("vision");
    const held = PdfStore.open(dir, { readerName: "vision" });
    expect(held.epochHolds()).toBe(true);
    PdfStore.open(dir, { readerName: "paddle" }).close();
    expect(held.epochHolds()).toBe(false);
    held.close();
  });

  test("a reading in part over a reading in part keeps the words held and adds the new", () => {
    const dir = join(work, String(n++));
    const store = PdfStore.open(dir, { readerName: "vision" });
    const part = { reader: 1, bytes: 10, complete: false, why: "partly" as const };
    store.putPicture(H, { ...part, text: "Line one" });
    store.putPicture(H, { ...part, text: "Line two" });
    expect(store.picture(H)).toMatchObject({
      text: "Line one\nLine two",
      complete: false,
      why: "partly",
    });
    store.close();
  });
});
