import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readAppleNotes } from "./apple-notes.ts";
import { readDocument } from "./documents.ts";
import { readEvernote } from "./evernote.ts";
import { readKeep } from "./keep.ts";
import { makeZip } from "./make-zip.ts";
import { readMarkdown } from "./markdown.ts";
import { compileFormat } from "./moment.ts";
import { readNotion } from "./notion.ts";
import { planObsidian } from "./plan.ts";
import { LIMITS } from "./source.ts";
import { Budget, Zip } from "./zip.ts";

const dirs: string[] = [];
const original = { ...LIMITS };
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "pompom-streaming-"));
  dirs.push(dir);
  return dir;
};
// Each test's scratch folders go in a temporary folder of its own, so other test files running
// at the same time never look like this test's.
let ownTmp: string | undefined;
const outerTmp = process.env.TMPDIR;
beforeEach(() => {
  ownTmp = mkdtempSync(join(tmpdir(), "pompom-streaming-tmp-"));
  process.env.TMPDIR = ownTmp;
});
afterEach(() => {
  // An unset TMPDIR is put back unset: assigning undefined would make it the word "undefined" (Codex).
  if (outerTmp === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = outerTmp;
  if (ownTmp) rmSync(ownTmp, { recursive: true, force: true });
  Object.assign(LIMITS, original);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const fixtures = join(import.meta.dirname, "../../../../fixtures/migrate");

const scratch = () => readdirSync(tmpdir()).filter((name) => name.startsWith("pompom-import-"));

describe("streaming imports", () => {
  it.each([
    ["markdown", () => readMarkdown(join(fixtures, "markdown"))],
    ["evernote", () => readEvernote(join(fixtures, "evernote"))],
    ["keep", () => readKeep(join(fixtures, "keep"))],
    [
      "apple-notes",
      () => {
        const dir = temp();
        writeFileSync(join(dir, "Note.md"), "Words from Apple Notes");
        return readAppleNotes(dir);
      },
    ],
    ["document", () => readDocument(join(fixtures, "documents/page.html"))],
  ] as const)("keeps %s output on scratch disk without an aggregate byte cap", (_kind, open) => {
    const before = new Set(scratch());
    LIMITS.bytes = 1;
    const source = open();
    const created = scratch().filter((name) => !before.has(name));
    try {
      expect(created.length).toBeGreaterThan(0);
      expect(source.listing.files.length).toBeGreaterThan(0);
      for (const f of source.listing.files) expect(source.read(f).length).toBe(f.size);
    } finally {
      source.close();
    }
    for (const name of created) expect(existsSync(join(tmpdir(), name))).toBe(false);
  });

  it("keeps Notion conversion on scratch disk", () => {
    const dir = temp();
    writeFileSync(
      join(dir, "export.zip"),
      makeZip([{ name: "Note.md", data: "# Note\n\nWords from Notion\n" }]),
    );
    const before = new Set(scratch());
    const source = readNotion(dir);
    const created = scratch().filter((name) => !before.has(name));
    try {
      expect(created.length).toBeGreaterThan(0);
      expect(source.listing.files).toHaveLength(1);
      expect(source.read(source.listing.files[0] as never).toString()).toContain(
        "Words from Notion",
      );
    } finally {
      source.close();
    }
    for (const name of created) expect(existsSync(join(tmpdir(), name))).toBe(false);
  });

  it("plans rewritten notes on scratch disk and removes them on close", () => {
    const source = readMarkdown(join(fixtures, "markdown"));
    try {
      const before = new Set(scratch());
      const plan = planObsidian({
        listing: source.listing,
        read: source.read,
        label: "Markdown folder",
        choices: {},
        settings: { dailyFolder: "", daily: compileFormat("[none]"), read: [] },
        vault: { files: ["pages/Existing.md"], notes: [], read: () => null, linkSources: () => [] },
      });
      const created = scratch().filter((name) => !before.has(name));
      try {
        expect(plan.report.counts.notes).toBeGreaterThan(0);
        expect(plan.files.some((f) => f.text !== undefined)).toBe(true);
        expect(created.length).toBeGreaterThan(0);
      } finally {
        plan.close?.();
      }
      for (const name of created) expect(existsSync(join(tmpdir(), name))).toBe(false);
    } finally {
      source.close();
    }
  });

  it.each([true, false])("keeps zip's large attachment default (stored: %s)", (stored) => {
    const bytes = Buffer.alloc(64 * 1024 ** 2 + 1, 97);
    const zip = Zip.fromBytes(
      makeZip([{ name: "video.mp4", data: bytes, stored }]),
      new Budget(Infinity, 10),
    );
    try {
      expect(zip.read(zip.entries[0] as never).equals(bytes)).toBe(true);
      expect(() => zip.read(zip.entries[0] as never, 1024)).toThrow(/too large/);
    } finally {
      zip.close();
    }
  });

  it.each(["evernote", "keep"])(
    "imports hundreds of %s notes with bounded memory",
    (kind) => {
      const dir = temp();
      const path = kind === "evernote" ? join(dir, "Notebook.enex") : join(dir, "Keep");
      // 300 notes of 256 KB: an export of 75 MB, past what may be kept (48 MB) and the 64 MB the
      // check asks for. At 512 KB (150 MB) the Evernote read took 94 s at the median on the Linux
      // runner and passed 120 s in 25 runs, the reader killed (Stream C, 20 November 2026).
      const body = "x".repeat(256 * 1024);
      if (kind === "evernote") writeFileSync(path, "<en-export>");
      else mkdirSync(path);
      for (let i = 0; i < 300; i++) {
        if (kind === "evernote")
          appendFileSync(
            path,
            `<note><title>Note ${i}</title><content><![CDATA[<en-note><p>${body}</p></en-note>]]></content></note>`,
          );
        else
          writeFileSync(
            join(path, `${i}.json`),
            JSON.stringify({ title: `Note ${i}`, textContent: body }),
          );
      }
      if (kind === "evernote") {
        appendFileSync(path, "</en-export>");
        expect(statSync(path).size).toBeGreaterThan(64 * 1024 ** 2);
      }
      const module = pathToFileURL(join(import.meta.dirname, `${kind}.ts`)).href;
      const script = join(dir, "memory.mjs");
      writeFileSync(
        script,
        `import { ${kind === "evernote" ? "readEvernote" : "readKeep"} as open } from ${JSON.stringify(module)};
      global.gc(); const before = process.memoryUsage();
      const source = open(${JSON.stringify(path)});
      const { planObsidian } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, "plan.ts")).href)});
      const { compileFormat } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, "moment.ts")).href)});
      const plan = planObsidian({ from: ${JSON.stringify(kind)}, listing: source.listing, read: source.read,
        label: 'Generated export', choices: {}, settings: { dailyFolder: '', daily: compileFormat('[none]'), read: [] },
        vault: { files: [], notes: [], read: () => null, linkSources: () => [] } });
      if (plan.files.length !== 300) throw new Error('Missing planned notes');
      global.gc(); const after = process.memoryUsage();
      if (source.listing.files.length !== 300) throw new Error('Missing notes');
      for (const file of source.listing.files) if (source.read(file).length !== file.size) throw new Error('Missing bytes');
      plan.close(); source.close();
      console.log(JSON.stringify({ retained: after.heapUsed + after.arrayBuffers - before.heapUsed - before.arrayBuffers }));`,
      );
      const result = spawnSync(
        process.execPath,
        [
          "--expose-gc",
          "--max-old-space-size=128",
          "--import",
          "tsx",
          "--conditions=source",
          script,
        ],
        { encoding: "utf8", timeout: 180_000 },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout).retained).toBeLessThan(48 * 1024 ** 2);
    },
    210_000,
  );
});
