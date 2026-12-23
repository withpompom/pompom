import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, migrateApply } from "../commands/migrate-commands.ts";
import { parseNote } from "../markdown/parse.ts";
import { appleHtml } from "./apple-notes-html.ts";
import { convertHtml } from "./document-html.ts";
import { readXml } from "./document-xml.ts";
import { readDocument } from "./documents.ts";
import { readEvernote } from "./evernote.ts";
import { readKeep } from "./keep.ts";
import { keepHtml } from "./keep-html.ts";
import { makeZip } from "./make-zip.ts";
import { readMarkdown } from "./markdown.ts";
import { compileFormat } from "./moment.ts";
import { planObsidian } from "./plan.ts";
import { LIMITS } from "./source.ts";
import { Budget, ENTRY_LIMIT, Zip } from "./zip.ts";

const originalLimits = { ...LIMITS };
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-import-shared-"));
});
afterEach(() => {
  Object.assign(LIMITS, originalLimits);
  rmSync(dir, { recursive: true, force: true });
});
const fixtures = join(import.meta.dirname, "../../../../fixtures/migrate");

describe("shared importer policy", () => {
  it.each(["obsidian", "notion", "markdown", "evernote", "keep", "apple-notes", "document"])(
    "accepts %s in both report and apply",
    (from) => {
      expect(migrate.input.safeParse({ from, path: "export" }).success).toBe(true);
      expect(migrateApply.input.safeParse({ from, path: "export", token: "report" }).success).toBe(
        true,
      );
    },
  );

  it.each([
    ["evernote", () => readEvernote(join(fixtures, "evernote/Projects.enex"))],
    ["keep", () => readKeep(join(fixtures, "keep"))],
    ["document", () => readDocument(join(fixtures, "documents/page.html"))],
  ] as const)("writes the canonical %s source with its origin separate", (kind, open) => {
    const source = open();
    try {
      const file = source.listing.files.find((f) => f.path.endsWith(".md"));
      expect(file).toBeDefined();
      if (!file) throw new Error("No converted note");
      expect(parseNote(file.path, source.read(file).toString()).properties.source).toBe(kind);
      expect(source.origin.get(file.path)).toBeTruthy();
    } finally {
      source.close();
    }
  });

  it.each([
    [
      "Apple Notes",
      (html: string) =>
        appleHtml(
          html,
          false,
          () => "",
          () => {},
        ),
    ],
    ["Keep", (html: string) => keepHtml(html, () => "")],
    ["documents", (html: string) => convertHtml(html, () => null)],
  ] as const)("bounds padded table expansion for %s", (_kind, convert) => {
    const html = `<table><tr>${"<td>x</td>".repeat(300)}</tr>${"<tr><td>x</td></tr>".repeat(400)}</table>`;
    expect(() => convert(html)).toThrow(/too many cells/);
  });

  it("uses the shared note cap before reading Markdown", () => {
    Object.assign(LIMITS, { note: 32 });
    const source = readMarkdown(join(fixtures, "markdown"));
    try {
      expect(source.refused.some((w) => w.path === "Welcome.md" && /large/.test(w.why))).toBe(true);
      expect(source.listing.files.some((f) => f.path === "Welcome.md")).toBe(false);
    } finally {
      source.close();
    }
  });

  it("uses the per-note ENEX and document-part caps", () => {
    Object.assign(LIMITS, { input: 32 });
    expect(() => readEvernote(join(fixtures, "evernote/Projects.enex"))).toThrow(/large/);
    LIMITS.part = 32;
    expect(() => readDocument(join(fixtures, "documents/page.html"))).toThrow(/large|over/);
  });

  it("keeps planned names and rewritten text available until close", () => {
    const source = readMarkdown(join(fixtures, "markdown"));
    try {
      const plan = planObsidian({
        listing: source.listing,
        read: source.read,
        label: "Markdown folder",
        choices: {},
        settings: { dailyFolder: "", daily: compileFormat("[none]"), read: [] },
        vault: { files: [], notes: [], read: () => null, linkSources: () => [] },
      });
      expect(plan.files.length).toBeGreaterThan(0);
      plan.close?.();
    } finally {
      source.close();
    }
  });

  it("counts generated document files against the shared file cap", () => {
    LIMITS.files = 1;
    expect(() => readDocument(join(fixtures, "documents/page.html"))).toThrow(/too many/);
  });

  it.each(["bare & text", "&unknown;", "&#0;"])("refuses invalid XML text %s", (text) => {
    expect(() => readXml(`<root>${text}</root>`)).toThrow();
  });

  it("applies depth and duplicate-name checks in the shared zip reader", () => {
    const zip = Zip.fromBytes(
      makeZip([
        { name: `${"folder/".repeat(65)}note.md`, data: "words" },
        { name: "é.md", data: "first" },
        { name: "e\u0301.md", data: "second" },
      ]),
      new Budget(1024, 10),
    );
    try {
      expect(zip.entries[0]?.refused).toBe("name");
      expect(zip.entries[2]?.refused).toBe("duplicate");
    } finally {
      zip.close();
    }
  });

  it("bounds padded Word table expansion", () => {
    const cell = "<w:tc><w:p><w:r><w:t>x</w:t></w:r></w:p></w:tc>";
    const table = `<w:tbl><w:tr>${cell.repeat(300)}</w:tr>${`<w:tr>${cell}</w:tr>`.repeat(400)}</w:tbl>`;
    const path = join(dir, "table.docx");
    writeFileSync(
      path,
      makeZip([
        { name: "word/document.xml", data: `<w:document><w:body>${table}</w:body></w:document>` },
      ]),
    );
    expect(() => readDocument(path)).toThrow(/too many cells/);
  });

  it("caps compressed zip bytes before reading them", () => {
    const zip = Zip.fromBytes(
      makeZip([{ name: "note.md", data: "x".repeat(64), stored: true, claim: 1 }]),
      new Budget(1024, 10),
    );
    try {
      (zip.entries[0] as never as { compressed: number }).compressed = ENTRY_LIMIT + 1;
      expect(() => zip.read(zip.entries[0] as never)).toThrow(/too large/);
    } finally {
      zip.close();
    }
  });

  it("refuses a selected Keep folder symlink", () => {
    const path = join(dir, "linked-export");
    symlinkSync(join(fixtures, "keep"), path);
    expect(() => readKeep(path)).toThrow(/link/);
  });

  it("refuses a selected zip symlink before opening it", () => {
    // Zip.open also protects callers that do not have a folder listing.
    const path = join(dir, "export.zip");
    writeFileSync(path, makeZip([{ name: "a.md", data: "words" }]));
    return import("node:fs").then(({ symlinkSync }) => {
      const link = join(dir, "link.zip");
      symlinkSync(path, link);
      expect(() => Zip.open(link, new Budget(1024, 10))).toThrow();
    });
  });
});
