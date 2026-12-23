// scripts/vault-shape.mjs counts a vault's shape read-only and prints numbers only (30 November
// 2026, through Desk): never words, titles, names, property values, tags or paths; Private as totals.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { generateMessyVault } from "../packages/testkit/src/messy.ts";
// @ts-expect-error a plain script, no types
import { noteShape, pictureSize, vaultShape } from "../scripts/vault-shape.mjs";

let root = "";
afterEach(() => root && rmSync(root, { recursive: true, force: true }));

/** A 3×2 PNG header (enough for its size). */
const png = (w: number, h: number) => {
  const b = Buffer.alloc(33);
  b.writeUInt32BE(0x89504e47, 0);
  b.writeUInt32BE(0x0d0a1a0a, 4);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "latin1");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};

it("prints no word, name, path, property value or tag of the vault, and counts Private as totals only", () => {
  root = mkdtempSync(join(tmpdir(), "pompom-shape-"));
  const secret = ["Zanzibarquux", "Wobblefrond", "Plinkettower", "秘密花园", "Quorvexhall"];
  mkdirSync(join(root, "Zanzibarquux folder", "Deep"), { recursive: true });
  mkdirSync(join(root, "Private"), { recursive: true });
  mkdirSync(join(root, ".obsidian"), { recursive: true });
  writeFileSync(
    join(root, "Zanzibarquux folder", "Deep", "Wobblefrond note.md"),
    "---\nstatus: Plinkettower\n---\n# Wobblefrond\n\nText with #Quorvexhall and [[Zanzibarquux]] and 秘密花园。\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n![[Glimmerpix.png]]\n",
  );
  writeFileSync(join(root, "2026-11-30.md"), "[[Wobblefrond note]] [[Other]]\r\n");
  writeFileSync(join(root, "Private", "Quorvexhall diary.md"), "Plinkettower private words\n");
  writeFileSync(join(root, "Glimmerpix.png"), png(1200, 800));
  const before = readdirSync(root, { recursive: true }).map((p) => [
    String(p),
    statSync(join(root, String(p))).mtimeMs,
  ]);
  const shape = vaultShape(root);
  const out = JSON.stringify(shape);
  for (const word of [...secret, "Private", "Glimmerpix", "status", "obsidian", root])
    expect(out).not.toContain(word);
  expect(shape.notes).toBe(2);
  expect(shape.private).toEqual({ notes: 1, bytes: 27, files: 1 });
  expect(shape.notesByFolderDepth).toEqual({ "0": 1, "2": 1 });
  expect(shape.hidden.folders).toBe(1);
  expect(shape.dayNotes).toMatchObject({ n: 1, wikilinks: { max: 2 } });
  expect(shape.pictures.width.max).toBe(1200);
  expect(shape.tableRows.max).toBe(2);
  expect(shape.untidy.crlf).toBe(1);
  // Read only: nothing in the vault changed.
  const after = readdirSync(root, { recursive: true }).map((p) => [
    String(p),
    statSync(join(root, String(p))).mtimeMs,
  ]);
  expect(after).toEqual(before);
});

it("counts a note's blocks", () => {
  const s = noteShape(
    "---\na: 1\nb: 2\n---\n# H\n- [ ] task\n- item\n> quote\n> [!note] callout\n```js\nx\ny\n```\n| a | b | c |\n|---|---|---|\n| 1 | 2 | 3 |\n[x](https://e.org) ![](p.jpg) $$\n",
  );
  expect(s).toMatchObject({
    properties: 2,
    headings: 1,
    tasks: 1,
    listItems: 2,
    quotes: 1,
    callouts: 1,
    codeBlocks: 1,
    codeLines: 2,
    tables: [[2, 3]], // rows count the header
    urlLinks: 1,
    pictureEmbeds: 1,
  });
});

it("reads a picture's size from PNG, GIF and JPEG headers", () => {
  expect(pictureSize(png(3, 2))).toEqual([3, 2]);
  const gif = Buffer.from("GIF89a\x05\x00\x07\x00\x00\x00\x00", "latin1");
  expect(pictureSize(gif)).toEqual([5, 7]);
  const jpeg = Buffer.from([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x40, 0x03, 0, 0, 0, 0, 0,
  ]);
  expect(pictureSize(jpeg)).toEqual([64, 32]);
  expect(pictureSize(Buffer.from("not a picture"))).toBeNull();
});

it("the messy vault is shaped like the user's vault's count (30 November 2026): large pictures, tables, properties, no final newline, a long tail", () => {
  root = mkdtempSync(join(tmpdir(), "pompom-shape-messy-"));
  const v = generateMessyVault({ out: join(root, "v"), scale: 0.05 });
  const s = vaultShape(v.out);
  const notes = s.notes;
  // Two in three notes of the user's end with no newline; the messy vault's shaped notes do too.
  expect(s.untidy.noFinalNewline).toBeGreaterThan(20);
  expect(s.notesWith.properties).toBeGreaterThan(10);
  expect(s.notesWith.pictures).toBeGreaterThan(3);
  expect(s.pictures.width.max).toBe(3840);
  expect(s.pictures.bytes.max).toBeGreaterThan(1_000_000);
  expect(s.notesByFolderDepth["4"]).toBeGreaterThan(0);
  expect(s.longestLine.max).toBeGreaterThanOrEqual(2600);
  expect(s.noteLines.max).toBeGreaterThan(13_000);
  expect(s.perNote.listItems.max).toBeGreaterThan(20);
  expect(notes).toBeGreaterThan(100);
});
