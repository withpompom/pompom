// Pictures already in the vault read in the background (docs/capture-step5-plan.md, part B items 2
// and 3), with Pompom Read stubbed and the real index: a reading kept as words, why not and where
// each line sits; a picture read once by its bytes however it is moved; a reader busy or giving way
// keeping nothing; a file named as a picture that is not one held as a kind Pompom does not read;
// private pictures first, and on battery only those; the words found by search only when a caller
// asks for pictures, never by a public-only caller for a private picture, and one hit, not two,
// where a note shows the picture and still holds its line.

import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test, vi } from "vitest";
import { Scope } from "../../privacy/scope.ts";
import { search } from "../../search/search.ts";
import { SearchIndex } from "../../search/store.ts";
import { Vault } from "../../vault/vault.ts";
import { pdfJobStep, readPdfsAgain } from "../pdf/pdf-job.ts";
import { PdfStore } from "../pdf/pdf-store.ts";
import {
  type PictureOutcome,
  type PictureReading,
  pictureOutcome,
  READ_VERSION,
} from "./picture-capture.ts";
import { readPictureIntoStore, readPictureVersionIntoStore, storedReading } from "./picture-job.ts";
import { pictureOutline } from "./picture-lines.ts";
import type { PictureRead } from "./reader.ts";

// The switch that keeps every PDF and picture here in 0.1 (`staysHere`), set the other way: these are
// the checks behind it, for when such files go. privacy/files-stay-here.test.ts holds the switch itself.
vi.mock("../../search/file-type.ts", async (original) => ({
  ...(await original<typeof import("../../search/file-type.ts")>()),
  staysHere: () => false,
}));

const work = mkdtempSync(join(tmpdir(), "pompom-picture-job-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** A PNG's signature and header (400 x 300), then the words the stub reader "reads" in it. */
function png(words: string, width = 400, height = 300): Buffer {
  const head = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
  head.writeUInt32BE(13, 8);
  head.write("IHDR", 12, "latin1");
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return Buffer.concat([head, Buffer.from(`WORDS:${words}`)]);
}

/** Pompom Read stubbed: a staged picture's words are the text after its header. */
function stubReading(answer?: (words: string) => PictureRead) {
  const staged = new Map<string, Buffer>();
  const reads: string[] = [];
  const privately: boolean[] = [];
  let n = 0;
  const reading: PictureReading = {
    stage: (path) => {
      const name = `job-${n++}`;
      staged.set(name, readFileSync(path));
      return name;
    },
    stageBytes: () => "unused",
    drop: (name) => {
      staged.delete(name);
    },
    read: async (name, o) => {
      expect(o?.background).toBe(true);
      privately.push(o?.privateSource === true);
      const b = staged.get(name) ?? Buffer.alloc(0);
      const words = b.subarray(b.indexOf("WORDS:") + 6).toString("utf8");
      reads.push(words);
      if (answer) return answer(words);
      return {
        ok: true,
        lines: words
          .split("|")
          .filter(Boolean)
          .map((text, i) => ({ text, box: [0.1, 0.1 * i, 0.5, 0.05], confidence: 1 })),
        codes: [],
        width: 400,
        height: 300,
        frames: 1,
        complete: true,
      };
    },
  };
  return { reading, reads, staged, privately };
}

let n = 0;
function setup(files: Record<string, string | Buffer>) {
  const dir = join(work, String(n++));
  const root = join(dir, "vault");
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  const vault = new Vault(root);
  const cache = join(dir, "cache");
  const index = new SearchIndex(vault, cache);
  expect(index.sync().failed).toEqual([]);
  const store = PdfStore.open(cache);
  const stub = stubReading();
  const skip = new Set<string>();
  const step = (
    o: { privatePicturesOnly?: boolean | (() => boolean); reading?: PictureReading | null } = {},
  ) =>
    pdfJobStep({
      index,
      store,
      vaultRoot: root,
      tmp: join(cache, "snaps"),
      skip,
      pictures: o.reading === undefined ? stub.reading : o.reading,
      ...(o.privatePicturesOnly ? { privatePicturesOnly: o.privatePicturesOnly } : {}),
    });
  const all = async (o: Parameters<typeof step>[0] = {}) => {
    for (let i = 0; i < 50 && (await step(o)); i++);
  };
  return { root, vault, index, store, stub, step, all, cache };
}

describe("What is kept of a picture's reading", () => {
  const out = (o: Partial<PictureOutcome>): PictureOutcome => ({
    full: false,
    lines: [],
    codes: [],
    ...o,
  });
  test("its words and where each line sits; a code as a line of its own", () => {
    expect(
      storedReading(
        out({
          full: true,
          lines: [{ text: "Grasp success", box: [0.1, 0.2, 0.3, 0.04], confidence: 1 }],
          codes: [{ kind: "qr", text: "https://example.com", box: [0.5, 0.5, 0.2, 0.2] }],
        }),
      ),
    ).toEqual({
      text: "Grasp success\nhttps://example.com",
      complete: true,
      why: "",
      lines: [
        ["Grasp success", 0.1, 0.2, 0.3, 0.04],
        ["https://example.com", 0.5, 0.5, 0.2, 0.2],
      ],
    });
  });
  test("an icon or a file that is no picture holds nothing; a failure or a part holds", () => {
    const box = [0, 0, 1, 1] as [number, number, number, number];
    const raw = storedReading({
      full: true,
      lines: [{ text: "Release 0.1", raw: "Release O.1", box, confidence: 1 }],
      codes: [],
    });
    // As recognised is for the check alone: never the words search and agents get.
    expect(raw).toMatchObject({ text: "Release 0.1", check: "Release O.1" });
    expect(storedReading(out({ why: "icon" }))).toMatchObject({ complete: true, why: "icon" });
    expect(storedReading(out({ why: "not-a-picture" }))).toMatchObject({ complete: true });
    expect(storedReading(out({ why: "failed" }))).toMatchObject({ complete: false, why: "failed" });
    expect(storedReading(out({ why: "time" }))).toMatchObject({ complete: false, why: "time" });
    expect(
      storedReading(
        out({ why: "partly", lines: [{ text: "first frame", box: [0, 0, 1, 1], confidence: 1 }] }),
      ),
    ).toMatchObject({ complete: false, why: "partly", text: "first frame" });
  });
});

describe("A picture read into the store", () => {
  test("its words by its bytes; read once however it is moved or copied", async () => {
    const s = setup({
      "a.png": png("Grasp success|in the lab"),
      "b/copy.png": png("Grasp success|in the lab"),
    });
    const r = await readPictureIntoStore(s.store, join(s.root, "a.png"), {
      tmp: join(s.cache, "snaps"),
      reading: s.stub.reading,
    });
    expect(r.done).toBe("stored");
    const again = await readPictureIntoStore(s.store, join(s.root, "b/copy.png"), {
      tmp: join(s.cache, "snaps"),
      reading: s.stub.reading,
    });
    expect(again.done).toBe("known");
    expect(s.stub.reads).toHaveLength(1);
    const kept = s.store.picture(r.hash as string);
    expect(kept).toMatchObject({ text: "Grasp success\nin the lab", complete: true, why: "" });
    expect(s.store.pictureLines(r.hash as string)[0]).toEqual(["Grasp success", 0.1, 0, 0.5, 0.05]);
    // Every staged copy is dropped.
    expect(s.stub.staged.size).toBe(0);
  });

  test("a reader busy or giving way to a capture keeps nothing; taken again later", async () => {
    for (const reason of ["yielded", "cancelled", "no-reader"] as const) {
      const s = setup({ "a.png": png("words") });
      const stub = stubReading(() => ({ ok: false, reason }));
      const r = await readPictureIntoStore(s.store, join(s.root, "a.png"), {
        tmp: join(s.cache, "snaps"),
        reading: stub.reading,
      });
      expect(r.done).toBe("lost");
      expect(s.store.picture(r.hash as string)).toBeUndefined();
    }
  });

  test("a failure is kept as such, and never replaces words read before", async () => {
    const s = setup({ "a.png": png("Kept words") });
    const first = await readPictureIntoStore(s.store, join(s.root, "a.png"), {
      tmp: join(s.cache, "snaps"),
      reading: s.stub.reading,
    });
    const hash = first.hash as string;
    s.store.putPicture(hash, {
      reader: READ_VERSION,
      bytes: 1,
      text: "",
      complete: false,
      why: "failed",
    });
    expect(s.store.picture(hash)?.text).toBe("Kept words");
    // Nor a reading in full by one in part of the same Read (Claude review of 2a).
    s.store.putPicture(hash, {
      reader: READ_VERSION,
      bytes: 1,
      text: "Kept",
      complete: false,
      why: "partly",
    });
    expect(s.store.picture(hash)).toMatchObject({ text: "Kept words", complete: true });
    // Nor by a newer Read's failure, or its "not a picture": the words stay, noted as tried by
    // the newer Read so the check stops waiting and the job does not take it again (Codex, 2a).
    s.store.putPicture(hash, {
      reader: READ_VERSION + 1,
      bytes: 1,
      text: "",
      complete: false,
      why: "time",
    });
    expect(s.store.picture(hash)).toMatchObject({
      text: "Kept words",
      complete: true,
      reader: READ_VERSION + 1,
    });
    s.store.putPicture(hash, {
      reader: READ_VERSION + 2,
      bytes: 1,
      text: "",
      complete: true,
      why: "not-a-picture",
    });
    expect(s.store.picture(hash)).toMatchObject({ text: "Kept words", reader: READ_VERSION + 2 });
    // A newer reading that finds words replaces them.
    s.store.putPicture(hash, {
      reader: READ_VERSION + 3,
      bytes: 1,
      text: "New words",
      complete: true,
    });
    expect(s.store.picture(hash)?.text).toBe("New words");
    const fails = setup({ "b.png": png("never read") });
    const r = await readPictureIntoStore(fails.store, join(fails.root, "b.png"), {
      tmp: join(fails.cache, "snaps"),
      reading: stubReading(() => ({ ok: false, reason: "time" })).reading,
    });
    expect(fails.store.picture(r.hash as string)).toMatchObject({ complete: false, why: "time" });
  });

  test("named as a picture but no picture: kept as a kind Pompom does not read, never staged", async () => {
    const s = setup({ "notes.png": "plain words, not a picture" });
    const r = await readPictureIntoStore(s.store, join(s.root, "notes.png"), {
      tmp: join(s.cache, "snaps"),
      reading: s.stub.reading,
    });
    expect(s.stub.reads).toHaveLength(0);
    expect(s.store.picture(r.hash as string)).toMatchObject({
      why: "not-a-picture",
      complete: true,
    });
  });

  test("an icon is not read", async () => {
    const s = setup({ "i.png": png("tiny", 16, 16) });
    const r = await readPictureIntoStore(s.store, join(s.root, "i.png"), {
      tmp: join(s.cache, "snaps"),
      reading: s.stub.reading,
    });
    expect(s.stub.reads).toHaveLength(0);
    expect(s.store.picture(r.hash as string)).toMatchObject({ why: "icon", complete: true });
  });

  test("a link is never followed", async () => {
    const s = setup({ "real.png": png("behind a link") });
    symlinkSync(join(s.root, "real.png"), join(s.root, "link.png"));
    const r = await readPictureIntoStore(s.store, join(s.root, "link.png"), {
      tmp: join(s.cache, "snaps"),
      reading: s.stub.reading,
    });
    expect(r.done).toBe("link");
  });
});

describe("What the reader is told of a picture's privacy (step 5)", () => {
  test("the job says private for anything not known public, a private one first", async () => {
    const s = setup({ "a.png": png("public words"), "Private/b.png": png("private words") });
    await s.all();
    expect(s.stub.reads).toEqual(["private words", "public words"]);
    expect(s.stub.privately).toEqual([true, false]);
  });

  test("a public picture is not marked, and a version kept in history always is", async () => {
    const s = setup({ "a.png": png("public words"), "Note.md": "# N\n\n![[a.png]]\n" });
    await s.all();
    expect(s.index.attachmentPrivacy("a.png")).toBe("public");
    expect(s.stub.privately).toEqual([false]);
    const bytes = png("an earlier version");
    const hash = createHash("sha256").update(bytes).digest("hex");
    await readPictureVersionIntoStore(
      s.store,
      { hash, bytes: async () => bytes, picture: { ending: "png" } },
      { tmp: join(s.cache, "snaps"), reading: s.stub.reading },
    );
    expect(s.stub.privately).toEqual([false, true]);
  });
});

describe("A reader that is failing rests (step 5)", () => {
  test("the job takes no picture while it rests, and takes them again after", async () => {
    const s = setup({ "Private/b.png": png("private words") });
    let resting = true;
    const reading = { ...s.stub.reading, resting: () => resting };
    await s.step({ reading });
    expect(s.stub.reads).toEqual([]);
    resting = false;
    await s.step({ reading });
    expect(s.stub.reads).toEqual(["private words"]);
  });
});

describe("The job and search", () => {
  test("pictures are read where Pompom Read reads, private first; their words found when asked", async () => {
    const s = setup({
      "Shots/public.png": png("Quarterly roadmap|grasp success"),
      "Private/secret.png": png("Bank sort code"),
      "Notes/a.md": "# A\n\nNothing about it.\n",
    });
    const first = await s.step();
    expect(first?.picturesLeft).toBe(1);
    expect(s.stub.reads[0]).toBe("Bank sort code");
    await s.all();
    expect(s.stub.reads).toHaveLength(2);
    // Taken in: nothing more wanted, nothing read twice.
    expect(await s.step()).toBeUndefined();

    const hits = search(s.index, "roadmap", { pictures: true });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      kind: "picture",
      why: "picture",
      path: "Shots/public.png",
      title: "public",
    });
    expect(hits[0]?.page).toBeUndefined();
    // Closed unless asked, and a PDF caller does not get pictures.
    expect(search(s.index, "roadmap", {})).toHaveLength(0);
    expect(search(s.index, "roadmap", { pdfs: true })).toHaveLength(0);
    // A private picture: on the user's own screens, marked private; never for a public-only caller.
    expect(search(s.index, "sort code", { pictures: true })[0]).toMatchObject({ private: true });
    expect(search(s.index, "sort code", { pictures: true, publicOnly: true })).toHaveLength(0);
  });

  test("only an animated picture's later frames missing is told from any other part reading", () => {
    const line = {
      text: "x",
      box: [0, 0, 1, 1] as [number, number, number, number],
      confidence: 1,
    };
    const of = (frames: number, complete: boolean) =>
      storedReading(
        pictureOutcome({
          ok: true,
          lines: [line],
          codes: [],
          width: 9,
          height: 9,
          frames,
          complete,
        }),
      ).why;
    expect(of(3, true)).toBe("frames");
    expect(of(3, false)).toBe("partly");
    expect(of(1, false)).toBe("partly");
    expect(of(1, true)).toBe("");
    // A line at the reader's own cut may be cut: not told as whole.
    const long = { ...line, text: "x".repeat(8_192) };
    expect(
      storedReading(
        pictureOutcome({
          ok: true,
          lines: [long],
          codes: [],
          width: 9,
          height: 9,
          frames: 2,
          complete: true,
        }),
      ).why,
    ).toBe("partly");
  });

  test("with no Pompom Read, no picture is wanted or read", async () => {
    const s = setup({ "a.png": png("words") });
    expect(await s.step({ reading: null })).toBeUndefined();
    expect(s.stub.reads).toHaveLength(0);
  });

  test("on battery, only private pictures are read", async () => {
    const s = setup({ "a.png": png("public words"), "Private/b.png": png("private words") });
    await s.all({ privatePicturesOnly: true });
    expect(s.stub.reads).toEqual(["private words"]);
    await s.all();
    expect(s.stub.reads).toEqual(["private words", "public words"]);
  });

  test("the battery is asked about only while a picture waits", async () => {
    const s = setup({ "a.png": png("public words") });
    let asked = 0;
    const onBattery = () => {
      asked++;
      return false;
    };
    await s.all({ privatePicturesOnly: onBattery });
    expect(s.stub.reads).toEqual(["public words"]);
    expect(asked).toBeGreaterThan(0);
    const after = asked;
    // Nothing left to read: on Windows, no PowerShell is started or kept for this.
    expect(await s.step({ privatePicturesOnly: onBattery })).toBeUndefined();
    expect(asked).toBe(after);
  });

  test("with only private pictures waiting, the battery is not asked about", async () => {
    const s = setup({ "Private/b.png": png("private words") });
    let asked = 0;
    await s.all({
      privatePicturesOnly: () => {
        asked++;
        return true;
      },
    });
    expect(s.stub.reads).toEqual(["private words"]);
    expect(asked).toBe(0);
  });

  test("one hit, not two, where a note among the hits shows the picture and holds its line", async () => {
    const s = setup({
      "Captures/shot.png": png("Grasp success rate|was 84 percent"),
      "Captures/Screenshot.md":
        "# Screenshot\n\n![[shot.png]]\n\n> [!note]- Text in the picture\n> Grasp success rate\n> was 84 percent\n",
    });
    await s.all();
    const hits = search(s.index, "grasp success", { pictures: true });
    expect(hits.map((h) => h.kind ?? "note")).toEqual(["note"]);
    // Once the note's words are its own, both show.
    writeFileSync(
      join(s.root, "Captures/Screenshot.md"),
      "# Screenshot\n\n![[shot.png]]\n\nGrasp success, my own summary.\n",
    );
    s.index.sync();
    const after = search(s.index, "grasp success", { pictures: true });
    expect(after.map((h) => h.kind ?? "note").sort()).toEqual(["note", "picture"]);
  });

  test("Read again reads a picture once more, named or with every one whose reading failed", async () => {
    const s = setup({ "a.png": png("first"), "b.png": png("second") });
    const failing = stubReading(() => ({ ok: false, reason: "time" }));
    await s.all({ reading: failing.reading });
    const hashA = s.index.pdfHashOf("a.png") as string;
    expect(s.store.picture(hashA)).toMatchObject({ why: "time" });
    // Named: forgotten by the store and the index alike, and read again by the job.
    expect(await readPdfsAgain(s.index, s.store, "a.png")).toBe(true);
    await s.all();
    expect(s.store.picture(hashA)).toMatchObject({ text: "first", complete: true });
    // With none named: every picture whose reading failed.
    await readPdfsAgain(s.index, s.store);
    await s.all();
    expect(s.store.picture(s.index.pdfHashOf("b.png") as string)).toMatchObject({
      text: "second",
    });
    expect(s.stub.reads.sort()).toEqual(["first", "second"]);
  });

  test("a step asks the index for one picture's worth, however many wait", async () => {
    const files: Record<string, Buffer> = {};
    for (let i = 0; i < 30; i++) files[`p${i}.png`] = png(`words ${i}`);
    const s = setup(files);
    const asked: (number | undefined)[] = [];
    const wanting = s.index.picturesWanting.bind(s.index);
    s.index.picturesWanting = (v, e, limit) => {
      asked.push(limit);
      return wanting(v, e, limit);
    };
    const left = await s.step();
    expect(asked).toEqual([1]);
    expect(left?.picturesLeft).toBe(29);
  });
});

// Merge 2c (docs/capture-step5-plan.md, part B item 3): a picture hit names a note that shows it,
// to open there; a note that took a picture's hit says so; the lines holding the words are found
// for the outline; a restricted audience gets public pictures only, each checked against the vault.
describe("Picture hits on Pompom's screens and for a restricted audience", () => {
  const SHOT =
    "# Screenshot\n\n![[shot.png]]\n\n> [!note]- Text in the picture\n> Grasp success rate\n> was 84 percent\n";

  test("a note that took a picture's hit opens at the picture; a picture's own hit names its note", async () => {
    const s = setup({
      "Captures/shot.png": png("Grasp success rate|was 84 percent"),
      "Captures/Screenshot.md": SHOT,
    });
    await s.all();
    const [note] = search(s.index, "grasp success", { pictures: true });
    expect(note).toMatchObject({
      path: "Captures/Screenshot.md",
      picture: { path: "Captures/shot.png", line: 3 },
    });
    // Not asked for pictures: an ordinary note hit.
    expect(search(s.index, "grasp success", {})[0]?.picture).toBeUndefined();
    writeFileSync(
      join(s.root, "Captures/Screenshot.md"),
      "# Screenshot\n\nGrasp success, my own summary.\n\n![[shot.png]]\n",
    );
    s.index.sync();
    const after = search(s.index, "grasp success", { pictures: true });
    expect(after.find((h) => h.kind !== "picture")?.picture).toBeUndefined();
    expect(after.find((h) => h.kind === "picture")?.shownIn).toEqual({
      path: "Captures/Screenshot.md",
      title: "Screenshot",
      line: 5,
      private: false,
    });
  });

  test("the note it opens in is the newest that shows it, and for a restricted audience a public one", async () => {
    const s = setup({
      "shot.png": png("Quarterly roadmap"),
      "Public.md": "# Public\n\n![[shot.png]]\n",
      "Secret.md": "---\ntags: [private]\n---\n# Secret\n\n![[shot.png]]\n",
      "Linked.md": "# Linked\n\nSee [[shot.png]].\n",
    });
    utimesSync(join(s.root, "Public.md"), new Date(2026, 0, 1), new Date(2026, 0, 1));
    utimesSync(join(s.root, "Linked.md"), new Date(2026, 5, 1), new Date(2026, 5, 1));
    s.index.sync();
    await s.all();
    const mine = search(s.index, "roadmap", { pictures: true })[0];
    expect(mine?.shownIn).toMatchObject({ path: "Secret.md", private: true, line: 6 });
    const open = search(s.index, "roadmap", { pictures: true, publicOnly: true })[0];
    // A link that does not show the picture is never where it opens.
    expect(open?.shownIn).toEqual({ path: "Public.md", title: "Public", line: 3, private: false });
  });

  test("the outline: the boxes of the lines holding the words, none once the picture changed", async () => {
    const s = setup({
      "shot.png": png("Quarterly Roadmap|Café menu|other"),
      "A.md": "![[shot.png]]\n",
    });
    await s.all();
    expect(pictureOutline(s.index, s.vault, "shot.png", ["roadmap"])).toEqual([
      [0.1, 0, 0.5, 0.05],
    ]);
    // As search folds words: no case, no accents; any of the words.
    expect(pictureOutline(s.index, s.vault, "shot.png", ["CAFE", "roadmap"])).toHaveLength(2);
    expect(pictureOutline(s.index, s.vault, "shot.png", ["absent"])).toEqual([]);
    expect(pictureOutline(s.index, s.vault, "A.md", ["roadmap"])).toEqual([]);
    writeFileSync(join(s.root, "shot.png"), png("Quarterly Roadmap, redrawn"));
    expect(pictureOutline(s.index, s.vault, "shot.png", ["roadmap"])).toEqual([]);
  });

  test("with a picture shown twice, or two pictures' lines in one note, it opens at the right one", async () => {
    const s = setup({
      "a.png": png("Alpha line one|alpha line two"),
      "b.png": png("Bravo signal|bravo second"),
      "Two.md":
        "# Two\n\n![[a.png]]\n\nSome words.\n\n![[b.png]]\n\n> [!note]- Text in the picture\n> Bravo signal\n> bravo second\n\n![[a.png]]\n\n> [!note]- Text in the picture\n> Alpha line one\n> alpha line two\n",
    });
    await s.all();
    // The callout of a.png is the second time it is shown, at line 13: the hit opens there.
    expect(search(s.index, "alpha line", { pictures: true })[0]).toMatchObject({
      path: "Two.md",
      picture: { path: "a.png", line: 13 },
    });
    // b.png's callout holds the passage: b.png, not a.png, though the note holds both pictures' lines.
    expect(search(s.index, "bravo signal", { pictures: true })[0]).toMatchObject({
      path: "Two.md",
      picture: { path: "b.png", line: 7 },
    });
  });

  test("a restricted audience: a note's mark of the picture it took is checked, and private notes change nothing", async () => {
    const s = setup({
      "shot.png": png("Grasp success rate|was 84 percent"),
      "Public.md": SHOT,
      "Private/Secret.md": "# Secret\n\nSee [[shot.png]].\n",
    });
    await s.all();
    const scope = () => new Scope(s.index, s.vault);
    expect(scope().search("grasp success", { limit: 10, pictures: true })[0]).toMatchObject({
      path: "Public.md",
      picture: { path: "shot.png" },
    });
    // A private note that refers to the picture changed, or gone unreadable: the public answer and
    // the outline are the same as before (Codex review).
    writeFileSync(join(s.root, "Private/Secret.md"), "# Secret\n\nSee [[shot.png]]. Edited.\n");
    expect(scope().pictureOutline("shot.png", ["grasp"])).toHaveLength(1);
    expect(scope().search("grasp success", { limit: 10, pictures: true })[0]?.picture).toEqual({
      path: "shot.png",
      line: 3,
    });
    // The public note no longer shows the picture on disk, its callout kept, the index not told:
    // the note is still found, but never names the picture now only a private note refers to.
    writeFileSync(join(s.root, "Public.md"), SHOT.replace("![[shot.png]]", "A picture was here."));
    const r = scope().search("grasp success", { limit: 10, pictures: true });
    expect(r.find((h) => h.path === "Public.md")?.picture).toBeUndefined();
    expect(r.some((h) => h.kind === "picture")).toBe(false);
  });

  test("a restricted audience: a saved answer whose source went private on disk is never where a picture hit opens", async () => {
    const answer =
      '---\nkind: answer\ncites_version: 2\ncites:\n  - "[[Source]]"\n---\n\n# Board answer\n\n![[board.png]]\n';
    const s = setup({
      "pompom.yaml": "version: 1\nprivate_tags: [private]\n",
      "board.png": png("Harvest schedule"),
      "Plain.md": "# Plain\n\n![[board.png]]\n",
      "Source.md": "# Source\n\nThe harvest plan.\n",
      "Answers/Board.md": answer,
    });
    // The answer is the newest note that shows the picture, so a hit opens there.
    utimesSync(join(s.root, "Plain.md"), new Date(2026, 0, 1), new Date(2026, 0, 1));
    s.index.sync();
    await s.all();
    const hit = () =>
      new Scope(s.index, s.vault)
        .search("harvest schedule", { limit: 10, pictures: true })
        .find((r) => r.kind === "picture");
    expect(hit()?.shownIn?.path).toBe("Answers/Board.md");
    // Its source made private on disk, the index not told: the answer's name and path are not given.
    writeFileSync(
      join(s.root, "Source.md"),
      "---\ntags: [private]\n---\n# Source\n\nThe harvest plan.\n",
    );
    // The hit stays, and opens in the plain note that still shows the picture.
    expect(hit()?.shownIn?.path).toBe("Plain.md");
  });

  test("the outline finds a run of words that goes on to the next line read", async () => {
    const s = setup({ "zh.png": png("抓取成功|率是百分之八十四|别的"), "A.md": "![[zh.png]]\n" });
    await s.all();
    expect(pictureOutline(s.index, s.vault, "zh.png", ["成功率"])).toEqual([
      [0.1, 0, 0.5, 0.05],
      [0.1, 0.1, 0.5, 0.05],
    ]);
    // Only where the two lines together hold the whole run.
    expect(pictureOutline(s.index, s.vault, "zh.png", ["成功x"])).toEqual([]);
  });

  test("a restricted audience: public pictures' hits and outlines only, checked against the vault", async () => {
    const s = setup({
      "shot.png": png("Quarterly roadmap"),
      "Public.md": "# Public\n\n![[shot.png]]\n",
      "Private/secret.png": png("Bank sort code"),
    });
    await s.all();
    const scope = new Scope(s.index, s.vault);
    const hits = scope.search("roadmap", { limit: 10, pictures: true });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ kind: "picture", shownIn: { path: "Public.md" } });
    // Not asked: none.
    expect(scope.search("roadmap", { limit: 10 })).toHaveLength(0);
    expect(scope.search("sort code", { limit: 10, pictures: true })).toHaveLength(0);
    expect(scope.pictureOutline("shot.png", ["roadmap"])).toHaveLength(1);
    expect(scope.pictureOutline("Private/secret.png", ["sort"])).toEqual([]);
    // The note it opens in made private on disk, the index not told: checked, brought up to date,
    // and the picture, now private (its one referring note is), is left out.
    writeFileSync(
      join(s.root, "Public.md"),
      "---\ntags: [private]\n---\n# Public\n\n![[shot.png]]\n",
    );
    const fresh = new Scope(s.index, s.vault);
    expect(fresh.search("roadmap", { limit: 10, pictures: true })).toHaveLength(0);
    expect(fresh.pictureOutline("shot.png", ["roadmap"])).toEqual([]);
  });
});
