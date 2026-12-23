// A picture capture read by Pompom Read (docs/capture-step5-plan.md, part A items 3, 6, 7 and 8),
// with the reader stubbed: Clear, Private or Not fully read from its words; its name; the kept
// note with its folded words and the screenshot mark; Add to today with the picture only and a
// neutral name; and its words in the text store for the quotation check.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { afterAll, describe, expect, test } from "vitest";
import { parseNote } from "../../markdown/parse.ts";
import { screenshotNote } from "../../privacy/classify.ts";
import { dayOn } from "../../tasks/task-writes.ts";
import { dailyPathOf } from "../../tasks/tasks.ts";
import { Vault } from "../../vault/vault.ts";
import { sha256 } from "../../write/records.ts";
import { VaultWriter } from "../../write/writer.ts";
import { checkCapture } from "../check.ts";
import { keepCapture } from "../keep.ts";
import { listCaptures, showCapture } from "../lifecycle.ts";
import { PdfStore } from "../pdf/pdf-store.ts";
import { CaptureQueue } from "../queue.ts";
import { submitCapture } from "../submit.ts";
import {
  type PictureReading,
  pictureCheckWords,
  pictureNotReadWords,
  pictureOutcome,
  pictureRawWords,
  pictureTextFile,
  pictureWords,
  readPictures,
} from "./picture-capture.ts";
import { pictureCallout } from "./picture-note.ts";
import type { PictureRead, ReadLine } from "./reader.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-picture-keep-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** A blank PNG of this size (the reader is stubbed: what it holds does not matter). */
function png(width = 64, height = 48): Buffer {
  return createCanvas(width, height).toBuffer("image/png");
}

const line = (text: string, y = 0.1): ReadLine => ({
  text,
  box: [0.05, y, 0.6, 0.04],
  confidence: 1,
});

/** A reading that answers every picture with `r`, and says what it staged and dropped. */
function stubReading(r: PictureRead) {
  const staged: string[] = [];
  const dropped: string[] = [];
  const reading: PictureReading = {
    read: async () => r,
    stage: (path) => {
      staged.push(path);
      return `job-${staged.length}`;
    },
    drop: (name) => dropped.push(name),
  };
  return { reading, staged, dropped };
}

const read = (
  lines: ReadLine[],
  extra: Partial<Extract<PictureRead, { ok: true }>> = {},
): PictureRead => ({
  ok: true,
  lines,
  codes: [],
  width: 2000,
  height: 1200,
  frames: 1,
  complete: true,
  ...extra,
});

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
  const store = PdfStore.open(join(dir, "store"));
  const captured = async (r: PictureRead, name = "Screenshot.png", bytes = png()) => {
    const { id } = submitCapture(
      q,
      { kind: "file", name, data: bytes.toString("base64") },
      { route: "browser" },
    );
    await checkCapture(q, id, { pictures: stubReading(r).reading });
    return id;
  };
  const row = (id: string) => listCaptures(q).captures.find((c) => c.id === id);
  const text = (path: string) => readFileSync(join(root, path), "utf8");
  const done = () => {
    store.close();
    q.close();
    writer.close();
  };
  return { root, vault, writer, q, store, captured, row, text, done };
}

describe("a picture's words", () => {
  test("an animated picture, or text past 1 MB, is not read in full", () => {
    expect(pictureOutcome(read([line("x")], { frames: 3 }))).toMatchObject({
      full: false,
      why: "partly",
    });
    expect(pictureOutcome(read([line("x")], { complete: false }))).toMatchObject({ full: false });
    expect(pictureOutcome({ ok: false, reason: "failed" })).toEqual({
      full: false,
      why: "failed",
      lines: [],
      codes: [],
    });
  });

  test("the callout writes its words as plain words, folded, and is cut at the note's size", () => {
    const c = pictureCallout(
      "# Not a heading\n[[Not a link]] #nottag\n- [ ] not a task\n1. no list",
    );
    expect(c.split("\n")[0]).toBe("> [!quote]- Text in the picture");
    const parsed = parseNote("n.md", `${c}\n`);
    expect(parsed.links).toEqual([]);
    expect(parsed.tags).toEqual([]);
    expect(parsed.tasks ?? []).toEqual([]);
    const long = Array.from({ length: 4000 }, (_, i) => `line ${i} ${"word ".repeat(5)}`).join(
      "\n",
    );
    const cut = pictureCallout(long);
    expect(Buffer.byteLength(cut)).toBeLessThan(61 * 1024);
    expect(cut.endsWith("> The rest of the text is in the picture.")).toBe(true);
    expect(pictureCallout("   \n  ")).toBe("");
  });

  test("readPictures stages each picture, drops it after, and skips icons and non-pictures", async () => {
    const dir = mkdtempSync(join(work, "parts-"));
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(dir, "a"), png());
    writeFileSync(join(dir, "b"), png(16, 16));
    writeFileSync(join(dir, "c"), "just words");
    const s = stubReading(read([line("Hello")]));
    const out = await readPictures(
      dir,
      [
        { file: "a", as: "file" },
        { file: "b", as: "file" },
        { file: "c", as: "file" },
        { file: "../a", as: "file" },
      ],
      { reading: s.reading, size: (f) => (f.endsWith("b") ? { width: 16, height: 16 } : null) },
    );
    expect(Object.keys(out).sort()).toEqual(["a", "b"]);
    expect(out.a?.lines.map((l) => l.text)).toEqual(["Hello"]);
    expect(out.b).toMatchObject({ full: false, why: "icon", lines: [] });
    expect(s.staged).toEqual([join(dir, "a")]);
    expect(s.dropped).toEqual(["job-1"]);
    expect(await readPictures(dir, [{ file: "a", as: "file" }], { reading: null })).toEqual({});
  });
});

describe("a picture capture, read and checked", () => {
  test("is Clear with its words, named by its file name, its lines beside the result", async () => {
    const s = setup();
    // Never named by the first words read in it (6 December 2026: a screen capture of
    // Settings was titled "Captures").
    const id = await s.captured(
      read([line("Grasp success by chunk length"), line("Chunk 8: 61%", 0.2)]),
    );
    const r = s.row(id);
    expect(r).toMatchObject({ privacy: "clear", title: "Screenshot" });
    expect(r?.words).toBe(true);
    const row = s.q.get(id);
    const result = join(s.q.root, id, row?.result_dir as string);
    const files = readdirSync(result);
    expect(files.some((f) => f.endsWith(".read.json"))).toBe(true);
    expect(readFileSync(join(result, "text.txt"), "utf8")).toContain("Chunk 8: 61%");
    s.done();
  });

  test("is Private when its words hold a card number, with its reason", async () => {
    const s = setup();
    const id = await s.captured(read([line("Card 4111 1111 1111 1111"), line("Exp 12/29", 0.2)]));
    expect(s.row(id)?.privacy).toBe("private");
    expect(s.row(id)?.reasons?.some((x) => !x.startsWith("unread:"))).toBe(true);
    s.done();
  });

  test("is Private for a Chinese ID number", async () => {
    const s = setup();
    const id = await s.captured(read([line("身份证号 11010519491231002X")]));
    expect(s.row(id)?.privacy).toBe("private");
    s.done();
  });

  test("is Not fully read when the reader failed, as before step 5", async () => {
    const s = setup();
    const id = await s.captured({ ok: false, reason: "failed" });
    expect(s.row(id)?.privacy).toBe("unread");
    s.done();
  });

  test("a photo with no words is Clear, with no words to copy", async () => {
    const s = setup();
    const id = await s.captured(read([]));
    expect(s.row(id)?.privacy).toBe("clear");
    expect(s.row(id)?.words).toBe(false);
    s.done();
  });

  test("with no reader (Linux, Windows, no app yet) a picture stays Not fully read", async () => {
    const s = setup();
    const { id } = submitCapture(
      s.q,
      { kind: "file", name: "x.png", data: png().toString("base64") },
      { route: "browser" },
    );
    await checkCapture(s.q, id, { pictures: null });
    expect(s.row(id)?.privacy).toBe("unread");
    s.done();
  });
});

describe("a read picture, shown on its card", () => {
  test("its words are what was read, never the picture's bytes", async () => {
    const s = setup();
    const id = await s.captured(read([line("Grasp success"), line("Chunk 8: 61%", 0.2)]));
    const shown = showCapture(s.q, id);
    expect(shown.text).toBe("Grasp success\nChunk 8: 61%");
    expect(shown.notRead).toBeUndefined();
    s.done();
  });

  test("a photo with nothing to read shows no words and says nothing is missing", async () => {
    const s = setup();
    const id = await s.captured(read([]));
    const shown = showCapture(s.q, id);
    expect(shown.text).toBe("");
    expect(shown.notRead).toBeUndefined();
    s.done();
  });

  test("a picture not read says why in one line", async () => {
    const s = setup();
    const id = await s.captured({ ok: false, reason: "time" });
    const shown = showCapture(s.q, id);
    expect(shown.text).toBe("");
    expect(shown.notRead).toEqual(["Reading the text in the picture took too long"]);
    s.done();
  });

  test("the words for each way a picture goes unread", () => {
    const mac = { platform: "darwin" as const, reader: true };
    const none = { full: false, lines: [], codes: [] };
    expect(pictureNotReadWords({ ...none, full: true }, mac)).toBeNull();
    expect(pictureNotReadWords({ ...none, why: "too-large" }, mac)).toBe(
      "The picture is too large to read",
    );
    expect(pictureNotReadWords({ ...none, why: "partly" }, mac)).toBe(
      "Only part of the text in the picture was read",
    );
    expect(pictureNotReadWords({ ...none, why: "failed" }, mac)).toBe(
      "The text in the picture could not be read",
    );
    expect(pictureNotReadWords(null, { platform: "darwin", reader: false })).toBe(
      "Pompom Read is not set up yet: install Pompom's notifier in Settings, under Notifications",
    );
    expect(pictureNotReadWords(null, mac)).toBe("The text in the picture was not read");
    expect(pictureNotReadWords(null, { platform: "linux", reader: true })).toBe(
      "The text in the picture was not read",
    );
    expect(
      pictureNotReadWords(
        { full: false, why: "not-a-picture", format: "heic", lines: [], codes: [] },
        { platform: "win32", reader: true },
      ),
    ).toBe("Pompom cannot read the words in HEIC pictures here; save it as PNG to have it read");
    expect(
      pictureNotReadWords(
        { full: false, why: "not-a-picture", lines: [], codes: [] },
        { platform: "linux", reader: true },
      ),
    ).toBe("The text in the picture could not be read");
    expect(pictureNotReadWords(null, { platform: "linux", reader: false, why: "no wall" })).toBe(
      "Pompom cannot read the text in pictures on this computer: no wall",
    );
    expect(pictureNotReadWords(null, { platform: "win32", reader: false })).toBe(
      "Pompom does not read the text in pictures on this computer",
    );
  });
});

describe("a read picture, kept", () => {
  test("its note: the picture, its words folded under it, and the screenshot mark", async () => {
    const s = setup();
    const id = await s.captured(
      read([line("Grasp success by chunk length"), line("Chunk 8: 61%", 0.2)]),
    );
    const out = keepCapture(s.q, s.vault, s.writer, id, {
      to: { to: "inbox" },
      author: "you",
      pdfStore: s.store,
    });
    expect(out.path).toBe("Inbox/Screenshot.md");
    const note = s.text(out.path);
    expect(note).toMatch(/\nscreenshot: true\n---\n/);
    expect(note).toContain(
      [
        "# Screenshot",
        "",
        "![[Attachments/Screenshot.png]]",
        "",
        "> [!quote]- Text in the picture",
        "> Grasp success by chunk length",
        // Written as plain words: a % is escaped, so no %% starts a hidden comment.
        "> Chunk 8: 61\\%",
      ].join("\n"),
    );
    expect(screenshotNote(out.path, note)).toBe(true);
    // Its words in the store, by the hash of the bytes kept.
    const kept = readFileSync(join(s.root, "Attachments/Screenshot.png"));
    expect(s.store.picture(sha256(kept))?.text).toBe("Grasp success by chunk length\nChunk 8: 61%");
    s.done();
  });

  test("added to today: the picture only, named neutrally, no mark, its words still stored", async () => {
    const s = setup();
    const id = await s.captured(
      read([line("Secret project Bluebird"), line("ship date", 0.2)]),
      "image.png",
    );
    expect(s.row(id)?.title).toBe("image");
    const out = keepCapture(s.q, s.vault, s.writer, id, {
      to: { to: "today" },
      author: "you",
      pdfStore: s.store,
    });
    expect(out.path).toBe(dailyPathOf(dayOn(Date.now())));
    const note = s.text(out.path);
    expect(note).not.toContain("Bluebird");
    expect(note).not.toContain("screenshot:");
    expect(note).toContain("![[Attachments/image.png]]");
    expect(existsSync(join(s.root, "Attachments/image.png"))).toBe(true);
    const kept = readFileSync(join(s.root, "Attachments/image.png"));
    expect(s.store.picture(sha256(kept))?.text).toContain("Bluebird");
    s.done();
  });

  test("a picture read only in part, with no words yet, is stored so it holds the check", async () => {
    const s = setup();
    const id = await s.captured(read([], { frames: 4 }), "loop.gif");
    const out = keepCapture(s.q, s.vault, s.writer, id, {
      to: { to: "private" },
      author: "you",
      pdfStore: s.store,
    });
    const embed = /!\[\[([^\]]+)\]\]/.exec(s.text(out.path))?.[1] as string;
    const kept = readFileSync(join(s.root, embed));
    expect(s.store.picture(sha256(kept))).toMatchObject({ text: "", complete: false });
    s.done();
  });

  test("a picture with no words is kept without a callout and without the mark", async () => {
    const s = setup();
    const id = await s.captured(read([]), "photo.png");
    const out = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    const note = s.text(out.path);
    expect(note).not.toContain("[!quote]");
    expect(note).not.toContain("screenshot:");
    expect(note).toContain("![[Attachments/photo.png]]");
    s.done();
  });

  test("the result file is named for its part", () => {
    expect(pictureTextFile("file")).toBe("file.read.json");
  });
});

describe("A picture's words for the check", () => {
  const box: [number, number, number, number] = [0, 0, 1, 1];
  const seen = {
    lines: [
      { text: "Release 0.1 today", raw: "Release O.1 today", box, confidence: 1 },
      { text: "plain line", box, confidence: 1 },
    ],
    codes: [{ kind: "qr" as const, text: "https://example.com", box }],
  };
  test("the check has the lines as shown, whole, then as recognised, whole; what is shown does not", () => {
    // Not one after the other line by line: a passage running across lines would be broken by it.
    expect(pictureCheckWords(seen)).toBe(
      "Release 0.1 today\nplain line\nhttps://example.com\nRelease O.1 today\nplain line",
    );
    expect(pictureWords(seen)).toBe("Release 0.1 today\nplain line\nhttps://example.com");
    expect(pictureRawWords(seen)).toBe("Release O.1 today\nplain line");
    expect(pictureRawWords({ lines: [{ text: "plain", box, confidence: 1 }] })).toBe("");
  });
});
