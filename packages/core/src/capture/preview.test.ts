// A capture's picture for the card (docs/capture-step3-plan.md, part A item 3): each kind by its
// bytes, never a name; the current revision only; a small picture as it is, a large one as a
// preview published into the capture's previews/ and counted in its bytes; nothing over 40
// megapixels, nothing for SVG or a `.png` that holds HTML, and no iPhone picture without its tool.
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
import sharp from "sharp";
import { afterAll, describe, expect, test } from "vitest";
import { copiesIn, PictureCopies } from "../markdown/picture-copies.ts";
import { checkCapture } from "./check.ts";
import { capturePicture, captureSource, cardWidth, PREVIEWS } from "./preview.ts";
import { CAPTURE_LIMIT, CaptureQueue } from "./queue.ts";
import { type SubmitInput, submitCapture } from "./submit.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-preview-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

function setup(heic: ((i: string, o: string) => Promise<void>) | null = null) {
  const dir = mkdtempSync(join(work, "q-"));
  const root = join(dir, "vault");
  mkdirSync(root, { recursive: true });
  const q = CaptureQueue.open({
    root: join(dir, "captures", "vaultid0000000000"),
    vaultId: "vaultid0000000000",
    vaultPath: root,
    vaultIdAt: () => undefined,
  });
  const copies = new PictureCopies(
    join(q.root, "tmp", `pictures-${process.pid}`),
    captureSource(q.root),
    heic,
  );
  const captured = async (input: SubmitInput) => {
    const { id } = submitCapture(q, input, { route: "terminal" });
    await checkCapture(q, id);
    return id;
  };
  const picture = (id: string, width: number, more: { scoped?: boolean; revision?: number } = {}) =>
    capturePicture(q, copies, {
      id,
      revision: more.revision ?? (q.get(id)?.revision as number),
      width,
      ...(more.scoped ? { scoped: true } : {}),
    });
  return { q, copies, captured, picture, done: () => q.close() };
}

const png = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 200, g: 120, b: 40 } } })
    .png()
    .toBuffer();
const file = (name: string, data: Buffer): SubmitInput => ({
  kind: "file",
  name,
  data: data.toString("base64"),
});

describe("a capture's picture", () => {
  test("widths: the smallest of 480, 960 and 1440 at least the one asked, else 1440", () => {
    expect([1, 480, 481, 960, 1000, 1440, 5000].map(cardWidth)).toEqual([
      480, 480, 960, 960, 1440, 1440, 1440,
    ]);
  });

  test("a small picture is served as it is, by the type its bytes say", async () => {
    const s = setup();
    const id = await s.captured(file("tiny.jpg", await png(40, 30)));
    const got = await s.picture(id, 480);
    expect(got).toMatchObject({ type: "image/png" });
    expect(existsSync(join(s.q.root, id, PREVIEWS))).toBe(false);
    s.done();
  });

  test("a large one: a preview at the card's width, published into previews/ and counted", async () => {
    const s = setup();
    const id = await s.captured(file("big.png", await png(2400, 1200)));
    const before = s.q.get(id)?.bytes as number;
    const got = await s.picture(id, 900);
    expect(got).toMatchObject({ type: "image/jpeg" });
    const path = (got as { file: string }).file;
    expect(path.startsWith(join(s.q.root, id, PREVIEWS))).toBe(true);
    expect((await sharp(readFileSync(path)).metadata()).width).toBe(960);
    expect(s.q.get(id)?.bytes).toBe(before + readFileSync(path).length);
    // Asked again: the same file, nothing made or counted twice.
    expect(await s.picture(id, 960)).toEqual(got);
    expect(s.q.get(id)?.bytes).toBe(before + readFileSync(path).length);
    expect(readdirSync(join(s.q.root, id, PREVIEWS))).toEqual([
      `${s.q.get(id)?.revision}-w960.jpg`,
    ]);
    s.done();
  });

  test("no room: served once, never kept", async () => {
    const s = setup();
    const id = await s.captured(file("big.png", await png(2400, 1200)));
    s.q.db.prepare("update captures set bytes = ? where id = ?").run(CAPTURE_LIMIT, id);
    const got = await s.picture(id, 480);
    expect(got).toMatchObject({ type: "image/jpeg" });
    expect("bytes" in (got as object)).toBe(true);
    expect(existsSync(join(s.q.root, id, PREVIEWS))).toBe(false);
    s.done();
  });

  test("only the current revision; the terminal without the grant sees none", async () => {
    const s = setup();
    const id = await s.captured(file("tiny.png", await png(40, 30)));
    const rev = s.q.get(id)?.revision as number;
    await expect(s.picture(id, 480, { revision: rev + 1 })).rejects.toThrow(/changed/);
    await expect(s.picture(id, 480, { scoped: true })).rejects.toThrow(/No such capture/);
    await expect(s.picture("zzzzzzzzzzzzzzzz", 480)).rejects.toThrow(/No such capture/);
    s.done();
  });

  test("by its bytes only: SVG, HTML named .png, and a .heic that is not HEIC give nothing", async () => {
    let ran = 0;
    const s = setup(async () => {
      ran++;
    });
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
    for (const [name, data] of [
      ["a.svg", svg],
      ["b.png", Buffer.from("<html><body>hi</body></html>")],
      ["c.heic", Buffer.from("not a picture at all, just words")],
    ] as const) {
      const id = await s.captured(file(name, data));
      expect(await s.picture(id, 480), name).toBeNull();
    }
    expect(ran).toBe(0);
    s.done();
  });

  test("over 40 megapixels by its header: nothing, and nothing decoded", async () => {
    const s = setup();
    // A PNG whose header says 8000 by 6000; its data is not a picture at all.
    const head = await png(1, 1);
    head.writeUInt32BE(8000, 16);
    head.writeUInt32BE(6000, 20);
    const id = await s.captured(file("huge.png", head));
    expect(await s.picture(id, 480)).toBeNull();
    s.done();
  });

  test("an iPhone picture by its ftyp box goes to the computer's tool; without one, nothing", async () => {
    // The smallest HEIC-looking header: an ftyp box naming heic, and an ispe box with its size.
    const heic = Buffer.alloc(64);
    heic.writeUInt32BE(24, 0);
    heic.write("ftypheic", 4, "latin1");
    heic.write("ispe", 36, "latin1");
    heic.writeUInt32BE(400, 44);
    heic.writeUInt32BE(300, 48);
    const none = setup(null);
    const a = await none.captured(file("photo.jpg", heic));
    expect(await none.picture(a, 480)).toBeNull();
    none.done();
    let ran = 0;
    const tool = setup(async () => {
      ran++;
      throw new Error("cannot convert");
    });
    const b = await tool.captured(file("photo.jpg", heic));
    expect(await tool.picture(b, 480)).toBeNull();
    expect(ran).toBe(1);
    tool.done();
  });

  /** An HEIC-looking header naming each size in its own ispe box, in that order. */
  const heicNaming = (...sizes: [number, number][]) => {
    const b = Buffer.alloc(36 + sizes.length * 20);
    b.writeUInt32BE(24, 0);
    b.write("ftypheic", 4, "latin1");
    sizes.forEach(([w, h], i) => {
      const at = 36 + i * 20;
      b.write("ispe", at, "latin1");
      b.writeUInt32BE(w, at + 8);
      b.writeUInt32BE(h, at + 12);
    });
    return b;
  };
  const toolWriting = (jpeg: () => Promise<Buffer>) => {
    let ran = 0;
    const tool = async (_input: string, output: string) => {
      ran++;
      writeFileSync(output, await jpeg());
    };
    return { tool, ran: () => ran };
  };

  test("let go while its preview is made: nothing served; changed meanwhile: refused", async () => {
    for (const [what, change, error] of [
      [
        "purging",
        (q: CaptureQueue, id: string) =>
          q.db.prepare("update captures set state = 'purging' where id = ?").run(id),
        /No such capture/,
      ],
      [
        "purged",
        (q: CaptureQueue, id: string) => q.db.prepare("delete from captures where id = ?").run(id),
        /No such capture/,
      ],
      [
        "changed",
        (q: CaptureQueue, id: string) =>
          q.db.prepare("update captures set revision = revision + 1 where id = ?").run(id),
        /changed/,
      ],
    ] as const) {
      const s = setup();
      const id = await s.captured(file("big.png", await png(2400, 1200)));
      const rev = s.q.get(id)?.revision as number;
      // The capture changes while the copy is being made.
      const copies = {
        get busy() {
          return s.copies.busy;
        },
        full: (p: string) => s.copies.full(p),
        preview: async (p: string, w: number) => {
          const made = await s.copies.preview(p, w);
          change(s.q, id);
          return made;
        },
      } as unknown as PictureCopies;
      await expect(
        capturePicture(s.q, copies, { id, revision: rev, width: 480 }),
        what,
      ).rejects.toThrow(error);
      s.done();
    }
  });

  test("an iPhone picture's converted copy goes once its preview is published", async () => {
    const big = toolWriting(() => png(2400, 1800).then((b) => sharp(b).jpeg().toBuffer()));
    const s = setup(big.tool);
    const id = await s.captured(file("photo.heic", heicNaming([2400, 1800])));
    const got = await s.picture(id, 480);
    expect(got).toMatchObject({ type: "image/jpeg" });
    expect((got as { file: string }).file.startsWith(join(s.q.root, id, PREVIEWS))).toBe(true);
    expect(big.ran()).toBe(1);
    // Nothing of it left in the copies folder, outside the capture's own folder and count.
    expect(
      copiesIn(join(s.q.root, "tmp", `pictures-${process.pid}`)).filter((n) =>
        /\.(jpg|webp)$/.test(n),
      ),
    ).toEqual([]);
    s.done();
  });

  test("an iPhone picture naming a small thumbnail first and a 48-megapixel picture after: nothing", async () => {
    const tool = toolWriting(() => png(10, 10).then((b) => sharp(b).jpeg().toBuffer()));
    const s = setup(tool.tool);
    const id = await s.captured(file("photo.heic", heicNaming([320, 240], [8000, 6000])));
    expect(await s.picture(id, 480)).toBeNull();
    // Named past the first 4 MB too.
    const far = Buffer.concat([
      heicNaming([320, 240]),
      Buffer.alloc(5 * 1024 * 1024),
      heicNaming([8000, 6000]).subarray(36),
    ]);
    const farId = await s.captured(file("far.heic", far));
    expect(await s.picture(farId, 480)).toBeNull();
    expect(tool.ran()).toBe(0);
    s.done();
  });

  test("a large picture its decoder refuses: nothing, never the original", async () => {
    const s = setup();
    // A PNG whose header says 2400 by 1200 and whose data after it is no picture at all.
    const head = Buffer.concat([
      (await png(1, 1)).subarray(0, 33),
      Buffer.from("this is not picture data at all, no IDAT here".repeat(4)),
    ]);
    head.writeUInt32BE(2400, 16);
    head.writeUInt32BE(1200, 20);
    const id = await s.captured(file("broken.png", head));
    expect(await s.picture(id, 480)).toBeNull();
    s.done();
  });

  test("two asking at once for the same preview both get it", async () => {
    const s = setup();
    const id = await s.captured(file("big.png", await png(2400, 1200)));
    const [a, b] = await Promise.all([s.picture(id, 900), s.picture(id, 900)]);
    expect(a).toMatchObject({ type: "image/jpeg" });
    expect(b).toEqual(a);
    s.done();
  });

  test("a JPEG turned a quarter by its EXIF orientation: its shown width decides", async () => {
    const s = setup();
    // Stored 2400 by 400, shown 400 wide: small enough for a 480 card as it is.
    const turned = await sharp({
      create: { width: 2400, height: 400, channels: 3, background: { r: 10, g: 90, b: 160 } },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const id = await s.captured(file("turned.jpg", turned));
    const got = await s.picture(id, 480);
    expect(got).toMatchObject({ type: "image/jpeg" });
    expect((got as { file: string }).file.startsWith(join(s.q.root, id, PREVIEWS))).toBe(false);
    s.done();
  });
});
