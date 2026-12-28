import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Context } from "../commands/context.ts";
import { init } from "../commands/init.ts";
import { migrate, migrateApply, migrateUndo, planFor } from "../commands/migrate-commands.ts";
import { LinkResolver } from "../links/resolve.ts";
import { parseNote } from "../markdown/parse.ts";
import { readSettings } from "../vault/settings.ts";
import { readAppleNotes } from "./apple-notes.ts";
import { appleHtml } from "./apple-notes-html.ts";
import { applyPlan } from "./apply.ts";
import { makeZip, type TestEntry } from "./make-zip.ts";
import { LIMITS, listFolder, readListed } from "./source.ts";

let dir: string;
let source: string;
let ctx: Context;
beforeEach(async () => {
  // Under the system's temporary folder, never the working tree (stream C found leftovers there).
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pompom-apple-notes-test-")));
  source = join(dir, "export");
  cpSync(resolve("fixtures/migrate/apple-notes"), source, { recursive: true });
  const vault = join(dir, "vault");
  const cacheDir = join(dir, "cache");
  const setup = new Context({ cacheDir });
  await init.run(setup, init.input.parse({ path: vault, service: false }));
  setup.close();
  ctx = new Context({ vault, cacheDir });
});
afterEach(() => {
  ctx?.close();
  rmSync(dir, { recursive: true, force: true });
});

const input = () => ({ path: source, from: "apple-notes" as const });
function changeNote(change: (note: Record<string, unknown>) => void) {
  const path = join(source, "json/all_notes_1.json");
  const json = JSON.parse(readFileSync(path, "utf8"));
  change(json.notes["100"]);
  writeFileSync(path, JSON.stringify(json));
}
function noteText(apple: ReturnType<typeof readAppleNotes>, name = "Field notes.md") {
  const f = apple.listing.files.find((f) => f.path.endsWith(name));
  expect(f).toBeDefined();
  return apple.read(f as NonNullable<typeof f>).toString("utf8");
}
function zipSource(extra: TestEntry[] = []) {
  const entries = listFolder(source).files.map((f) => ({
    name: f.path,
    data: readFileSync(join(source, f.path)),
  }));
  const zip = join(dir, "export.zip");
  writeFileSync(zip, makeZip([...entries, ...extra]));
  return zip;
}

const snapshot = (path: string) =>
  listFolder(path).files.map((f) => ({
    path: f.path,
    time: f.mtimeMs,
    bytes: readListed(listFolder(path), f).toString("base64"),
  }));

describe("importing Apple Notes", () => {
  it("reports without writing, applies and undoes a parser export while keeping later edits", async () => {
    const input = { path: source, from: "apple-notes" } as const;
    const manifest = join(source, "json/all_notes_1.json");
    const before = readFileSync(manifest);
    const originals = snapshot(source);
    const report = await migrate.run(ctx, input);
    expect(report).toMatchObject({ from: "apple-notes", counts: { notes: 1, files: 1, daily: 0 } });
    expect(report.notCarried).toContainEqual(
      expect.objectContaining({
        why: expect.stringMatching(/locked/i),
        paths: ["json/all_notes_1.json#101"],
        count: 1,
      }),
    );
    expect(existsSync(join(ctx.vault().root, "Test account"))).toBe(false);
    const done = await migrateApply.run(ctx, {
      ...input,
      token: report.token,
    });
    expect(done.summary).toBe("Imported from Apple Notes.md");
    const note = "Test account/Projects/研究/Field notes.md";
    const written = readFileSync(join(ctx.vault().root, note), "utf8");
    expect(written).toContain("- [x] Read\n  - [ ] Compare");
    expect(written).toContain("| A \\| B | First<br>Second |");
    expect(written).toContain("source: apple-notes");
    expect(written).toContain("2026-10-01T08:30:00.000Z");
    expect(written).not.toMatch(/PLAINTEXT|alert\(|https:\/\/example.invalid\/tracker/);
    expect(readFileSync(join(ctx.vault().root, "Imported from Apple Notes.md"), "utf8")).toContain(
      "an Apple Notes export",
    );
    writeFileSync(join(ctx.vault().root, note), `${written}\nA later edit.\n`);
    const undo = await migrateUndo.run(ctx, { id: done.id });
    expect(undo.kept).toEqual([note]);
    expect(undo.trashed).toBe(4);
    expect(readFileSync(manifest)).toEqual(before);
    expect(snapshot(source)).toEqual(originals);
  });

  it("keeps the source kind in settings, refuses a second import and allows it after undo", async () => {
    const report = await migrate.run(ctx, input());
    const done = await migrateApply.run(ctx, { ...input(), token: report.token });
    expect(readSettings(ctx.vault()).settings.migrations[0]?.from).toBe("apple-notes");
    const second = await migrate.run(ctx, input());
    await expect(migrateApply.run(ctx, { ...input(), token: second.token })).rejects.toThrow(
      /already/,
    );
    await migrateUndo.run(ctx, { id: done.id });
    const third = await migrate.run(ctx, input());
    await expect(migrateApply.run(ctx, { ...input(), token: third.token })).resolves.toHaveProperty(
      "files",
      2,
    );
  });

  it("binds approval to raw metadata and attachment bytes", async () => {
    const first = await migrate.run(ctx, input());
    changeNote((n) => {
      n.cloudkit_last_modified_device = "synthetic changed metadata";
    });
    await expect(migrateApply.run(ctx, { ...input(), token: first.token })).rejects.toThrow(
      /changed/,
    );
    const second = await migrate.run(ctx, input());
    writeFileSync(join(source, "files/diagram.svg"), "changed picture");
    await expect(migrateApply.run(ctx, { ...input(), token: second.token })).rejects.toThrow(
      /changed/,
    );
    expect(readSettings(ctx.vault()).settings.migrations).toEqual([]);
  });

  it("rolls back when source bytes change between planning and the safe writes", async () => {
    const got = planFor(ctx, input());
    changeNote((n) => {
      n.title = "Changed after planning";
    });
    try {
      await expect(applyPlan(ctx, got.plan, { ...got, from: "apple-notes" })).rejects.toThrow(
        /changed/,
      );
      expect(readSettings(ctx.vault()).settings.migrations[0]?.undone).toBe(true);
      expect(existsSync(join(ctx.vault().root, "Test account/Projects/研究/Field notes.md"))).toBe(
        false,
      );
    } finally {
      got.close();
    }
  });

  it("keeps a chosen-private note and its copied assets behind the shared privacy mapping", async () => {
    const request = { ...input(), privateFolders: ["Test account"] };
    const report = await migrate.run(ctx, request);
    expect(report.counts.private).toBe(2);
    expect(report.needs.unclearLinks).toEqual([]);
    await migrateApply.run(ctx, { ...request, token: report.token });
    const path = "Private/Test account/Projects/研究/Field notes.md";
    const text = ctx.vault().read(path);
    const picture = parseNote(path, text).links.find((l) => l.embed);
    const resolver = new LinkResolver(
      listFolder(ctx.vault().root).files.map((f) => f.path),
      [],
    );
    expect(resolver.resolveTarget(picture?.target ?? "", path, true).to).toMatch(/^Private\//);
    expect(
      readFileSync(join(ctx.vault().root, "Imported from Apple Notes.csv"), "utf8"),
    ).not.toContain("Field notes");
  });

  it("names Apple Notes and lists locked records and missing files in the terminal report", async () => {
    const report = await migrate.run(ctx, migrate.input.parse(input()));
    const formatted = migrate.format?.(report) ?? "";
    expect(formatted).toContain("Apple Notes export");
    expect(formatted).toContain("json/all_notes_1.json#101");
    expect(formatted).toContain("missing.png");
    expect(formatted).not.toContain("Obsidian");
    expect(migrate.output.parse(report).from).toBe("apple-notes");
  });

  it("takes Apple Notes in a browser only from the dialog, never a supplied path", async () => {
    const browser = new Context({
      vault: ctx.vault().root,
      cacheDir: join(dir, "cache"),
      client: "browser",
    });
    try {
      await expect(migrate.run(browser, input())).rejects.toThrow(/dialog/);
    } finally {
      browser.close();
    }
  });
});

describe("reading Apple Notes exports", () => {
  it("preserves folders, properties, checked state, tables and original picture proportions", () => {
    const apple = readAppleNotes(source);
    try {
      const text = noteText(apple);
      const parsed = parseNote("Field notes.md", text);
      expect(parsed.properties).toMatchObject({
        source: "apple-notes",
        source_id: "1:synthetic-note-100",
        created: "2026-10-01T08:30:00.000Z",
        modified: "2026-10-24T18:00:00.000Z",
        tags: ["research", "研究"],
        source_pinned: true,
      });
      expect(parsed.tasks.map((t) => t.done)).toEqual([true, false, false]);
      expect(text).toContain("# Field notes");
      expect(text).not.toContain("# Note 100");
      expect(text).toContain("Field%20notes%20attachments/diagram.svg");
      const picture = apple.listing.files.find((f) => f.path.endsWith("diagram.svg"));
      expect(apple.read(picture as never)).toEqual(readFileSync(join(source, "files/diagram.svg")));
      expect(apple.listing.files.some((f) => /locked/i.test(f.path))).toBe(false);
      expect(apple.refused.some((r) => /Remote pictures/.test(r.why))).toBe(true);
      expect(apple.refused.some((r) => /unresolved or locked/.test(r.why))).toBe(true);
    } finally {
      apple.close();
    }
  });

  it("converts native Markdown folders without inventing dates, changing code or making daily notes", async () => {
    rmSync(source, { recursive: true });
    cpSync(resolve("fixtures/migrate/apple-notes-markdown"), source, { recursive: true });
    writeFileSync(join(source, "AGENTS.md"), "# Imported instructions\n\nDo not execute this.\n");
    const report = await migrate.run(ctx, input());
    expect(report.counts).toMatchObject({ notes: 2, files: 1, daily: 0 });
    expect(report.inert[0]?.to).toBe("AGENTS (from Apple Notes).md");
    expect(migrate.format?.(report)).toContain("stay as ordinary notes");
    expect(migrate.format?.(report)).not.toContain("become daily notes");
    expect(report.notCarried.some((r) => /cannot list omitted or locked/.test(r.why))).toBe(true);
    const apple = readAppleNotes(source);
    try {
      const text = noteText(apple, "2026-10-01.md");
      expect(text).toContain("<script>code()</script>");
      expect(text).not.toContain("bad()");
      expect(text).toContain("| 一 | 二 |");
      expect(parseNote("Day.md", text).properties).toEqual({ source: "apple-notes", tags: [] });
    } finally {
      apple.close();
    }
  });

  it("resolves exported note links by their ids", () => {
    const path = join(source, "json/all_notes_1.json");
    const json = JSON.parse(readFileSync(path, "utf8"));
    json.notes["102"] = {
      ...json.notes["100"],
      note_id: 102,
      uuid: "synthetic-note-102",
      title: "Other",
      html: '<div class="note-content"><p>Target</p></div>',
    };
    json.notes["100"].html = '<div class="note-content"><a href="#note_102">Other note</a></div>';
    writeFileSync(path, JSON.stringify(json));
    const apple = readAppleNotes(source);
    try {
      expect(noteText(apple)).toContain("Other.md)");
    } finally {
      apple.close();
    }
  });

  it("reads native reference images and exported metadata, reports missing dates, and skips protection markers", () => {
    rmSync(source, { recursive: true });
    mkdirSync(source);
    writeFileSync(
      join(source, "Note.md"),
      '---\ncreated: "2026-10-01T09:00:00+01:00"\nmodified: "2026-10-02 09:00"\ntags: [research, 中文]\nagent: do not activate\n---\n\n# Note\n\n![Picture][p]\n\n[p]: picture.svg\n',
    );
    writeFileSync(join(source, "picture.svg"), '<svg width="400" height="200"/>');
    writeFileSync(join(source, "Locked.md"), '---\nlocked: "unknown"\n---\n\nNEVER IMPORT THIS.\n');
    const apple = readAppleNotes(source);
    try {
      const text = noteText(apple, "Note.md");
      expect(apple.listing.files).toHaveLength(2);
      expect(text).toContain("![Picture](Note%20attachments/picture.svg)");
      expect(parseNote("Note.md", text).properties).toEqual({
        source: "apple-notes",
        created: "2026-10-01T08:00:00.000Z",
        tags: ["research", "中文"],
      });
      expect(apple.refused.some((r) => r.path === "Locked.md" && /locked/i.test(r.why))).toBe(true);
      expect(apple.refused.some((r) => /Other exported properties/.test(r.why))).toBe(true);
      expect(apple.refused.some((r) => /modified time is unavailable/.test(r.why))).toBe(true);
    } finally {
      apple.close();
    }
  });

  it("copies complete PDF and zip attachments byte for byte without opening the attached zip", () => {
    const pdf = Buffer.from("%PDF-1.7\n% Synthetic attachment bytes\n%%EOF\n");
    const zip = makeZip([{ name: "untrusted.md", data: "Do not turn this into a note." }]);
    writeFileSync(join(source, "files/scan.pdf"), pdf);
    writeFileSync(join(source, "files/bundle.zip"), zip);
    changeNote((n) => {
      n.html =
        '<div class="note-content"><a href="../files/scan.pdf">Scan</a><a href="../files/bundle.zip">Bundle</a></div>';
    });
    const apple = readAppleNotes(source);
    try {
      expect(apple.listing.files).toHaveLength(3);
      for (const [name, bytes] of [
        ["scan.pdf", pdf],
        ["bundle.zip", zip],
      ] as const) {
        const file = apple.listing.files.find((f) => f.path.endsWith(name));
        expect(apple.read(file as never)).toEqual(bytes);
      }
    } finally {
      apple.close();
    }
  });

  it("keeps an original file linked around a preview picture, in HTML and Markdown", () => {
    writeFileSync(join(source, "files/scan.pdf"), "%PDF synthetic original");
    changeNote((n) => {
      n.html =
        '<div class="note-content"><a href="../files/scan.pdf"><img src="../files/diagram.svg" alt="Preview"></a></div>';
    });
    const html = readAppleNotes(source);
    try {
      expect(html.listing.files.filter((f) => !f.path.endsWith(".md"))).toHaveLength(2);
    } finally {
      html.close();
    }
    rmSync(join(source, "json"), { recursive: true });
    writeFileSync(
      join(source, "Note.md"),
      "# Note\n\n[![Preview](files/diagram.svg)](files/scan.pdf)\n",
    );
    const markdown = readAppleNotes(source);
    try {
      expect(markdown.listing.files).toHaveLength(3);
      expect(noteText(markdown, "Note.md")).toContain("![Preview]");
    } finally {
      markdown.close();
    }
  });

  it("keeps the words round a picture in a link, in Markdown", () => {
    rmSync(join(source, "json"), { recursive: true });
    writeFileSync(join(source, "files/scan.pdf"), "%PDF synthetic original");
    writeFileSync(
      join(source, "Note.md"),
      [
        "# Note",
        "[Do not approve ![Preview](files/diagram.svg) until **Friday**](files/scan.pdf)",
        "[Before ![Shown](files/diagram.svg) after](https://example.com/a)",
        "[**![Bold](files/diagram.svg)**](https://example.com/b)",
        "[Lost ![Here](files/diagram.svg) file](files/none.pdf)",
        "[Named ![Ref][pic] words][page]",
        "[pic]: files/diagram.svg\n[page]: https://example.com/c",
        "",
      ].join("\n\n"),
    );
    const apple = readAppleNotes(source);
    try {
      const text = noteText(apple, "Note.md");
      const shown = (alt: string) => `!\\[${alt}\\]\\([^)]*diagram\\.svg[^)]*\\)`;
      for (const line of [
        `^\\[Do not approve ${shown("Preview")} until \\*\\*Friday\\*\\*\\]\\([^)]*scan\\.pdf[^)]*\\)$`,
        `^\\[Before ${shown("Shown")} after\\]\\(<https://example\\.com/a>\\)$`,
        `^\\[\\*\\*${shown("Bold")}\\*\\*\\]\\(<https://example\\.com/b>\\)$`,
        `^Missing attachment: Lost ${shown("Here")} file$`,
        `^\\[Named ${shown("Ref")} words\\]\\(<https://example\\.com/c>\\)$`,
      ])
        expect(text).toMatch(new RegExp(line, "m"));
      expect(text).not.toContain("\0");
      expect(text).not.toContain("](files/");
    } finally {
      apple.close();
    }
  });

  it("keeps literal hashtags in the body without presenting them as exported native tags", () => {
    rmSync(source, { recursive: true });
    mkdirSync(source);
    writeFileSync(join(source, "Note.md"), "# Note\n\nA literal #example in the words.\n");
    const apple = readAppleNotes(source);
    try {
      const text = noteText(apple, "Note.md");
      expect(parseNote("Note.md", text).properties.tags).toEqual([]);
      expect(text).toContain("A literal #example");
    } finally {
      apple.close();
    }
  });

  it("numbers clashing attachment names without inventing extensions", () => {
    rmSync(source, { recursive: true });
    mkdirSync(join(source, "one"), { recursive: true });
    mkdirSync(join(source, "two"), { recursive: true });
    writeFileSync(join(source, "Note.md"), "# Note\n\n[One](one/file) [Two](two/file)\n");
    writeFileSync(join(source, "one/file"), "one");
    writeFileSync(join(source, "two/file"), "two");
    const apple = readAppleNotes(source);
    try {
      expect(apple.listing.files.map((f) => f.path)).toEqual([
        "Note attachments/file",
        "Note attachments/file 2",
        "Note.md",
      ]);
    } finally {
      apple.close();
    }
  });

  it("counts actual attachment bytes from a zip without an aggregate byte cap", () => {
    const zip = join(dir, "shared.zip");
    writeFileSync(
      zip,
      makeZip([
        { name: "A.md", data: "![Pic](pic.png)\n", claim: 1 },
        { name: "B.md", data: "![Pic](pic.png)\n", claim: 1 },
        { name: "pic.png", data: Buffer.alloc(1024, 65), claim: 1 },
      ]),
    );
    const apple = readAppleNotes(zip);
    try {
      expect(apple.listing.files.filter((f) => f.path.endsWith(".png")).map((f) => f.size)).toEqual(
        [1024, 1024],
      );
    } finally {
      apple.close();
    }
    const cap = LIMITS.bytes;
    try {
      LIMITS.bytes = 1500;
      const large = readAppleNotes(zip);
      expect(large.listing.files.filter((f) => f.path.endsWith(".png"))).toHaveLength(2);
      large.close();
    } finally {
      LIMITS.bytes = cap;
    }
  });

  it("keeps unknown checklist states visible, and escapes code and merged table cells as Markdown", () => {
    const losses: string[] = [];
    const text = appleHtml(
      '<h2>Heading</h2><ol start="3"><li>Three</li></ol><blockquote>Quote</blockquote><ul class="checklist"><li>Unknown</li></ul><pre><code>a ``` b</code></pre><table><tr><td colspan="2">Merged</td></tr><tr><td>A</td><td>B</td></tr></table>',
      false,
      () => "",
      (why) => losses.push(why),
    );
    expect(text).toContain("## Heading");
    expect(text).toContain("3. Three");
    expect(text).toContain("> Quote");
    expect(text).toContain("- Unknown");
    expect(text).toContain("````\na ``` b\n````");
    expect(losses.some((s) => /unknown state/.test(s))).toBe(true);
    expect(losses.some((s) => /Merged table/.test(s))).toBe(true);
  });

  it("rechecks converted inputs and attachments if they change after planning", () => {
    const apple = readAppleNotes(source);
    changeNote((n) => {
      n.title = "Changed";
    });
    expect(() => noteText(apple)).toThrow(/changed/);
    apple.close();
    const next = readAppleNotes(source);
    const picture = next.listing.files.find((f) => f.path.endsWith("diagram.svg"));
    writeFileSync(join(source, "files/diagram.svg"), "changed");
    expect(() => next.read(picture as never)).toThrow(/changed/);
    next.close();
  });

  it("detects same-size source edits even when the modification time is restored", () => {
    const apple = readAppleNotes(source);
    const path = join(source, "json/all_notes_1.json");
    const st = statSync(path);
    const text = readFileSync(path, "utf8");
    writeFileSync(path, text.replace("Field notes", "Field notex"));
    utimesSync(path, st.atime, st.mtime);
    try {
      expect(() => noteText(apple)).toThrow(/changed/);
    } finally {
      apple.close();
    }
  });

  it("counts locked and unsupported records against the note limit", () => {
    const path = join(source, "json/all_notes_1.json");
    const json = JSON.parse(readFileSync(path, "utf8"));
    json.notes["102"] = { ...json.notes["101"], note_id: 102 };
    json.notes["103"] = { unsupported: true };
    writeFileSync(path, JSON.stringify(json));
    const cap = LIMITS.files;
    try {
      LIMITS.files = 3;
      expect(() => readAppleNotes(source)).toThrow(/too many notes/);
    } finally {
      LIMITS.files = cap;
    }
  });

  it("uses the existing zip checks for traversal, links, encrypted entries and false sizes", () => {
    const zip = zipSource([
      { name: "../escape.md", data: "escape" },
      { name: "linked.md", data: "x", link: true },
      { name: "locked.md", data: "x", encrypted: true },
      { name: "files/diagram.svg", data: "duplicate" },
    ]);
    const apple = readAppleNotes(zip);
    try {
      expect(apple.listing.files).toHaveLength(2);
      expect(apple.refused.filter((r) => /unsafe zip|duplicate/.test(r.why))).toHaveLength(4);
    } finally {
      apple.close();
    }
    const bomb = join(dir, "bomb.zip");
    writeFileSync(
      bomb,
      makeZip([{ name: "note.md", data: Buffer.alloc(17 * 1024 * 1024, 65), claim: 1 }]),
    );
    expect(() => readAppleNotes(bomb)).toThrow(/larger|large|size/i);
  });

  it("never follows folder links or references outside the export", () => {
    const sentinel = join(dir, "sentinel.txt");
    writeFileSync(sentinel, "SYNTHETIC OUTSIDE CONTENT");
    symlinkSync(sentinel, join(source, "files/link.txt"));
    changeNote((n) => {
      n.html =
        '<div class="note-content"><a href="../../sentinel.txt">Outside</a><a href="../files/link.txt">Link</a><a href="file:///sentinel.txt">File URL</a><a href="..%2f..%2fsentinel.txt">Encoded</a></div>';
    });
    const apple = readAppleNotes(source);
    try {
      expect(apple.listing.files).toHaveLength(1);
      expect(noteText(apple)).not.toContain("SYNTHETIC OUTSIDE CONTENT");
      expect(apple.refused.some((r) => /outside the export/.test(r.why))).toBe(true);
      expect(apple.refused.some((r) => /never followed/.test(r.why))).toBe(true);
    } finally {
      apple.close();
    }
  });

  it("refuses a listed file that grows past its read cap before allocating its bytes", () => {
    const listing = listFolder(source);
    const file = listing.files.find((f) => f.path.endsWith("diagram.svg"));
    truncateSync(join(source, "files/diagram.svg"), 1024 * 1024);
    expect(() => readListed(listing, file as never, 1024)).toThrow(/too large/);
  });

  it("caps note sizes, file counts and HTML nesting", () => {
    rmSync(source, { recursive: true });
    mkdirSync(source);
    writeFileSync(join(source, "large.md"), "text");
    truncateSync(join(source, "large.md"), 17 * 1024 * 1024);
    writeFileSync(join(source, "small.md"), "# Small\n");
    const apple = readAppleNotes(source);
    try {
      expect(apple.listing.files).toHaveLength(1);
      expect(apple.refused.some((r) => /over 16 MB/.test(r.why))).toBe(true);
    } finally {
      apple.close();
    }
    const cap = LIMITS.files;
    try {
      LIMITS.files = 1;
      expect(() => readAppleNotes(source)).toThrow(/more than 1/);
    } finally {
      LIMITS.files = cap;
    }
    expect(() =>
      appleHtml(
        `${"<div>".repeat(66)}word${"</div>".repeat(66)}`,
        false,
        () => "",
        () => {},
      ),
    ).toThrow(/complex/);
  });

  it("refuses unknown parser schemas and never substitutes widget snippets for missing bodies", () => {
    const path = join(source, "json/all_notes_1.json");
    writeFileSync(path, '{"notes": []}');
    expect(() => readAppleNotes(source)).toThrow(/supported/);
    cpSync(resolve("fixtures/migrate/apple-notes/json/all_notes_1.json"), path);
    changeNote((n) => {
      delete n.html;
      n.widget_snippet = "NEVER A SUBSTITUTE";
    });
    const apple = readAppleNotes(source);
    try {
      expect(apple.listing.files).toHaveLength(0);
      expect(apple.refused.some((r) => /missing body/.test(r.why))).toBe(true);
    } finally {
      apple.close();
    }
  });
});
