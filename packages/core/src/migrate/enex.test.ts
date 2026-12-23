import { createHash } from "node:crypto";
import {
  appendFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { enexNotes } from "./enex.ts";
import { readEvernote } from "./evernote.ts";
import { jsonRecords } from "./json.ts";
import { LIMITS } from "./limits.ts";
import { makeZip } from "./make-zip.ts";
import { Spool } from "./spool.ts";
import { field } from "./xml.ts";
import { Budget, Zip } from "./zip.ts";

const dirs: string[] = [];
const original = { ...LIMITS };
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "pompom-records-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  Object.assign(LIMITS, original);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function* chunks(text: string, size: number) {
  const bytes = Buffer.from(text);
  for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
}
const note = (body: string) =>
  `<note><title>中文</title><content><![CDATA[<en-note>${body}</en-note>]]></content></note>`;

describe("streamed export records", () => {
  it.each([1, 7, 64 * 1024])(
    "keeps UTF-8, comments, CDATA and resource boundaries with %s-byte chunks",
    (size) => {
      const spool = new Spool();
      try {
        const xml = `<?xml version="1.0"?><!DOCTYPE en-export SYSTEM "https://example.invalid/never"><en-export notebook="中文"><!-- <note>ignored</note> -->${note("&lt;/note&gt; 中文")}<note><resource><data encoding="base64"> aG\nk= </data></resource></note></en-export>`;
        const notes = [...enexNotes(chunks(xml, size), spool)];
        expect(notes).toHaveLength(2);
        expect(notes[0]?.attrs.notebook).toBe("中文");
        expect(field(notes[0]?.xml as never, "content")).toContain("&lt;/note&gt; 中文");
        expect(spool.get("POMPOMRESOURCE0")?.toString()).toBe("hi");
      } finally {
        spool.close();
      }
    },
  );

  it.each([
    "<en-export><note></note></en-export><en-export><note/></en-export>",
    "<en-export><note></note>not XML & text<note/></en-export>",
    "<en-export><note><title>broken</note></en-export>",
    "<en-export><note><content><![CDATA[unfinished",
    '<!DOCTYPE en-export [<!ENTITY x "bad">]><en-export><note/></en-export>',
  ])("refuses malformed outer XML even between notes: %s", (xml) => {
    const spool = new Spool();
    try {
      expect(() => [...enexNotes(chunks(xml, 7), spool)]).toThrow();
    } finally {
      spool.close();
    }
  });

  it("renews XML budgets per note, while keeping the per-note bound", () => {
    const path = join(temp(), "Notebook.enex");
    writeFileSync(path, `<en-export>${note("Words").repeat(20)}</en-export>`);
    LIMITS.nodes = 12;
    const source = readEvernote(path);
    try {
      expect(source.listing.files).toHaveLength(20);
    } finally {
      source.close();
    }
    LIMITS.nodes = 5;
    expect(() => readEvernote(path)).toThrow(/many/);
  });

  it("decodes an attachment over 64 MiB without treating it as note XML", () => {
    const path = join(temp(), "Notebook.enex");
    const block = Buffer.alloc(3 * 64 * 1024, 97);
    const hash = createHash("md5");
    writeFileSync(path, '<en-export><note><title>Video</title><resource><data encoding="base64">');
    for (let i = 0; i < 350; i++) {
      appendFileSync(path, block.toString("base64"));
      hash.update(block);
    }
    appendFileSync(path, "</data><mime>video/mp4</mime></resource></note></en-export>");
    LIMITS.input = 1024;
    const source = readEvernote(path);
    try {
      const file = source.listing.files.find((f) => !f.path.endsWith(".md"));
      expect(file?.size).toBe(350 * block.length);
      expect(
        createHash("md5")
          .update(source.read(file as never))
          .digest("hex"),
      ).toBe(hash.digest("hex"));
    } finally {
      source.close();
    }
  });

  it.each([true, false])(
    "streams zip entries with actual budgets and cleanup (stored: %s)",
    (stored) => {
      const dir = temp();
      const zip = Zip.fromBytes(
        makeZip([{ name: "Notebook.enex", data: "words".repeat(1000), stored, claim: 1 }]),
        new Budget(100, 10),
      );
      const path = join(dir, "output");
      try {
        expect(() => zip.extract(zip.entries[0] as never, path)).toThrow();
        expect(readdirSync(dir)).toEqual([]);
      } finally {
        zip.close();
      }
    },
  );

  it.each(["output"])("keeps an existing extraction file untouched: %s", (existing) => {
    const dir = temp();
    const path = join(dir, "output");
    writeFileSync(join(dir, existing), "Existing bytes");
    const zip = Zip.fromBytes(makeZip([{ name: "note", data: "words" }]), new Budget(100, 10));
    try {
      expect(() => zip.extract(zip.entries[0] as never, path)).toThrow();
      expect(readFileSync(join(dir, existing), "utf8")).toBe("Existing bytes");
      expect(readdirSync(dir)).toEqual([existing]);
    } finally {
      zip.close();
    }
  });

  it("cleans scratch files when an archive ends during the compressed read", () => {
    const dir = temp();
    const zip = Zip.fromBytes(makeZip([{ name: "note", data: "words" }]), new Budget(100, 10));
    try {
      const entry = zip.entries[0];
      if (!entry) throw new Error("Missing entry");
      entry.compressed = 1_000_000;
      expect(() => zip.extract(entry, join(dir, "output"))).toThrow();
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      zip.close();
    }
  });

  it("preserves a byte-order-mark character inside a JSON string across chunks", () => {
    const json = JSON.stringify({
      notes: { a: { html: "Before \uFEFF after" } },
      folders: {},
      accounts: {},
    });
    expect([...jsonRecords(chunks(json, 1))][0]?.value).toEqual({ html: "Before \uFEFF after" });
  });

  it("closes a JSON source on malformed records and early iterator return", () => {
    for (const text of [
      '{"notes":{"a":{broken',
      '{"notes":{"a":{},"b":{}},"accounts":{},"folders":{}}',
    ]) {
      let closed = false;
      function* input() {
        try {
          yield* chunks(text, 7);
        } finally {
          closed = true;
        }
      }
      const records = jsonRecords(input());
      try {
        records.next();
      } catch {}
      records.return();
      expect(closed).toBe(true);
    }
  });

  it("bounds individual JSON records", () => {
    const json = JSON.stringify({ notes: { a: { html: "Words" } }, folders: {}, accounts: {} });
    LIMITS.input = 5;
    expect(() => [...jsonRecords(chunks(json, 7))]).toThrow(/large/);
    LIMITS.input = original.input;
    LIMITS.depth = 1;
    expect(() => [
      ...jsonRecords(
        chunks(JSON.stringify({ notes: { a: { nested: {} } }, folders: {}, accounts: {} }), 7),
      ),
    ]).toThrow(/nesting/);
  });

  it.each([1, 7, 1024])("reads JSON records in any section order with %s-byte chunks", (size) => {
    const json = JSON.stringify({
      notes: { a: { html: '中文 \\" } ][ ,', nested: [1, true, null] } },
      accounts: {},
      folders: { folder: { name: "Notes" } },
    });
    const records = [...jsonRecords(chunks(json, size))];
    expect(records).toHaveLength(2);
    expect(records[0]?.value).toEqual(JSON.parse(json).notes.a);
    expect(records[1]?.key).toBe("folder");
  });

  it.each([
    '{"notes":[],"folders":{},"accounts":{}}',
    '{"notes":{"a":{}},"folders":{}}',
    '{"notes":{},"folders":{},"accounts":{}} garbage',
    '{"notes":{"a":{"html":"unfinished',
    '{"notes":{},"notes":{},"folders":{},"accounts":{}}',
    '{"notes":{"a":{},},"folders":{},"accounts":{}}',
  ])("refuses malformed JSON records: %s", (json) => {
    expect(() => [...jsonRecords(chunks(json, 7))]).toThrow();
  });
});
