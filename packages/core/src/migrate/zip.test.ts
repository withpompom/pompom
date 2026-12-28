// Reading zips safely: names checked, links and encrypted entries refused, sizes never trusted, a
// zip bomb stopped at the budget, names that are not UTF-8 kept readable.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeZip, type TestEntry } from "./make-zip.ts";
import { Budget, badName, Zip } from "./zip.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-zip-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function open(entries: TestEntry[], budget = new Budget(1024 * 1024, 1000)) {
  const file = join(dir, "x.zip");
  writeFileSync(file, makeZip(entries));
  return Zip.open(file, budget);
}

describe("reading a zip", () => {
  it("reads stored and deflated entries, and Chinese names", () => {
    const z = open([
      { name: "Page 1a2b.md", data: "# Page\n" },
      { name: "笔记 3c4d.md", data: "# 笔记\n", stored: true },
      { name: "Folder/", data: "" },
    ]);
    expect(z.entries.map((e) => e.name)).toEqual(["Page 1a2b.md", "笔记 3c4d.md", "Folder/"]);
    expect(z.read(z.entries[1] as never).toString()).toBe("# 笔记\n");
    expect(z.entries[2]?.folder).toBe(true);
    z.close();
  });

  it("refuses names that climb out, absolute ones, drives and streams, links and encrypted entries", () => {
    for (const bad of ["../x.md", "a/../../x.md", "/etc/x", "C:/x", "a\\..\\..\\x", "a:stream"])
      expect(badName(bad), bad).not.toBeNull();
    expect(badName("Plan 1a2b/Notes.md")).toBeNull();
    const z = open([
      { name: "../escape.md", data: "x" },
      { name: "link.md", data: "/etc/passwd", link: true },
      { name: "secret.md", data: "x", encrypted: true },
    ]);
    expect(z.entries.map((e) => e.refused)).toEqual(["name", "link", "encrypted"]);
    for (const e of z.entries) expect(() => z.read(e)).toThrow(/cannot be read/);
    z.close();
  });

  it("reads a plain zip of exactly 65,535 entries, the count Zip64 also uses as its mark", () => {
    const many = Array.from({ length: 65_535 }, (_, n) => ({
      name: `${n}.md`,
      data: "",
      stored: true,
    }));
    const z = open(many, new Budget(1024 * 1024, 200_000));
    expect(z.entries.length).toBe(65_535);
    expect(z.entries.at(-1)?.name).toBe("65534.md");
    z.close();
  });

  it("never takes part of a zip for all of it, when its count stops at 65,535", () => {
    const bytes = makeZip(
      Array.from({ length: 65_536 }, (_, n) => ({ name: `${n}.md`, data: "", stored: true })),
    );
    const file = join(dir, "more.zip");
    writeFileSync(file, bytes);
    expect(() => Zip.open(file, new Budget(1024 * 1024, 200_000))).toThrow(/Zip64 record/);
  });

  it("finds the Zip64 record behind the longest comment a zip can have", () => {
    const plain = makeZip([{ name: "Fern.md", data: "# Fern\n", stored: true }]);
    const end = plain.subarray(plain.length - 22);
    const z64 = Buffer.alloc(56);
    z64.writeUInt32LE(0x06064b50, 0);
    z64.writeBigUInt64LE(44n, 4);
    z64.writeBigUInt64LE(1n, 24);
    z64.writeBigUInt64LE(1n, 32);
    z64.writeBigUInt64LE(BigInt(end.readUInt32LE(12)), 40);
    z64.writeBigUInt64LE(BigInt(end.readUInt32LE(16)), 48);
    const loc = Buffer.alloc(20);
    loc.writeUInt32LE(0x07064b50, 0);
    loc.writeBigUInt64LE(BigInt(plain.length - 22), 8);
    loc.writeUInt32LE(1, 16);
    const last = Buffer.from(end);
    last.writeUInt16LE(0xffff, 8);
    last.writeUInt16LE(0xffff, 10);
    last.writeUInt16LE(0xffff, 20);
    const file = join(dir, "z64.zip");
    const body = plain.subarray(0, plain.length - 22);
    writeFileSync(file, Buffer.concat([body, z64, loc, last, Buffer.alloc(0xffff, 0x20)]));
    const z = Zip.open(file, new Budget(1024 * 1024, 1000));
    expect(z.entries.map((e) => e.name)).toEqual(["Fern.md"]);
    z.close();
  });

  it("refuses an entry whose bytes are not the ones its checksum was made of, naming it", () => {
    const bytes = makeZip([
      { name: "Good.md", data: "Invoice: 200", stored: true },
      { name: "Damaged.md", data: "Invoice: 100", stored: true },
    ]);
    bytes[bytes.indexOf("Invoice: 100") + 9] = 0x39;
    const file = join(dir, "damaged.zip");
    writeFileSync(file, bytes);
    const z = Zip.open(file, new Budget(1024 * 1024, 1000));
    expect(z.read(z.entries[0] as never).toString()).toBe("Invoice: 200");
    expect(() => z.read(z.entries[1] as never)).toThrow(/Damaged\.md is damaged in the zip/);
    z.close();
  });

  it("stops a zip bomb at the budget, whatever size the zip claims", () => {
    const z = open(
      [{ name: "bomb.md", data: Buffer.alloc(5 * 1024 * 1024), claim: 10 }],
      new Budget(1024 * 1024, 10),
    );
    expect(() => z.read(z.entries[0] as never)).toThrow(/larger than Pompom takes in/);
    z.close();
  });

  it("keeps one budget across entries, and refuses too many entries", () => {
    const budget = new Budget(150, 1000);
    const z = open(
      [
        { name: "a.md", data: "x".repeat(100) },
        { name: "b.md", data: "x".repeat(100) },
      ],
      budget,
    );
    z.read(z.entries[0] as never);
    expect(() => z.read(z.entries[1] as never)).toThrow(/larger/);
    z.close();
    expect(() => open([{ name: "a" }, { name: "b" }], new Budget(100, 1))).toThrow(/too many/);
  });

  it("reads a name without the UTF-8 flag as UTF-8 when it is, and lists one that is not", () => {
    const z = open([
      { name: Buffer.from("日记.md", "utf8"), utf8Flag: false, data: "x" },
      { name: Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x2e, 0x6d, 0x64]), utf8Flag: false, data: "x" },
    ]);
    expect(z.entries[0]?.name).toBe("日记.md");
    expect(z.oddNames).toEqual(["café.md"]);
    z.close();
  });

  it("refuses what is not a zip, or one whose directory points outside it", () => {
    const file = join(dir, "no.zip");
    writeFileSync(file, "not a zip at all");
    expect(() => Zip.open(file, new Budget(100, 100))).toThrow(/not a zip/);
    const good = makeZip([{ name: "a.md", data: "x" }]);
    good.writeUInt32LE(0xfffff, good.length - 6);
    writeFileSync(file, good);
    expect(() => Zip.open(file, new Budget(100, 100))).toThrow(/out of bounds/);
  });
});
