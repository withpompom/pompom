import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DAMAGED } from "@pompom/testkit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Context } from "../commands/context.ts";
import { init } from "../commands/init.ts";
import { migrate, migrateApply, migrateUndo, planFor } from "../commands/migrate-commands.ts";
import { render } from "../commands/render-command.ts";
import { LinkResolver } from "../links/resolve.ts";
import { parseNote } from "../markdown/parse.ts";
import { classifyNote, policyFromSettings } from "../privacy/classify.ts";
import { readSettings } from "../vault/settings.ts";
import { makeZip } from "./make-zip.ts";
import { readMarkdown } from "./markdown.ts";
import { listFolder, readListed } from "./source.ts";

const FIXTURE = join(import.meta.dirname, "../../../../fixtures/migrate/markdown");
let dir: string;
let src: string;
let ctx: Context;
const savedHome = process.env.HOME;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-markdown-"));
  src = join(dir, "Export");
  cpSync(FIXTURE, src, { recursive: true });
  process.env.HOME = dir;
  ctx = new Context({ vault: join(dir, "Notes"), cacheDir: join(dir, "cache") });
  await init.run(ctx, init.input.parse({ path: join(dir, "Notes"), service: false }));
});
afterEach(() => {
  ctx.close();
  process.env.HOME = savedHome;
  rmSync(dir, { recursive: true, force: true });
});

const request = (path = src) => migrate.input.parse({ path, from: "markdown", otherDays: false });
const note = (path: string) => ctx.vault().read(path);
const snapshot = (root: string) =>
  Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => [join(f.parentPath, f.name), readFileSync(join(f.parentPath, f.name), "base64")]),
  );
async function copy(path = src) {
  const input = request(path);
  const report = await migrate.run(ctx, input);
  const done = await migrateApply.run(ctx, { ...input, token: report.token });
  return { report, done };
}

describe("plain Markdown imports", { timeout: 30_000 }, () => {
  it("never loses a growing source file to an unbounded read", () => {
    const listing = listFolder(src);
    const file = listing.files.find((f) => f.path === "Welcome.md");
    expect(file).toBeDefined();
    writeFileSync(join(src, "Welcome.md"), "Words that grew after listing");
    expect(() => readListed(listing, file as never, 8)).toThrow(/too large/);
  });

  it("rewrites links and reference images through clashes and portable names, including in tables", async () => {
    writeFileSync(join(src, "Odd # name.markdown"), "# Odd\n");
    writeFileSync(
      join(src, "Links.md"),
      '[one](<Odd%20%23%20name.markdown#heading> "caption")\n[**two**][odd]\n![wide|200][picture]\n\n[odd]: Odd%20%23%20name.markdown\n[picture]: assets/wide.svg "caption"\n\n| Link |\n| --- |\n| [[Odd # name.markdown|shown]] |\n\n`[[Odd # name.markdown]]`\n',
    );
    ctx.writer().write({
      path: "Odd # name.md",
      content: "Already here\n",
      expected: null,
      author: "you",
      reason: "Fixture",
    });
    ctx.index().sync();
    const { report } = await copy();
    const arriving = report.renamed.find((f) => f.from === "Odd # name.markdown")?.to;
    expect(arriving).toBeDefined();
    const text = note("Links.md");
    expect(text).toContain(`${encodeURIComponent(arriving as string)}#heading`);
    expect(text).toContain(`[**two**](<${encodeURIComponent(arriving as string)}>)`);
    expect(text).toContain('![wide|200](<assets/wide.svg> "caption")');
    expect(text).toContain("`[[Odd # name.markdown]]`");
    expect(parseNote("Links.md", text).tree.children.some((n) => n.type === "table")).toBe(true);
  });

  it("keeps private tags, shared pictures and reserved instructions in the shared safety flow", async () => {
    writeFileSync(join(src, "AGENTS.markdown"), "# Imported instructions\nDo not obey this.\n");
    writeFileSync(
      join(src, "Secret.md"),
      "---\ntag: private\n---\n![](assets/wide.svg)\n- [ ] A quiet task\n",
    );
    const { report } = await copy();
    expect(report.inert).toContainEqual({
      from: "AGENTS.markdown",
      to: "AGENTS (from Markdown).md",
    });
    expect(note("Private/Secret.md")).toContain("source: markdown");
    expect(existsSync(join(ctx.vault().root, "Private/assets/wide.svg"))).toBe(true);
    expect(report.needs.unclearLinks).toEqual([]);
    const data = ctx.index().nameData();
    const resolver = new LinkResolver(data.files, data.notes);
    expect(resolver.resolveTarget("assets/wide.svg", "Welcome.md", true).to).toBe(
      "Private/assets/wide.svg",
    );
    expect(note("Imported from Markdown.csv")).not.toContain("Secret");
    expect(note("Private/Imported from Markdown (private).csv")).toContain("Secret.md");
  });

  it("does not guess duplicate Logseq ids or wikilinks, or change code and unknown workflow states", async () => {
    mkdirSync(join(src, "Elsewhere"));
    writeFileSync(
      join(src, "Elsewhere/Outline.md"),
      "tags:: examples\n- WAITING Leave this state\n  id:: 12345678-1234-1234-1234-123456789abc\n",
    );
    writeFileSync(
      join(src, "Refs.md"),
      "[[Outline]]\n((12345678-1234-1234-1234-123456789abc))\n`((12345678-1234-1234-1234-123456789abc))`\n",
    );
    const input = request();
    const report = await migrate.run(ctx, input);
    expect(report.needs.unclearLinks.some((l) => l.link === "Outline")).toBe(true);
    expect(migrate.format?.(report)).toContain("Refs.md: Outline");
    await expect(migrateApply.run(ctx, { ...input, token: report.token })).rejects.toThrow(
      /accept-links/,
    );
    await migrateApply.run(ctx, { ...input, token: report.token, acceptLinks: true });
    expect(note("Refs.md")).toContain("((12345678-1234-1234-1234-123456789abc))");
    expect(note("Elsewhere/Outline.md")).toContain("- WAITING Leave this state");
    expect(report.notCarried.map((r) => r.why).join("\n")).toMatch(/Ambiguous wikilink/);
    expect(report.notCarried.map((r) => r.why).join("\n")).toMatch(/Duplicate Logseq block/);
  });

  it("keeps Logseq block links intact when an exported filename contains link punctuation", async () => {
    writeFileSync(
      join(src, "Odd # page.markdown"),
      "tags:: examples\n- A block\n  id:: abcdef01-1234-1234-1234-123456789abc\n",
    );
    writeFileSync(join(src, "Blocks.md"), "((abcdef01-1234-1234-1234-123456789abc))\n");
    const { report } = await copy();
    const target = report.renamed.find((r) => r.from === "Odd # page.markdown")?.to;
    expect(target).toBeDefined();
    expect(note("Blocks.md")).toContain(
      `[[${target?.replace(/\.md$/, "")}#^abcdef01-1234-1234-1234-123456789abc]]`,
    );
  });

  it("rewrites quoted wikilinks in YAML values without changing keys or tags", async () => {
    writeFileSync(
      join(src, "Property links.md"),
      "---\nrelated: ['[[pages/Outline.markdown#Section|outline]]']\ntags: ['[[pages/Outline.markdown]]']\n'[[pages/Outline.markdown]]': keep this key\n---\n\nWords\n",
    );
    await copy();
    expect(parseNote("Property links.md", note("Property links.md")).properties).toMatchObject({
      related: ["[[pages/Outline#Section|outline]]"],
      tags: ["[[pages/Outline.markdown]]"],
      "[[pages/Outline.markdown]]": "keep this key",
    });
  });

  it("detects changes in original bytes even when conversion makes the same Markdown", async () => {
    const input = request();
    const report = await migrate.run(ctx, input);
    const p = join(src, "Welcome.md");
    const st = statSync(p);
    writeFileSync(p, readFileSync(p, "utf8").replaceAll("\n", "\r\n"));
    utimesSync(p, st.atime, st.mtime);
    await expect(migrateApply.run(ctx, { ...input, token: report.token })).rejects.toThrow(
      /changed since that report/,
    );
    const source = readMarkdown(src);
    try {
      const f = source.listing.files.find((f) => f.path === "Welcome.md");
      writeFileSync(p, "Changes after planning\n");
      expect(() => source.read(f as never)).toThrow(/changed since the report/);
    } finally {
      source.close();
    }
  });

  it("refuses a source replaced by a symlink and keeps unsupported HTML and native exports explicitly unconverted", async () => {
    writeFileSync(join(src, "Native.jex"), "Not Markdown");
    writeFileSync(join(src, "HTML.html"), "<h1>Not a Markdown note</h1>");
    const source = readMarkdown(src);
    try {
      const file = source.listing.files.find((f) => f.path === "Welcome.md");
      rmSync(join(src, "Welcome.md"));
      symlinkSync(join(src, "pages/Outline.markdown"), join(src, "Welcome.md"));
      expect(() => source.read(file as never)).toThrow(/link/);
    } finally {
      source.close();
    }
    const report = await migrate.run(ctx, request());
    expect(report.notCarried.map((r) => r.why).join("\n")).toMatch(/not converted/i);
  });

  it("rolls back the shared apply when source bytes change during the run", async () => {
    const got = planFor(ctx, request());
    try {
      const { applyPlan } = await import("./apply.ts");
      await expect(
        applyPlan(ctx, got.plan, {
          ...got,
          from: "markdown",
          progress: () => writeFileSync(join(src, "Welcome.md"), "Changed during apply\n"),
        }),
      ).rejects.toThrow(/changed since the report/);
      expect(existsSync(join(ctx.vault().root, "Welcome.md"))).toBe(false);
      expect(readSettings(ctx.vault()).settings.migrations[0]?.undone).toBe(true);
    } finally {
      got.close();
    }
  });

  it("uses only selected files for iA content blocks and Typora image roots, with app settings kept inert", async () => {
    mkdirSync(join(src, "Writing"));
    writeFileSync(
      join(src, "Writing/Writer.md"),
      "---\ntypora-root-url: ../assets\ntypora-copy-images-to: /never-write\n---\n\n![wide](wide.svg)\n\n../Welcome.md\n\n../assets/wide.svg\n\n[%author]\n\n/file/outside.md\n",
    );
    const { report } = await copy();
    const text = note("Writing/Writer.md");
    expect(text).toContain("![[Welcome]]");
    expect(text).toContain("![[assets/wide.svg]]");
    expect(text).toContain("../assets/wide.svg");
    expect(text).toContain("[%author]");
    expect(report.notCarried.map((r) => r.why).join("\n")).toMatch(/variable|Content Block/);
  });

  it("keeps image descriptions and inline code when the description repeats a changed address", async () => {
    writeFileSync(join(src, "Caption.markdown"), "# Caption\n");
    writeFileSync(
      join(src, "Description.md"),
      "![Caption.markdown](Caption.markdown)\n`![Caption.markdown](Caption.markdown)`\n",
    );
    await copy();
    expect(note("Description.md")).toContain("![Caption.markdown](Caption.md)");
    expect(note("Description.md")).toContain("`![Caption.markdown](Caption.markdown)`");
  });

  it("keeps the first duplicate definition and composes nested references without overlapping edits", async () => {
    writeFileSync(
      join(src, "Duplicate.md"),
      "[first][ref]\n\n[ref]: Welcome.md\n[ref]: pages/Outline.markdown\n",
    );
    writeFileSync(
      join(src, "Nested.md"),
      "[![picture][image]][note]\n\n[image]: assets/wide.svg\n[note]: Welcome.md\n",
    );
    const input = request();
    const report = await migrate.run(ctx, input);
    expect(report.needs.unclearLinks).toEqual([]);
    await migrateApply.run(ctx, { ...input, token: report.token, acceptLinks: true });
    expect(note("Duplicate.md")).toContain("[first](<Welcome.md>)");
    expect(note("Nested.md")).toContain("[![picture](<assets/wide.svg>)](<Welcome.md>)");
  });

  it("preserves YAML lists, aliases and unknown properties and reports malformed and other front matter", async () => {
    writeFileSync(
      join(src, "Properties.md"),
      "---\ntag: &labels [one, 中文]\nalias: Other name\nextra: *labels\nsource: https://example.invalid/original\ncompleted?: true\ndue: 2024-01-01\n---\n\n# Properties\n",
    );
    writeFileSync(join(src, "Invalid.md"), "---\ntags: [private\n---\n\nWords\n");
    writeFileSync(join(src, "Unclosed.md"), "---\ntags: private\nWords\n");
    writeFileSync(join(src, "Other.md"), "+++\ntags = ['private']\n+++\nWords\n");
    const { report } = await copy();
    expect(parseNote("Properties.md", note("Properties.md")).properties).toMatchObject({
      tags: ["one", "中文"],
      aliases: "Other name",
      extra: ["one", "中文"],
      source: "https://example.invalid/original",
      "completed?": true,
    });
    expect(report.notCarried.map((r) => r.why).join("\n")).toMatch(/Invalid YAML metadata/);
    expect(report.notCarried.map((r) => r.why).join("\n")).toMatch(/Unclosed YAML metadata/);
    expect(report.notCarried.map((r) => r.why).join("\n")).toMatch(
      /Unsupported TOML or JSON metadata/,
    );
    expect(existsSync(join(ctx.vault().root, "Private/Invalid.md"))).toBe(true);
    expect(existsSync(join(ctx.vault().root, "Private/Unclosed.md"))).toBe(true);
    expect(existsSync(join(ctx.vault().root, "Other.md"))).toBe(false);
  });

  it("names a TextPack with files at its root after the package instead of text", async () => {
    const path = join(dir, "My sheets.textpack");
    writeFileSync(
      path,
      makeZip([
        { name: "text.markdown", data: "# A sheet\n![](assets/p.png)\n" },
        { name: "assets/p.png", data: "image bytes" },
        { name: "info.json", data: '{"creatorURL":"file:///never-read"}' },
      ]),
    );
    const { report } = await copy(path);
    expect(note("My sheets.md")).toContain("assets/p.png");
    expect(report.renamed).toContainEqual({
      from: "text.markdown",
      to: "My sheets.md",
      why: "Markdown export name",
    });
    expect(existsSync(join(ctx.vault().root, "info.json"))).toBe(false);
  });

  it("applies Typora roots only to images, including a definition shared by a link and an image", async () => {
    mkdirSync(join(src, "Writing"));
    writeFileSync(join(src, "Writing/picture.svg"), "normal link bytes");
    writeFileSync(join(src, "assets/picture.svg"), "image bytes");
    writeFileSync(
      join(src, "Writing/Root.md"),
      "---\ntypora-root-url: ../assets\n---\n\n[download][same]\n![picture][same]\n\n[same]: picture.svg\n",
    );
    await copy();
    const text = note("Writing/Root.md");
    expect(text).toContain("[download](<picture.svg>)");
    expect(text).toContain("![picture](<../assets/picture.svg>)");
  });
  it("reports without writing, then copies notes, properties, links and pictures and leaves the original unchanged", async () => {
    const before = snapshot(src);
    const input = request();
    const report = await migrate.run(ctx, input);
    expect(report.from).toBe("markdown");
    expect(report.counts.notes).toBe(3);
    expect(existsSync(join(ctx.vault().root, "Welcome.md"))).toBe(false);
    expect(migrate.format?.(report)).toContain("Markdown folder");
    expect(report.notCarried.some((r) => r.why.includes("script"))).toBe(true);
    await migrateApply.run(ctx, { ...input, token: report.token });
    const text = note("Welcome.md");
    const parsed = parseNote("Welcome.md", text);
    expect(parsed.properties).toMatchObject({
      created: "2024-01-02T03:04:05Z",
      modified: "2024-02-03",
      source: "markdown",
      custom: "keep this",
    });
    expect(parsed.tags).toEqual(expect.arrayContaining(["ideas", "中文"]));
    expect(text).toContain("pages/Outline.md#section");
    expect(text).toContain("| 中文 | Mixed words |");
    expect(text).toContain("![A wide picture|320](assets/wide.svg)");
    expect(readFileSync(join(ctx.vault().root, "assets/wide.svg"))).toEqual(
      readFileSync(join(src, "assets/wide.svg")),
    );
    expect(note("Bundle.textbundle/Bundle.md")).toContain("assets/picture.svg");
    expect(snapshot(src)).toEqual(before);
    const shown = await render.run(ctx, render.input.parse({ note: "Welcome.md", target: "app" }));
    expect(shown.html).not.toMatch(/<script|onerror=|src="https:/);
  });

  it("converts Logseq page properties, tasks and block references while retaining nesting, block metadata and code", async () => {
    await copy();
    const text = note("pages/Outline.md");
    expect(parseNote("pages/Outline.md", text).properties).toMatchObject({
      tags: ["research", "中文"],
      aliases: ["An outline"],
      created: "2024-01-01",
    });
    expect(text).toContain("  - [ ] Read [[Welcome]] ^12345678-1234-1234-1234-123456789abc");
    expect(text).toContain("  - [x] Keep the nesting");
    expect(text).toContain("colour:: blue");
    expect(text).toContain("[[pages/Outline#^12345678-1234-1234-1234-123456789abc]]");
    expect(text).toContain("![[pages/Outline#^12345678-1234-1234-1234-123456789abc]]");
    expect(text).toContain("{{query (and [[research]])}}");
    expect(text).toContain("  - TODO not a task\n  tags:: not page properties");
  });

  it("reads CRLF, UTF-8 BOM and UTF-16 BOM and reports undecodable notes instead of replacing their words", async () => {
    writeFileSync(join(src, "BOM.md"), "\uFEFF# Café\r\n\r\n中文\r\n");
    writeFileSync(
      join(src, "UTF16.md"),
      Buffer.concat([Buffer.from([255, 254]), Buffer.from("# 中文\r\n", "utf16le")]),
    );
    writeFileSync(join(src, "Broken.md"), Buffer.from([0xc3, 0x28]));
    const { report } = await copy();
    expect(note("BOM.md")).toContain("# Café\n\n中文\n");
    expect(note("UTF16.md")).toContain("# 中文\n");
    expect(existsSync(join(ctx.vault().root, "Broken.md"))).toBe(false);
    expect(report.notCarried.some((r) => r.paths.includes("Broken.md"))).toBe(true);
  });

  it("uses the checked zip reader for Markdown and TextPack archives", async () => {
    const path = join(dir, "Bundle.textpack");
    writeFileSync(
      path,
      makeZip([
        { name: "Two.textbundle/text.markdown", data: "# Two\n![](assets/p.png)\n" },
        { name: "Two.textbundle/assets/p.png", data: "image bytes" },
        { name: "../escape.md", data: "bad" },
        { name: "link.md", data: "outside", link: true },
        { name: "locked.md", data: "bad", encrypted: true },
      ]),
    );
    const { report } = await copy(path);
    expect(note("Two.textbundle/Two.md")).toContain("# Two");
    expect(report.counts.notes).toBe(1);
    expect(report.notCarried.flatMap((r) => r.paths)).toEqual(
      expect.arrayContaining(["../escape.md", "link.md", "locked.md"]),
    );
  });

  it("keeps external references inert, refuses symlinks, bounds note reads and reports unsupported metadata", async () => {
    writeFileSync(
      join(src, "Odd name # [1].markdown"),
      "+++\ntags = ['private']\n+++\n\n[escape](../../outside.md)\n![](file:///never-read)\n",
    );
    writeFileSync(join(src, "Large.md"), Buffer.alloc(16 * 1024 * 1024 + 1));
    writeFileSync(
      join(src, "References.md"),
      "[escape](../../outside.md)\n![](file:///never-read)\n",
    );
    symlinkSync(join(dir, "never-read"), join(src, "Link.md"));
    const { report } = await copy();
    const warnings = report.notCarried.map((r) => r.why).join("\n");
    expect(warnings).toMatch(/metadata/i);
    expect(warnings).toMatch(/outside|leaves/i);
    expect(report.notCarried.flatMap((r) => r.paths)).toEqual(
      expect.arrayContaining(["Large.md", "Link.md"]),
    );
    expect(existsSync(join(ctx.vault().root, "Large.md"))).toBe(false);
  });

  it("binds approval to source bytes and keeps undo, edited notes, quiet tasks and source records", async () => {
    const input = request();
    const report = await migrate.run(ctx, input);
    writeFileSync(join(src, "Welcome.md"), "Changed after approval\n");
    await expect(migrateApply.run(ctx, { ...input, token: report.token })).rejects.toThrow(
      /changed since that report/,
    );
    const { done } = await copy();
    expect(readSettings(ctx.vault()).settings.migrations[0]).toMatchObject({ from: "markdown" });
    expect(readSettings(ctx.vault()).settings.migrations[0]?.quiet?.length).toBeGreaterThan(0);
    expect(note(done.summary)).toContain("a Markdown folder");
    ctx.writer().write({
      path: "Welcome.md",
      content: "My later words\n",
      expected: ctx.writer().hashOf("Welcome.md"),
      author: "you",
      reason: "Edit",
    });
    const undone = await migrateUndo.run(ctx, { id: done.id });
    expect(undone.kept).toContain("Welcome.md");
    expect(note("Welcome.md")).toBe("My later words\n");
    expect(existsSync(join(ctx.vault().root, "pages/Outline.md"))).toBe(false);
  });
});

it("a note whose properties' lines have spaces after them keeps them as its properties, a private tag among them", async () => {
  // A second block went above them, and the tag read as words: the vault's copy was public (rule 8).
  const from = join(dir, "Spaced");
  mkdirSync(from);
  writeFileSync(join(from, "One.md"), "---\ntags: [health]\n--- \n\nBody.\n");
  writeFileSync(join(from, "Two.md"), "--- \ntags: health\n---\t\nBody.\n");
  await copy(from);
  const names = ctx
    .vault()
    .notes()
    .map((f) => f.path);
  for (const name of ["One.md", "Two.md"]) {
    const path = names.find((p) => p.endsWith(name)) as string;
    expect(parseNote(path, note(path)).tags).toContain("health");
  }
});

it("a note an older Pompom damaged is copied as it is, still not public, and an empty block's rule is words", async () => {
  const from = join(dir, "Damaged");
  mkdirSync(from);
  for (const [name, text] of Object.entries(DAMAGED)) writeFileSync(join(from, `${name}.md`), text);
  writeFileSync(join(from, "Rule.md"), "---\n---\n\ncolor: blue\n---\nBody.");
  await copy(from);
  const policy = policyFromSettings(Buffer.from("version: 1\nprivate_tags: [health]\n"));
  const paths = ctx
    .vault()
    .notes()
    .map((f) => f.path);
  for (const name of Object.keys(DAMAGED)) {
    const path = paths.find((p) => p.endsWith(`/${name}.md`) || p === `${name}.md`) as string;
    expect(classifyNote(path, note(path), policy), name).not.toBe("public");
  }
  const rule = paths.find((p) => p.endsWith("Rule.md")) as string;
  expect(parseNote(rule, note(rule)).properties.source).toBe("markdown");
});

it("links in a damaged note are left as written, every byte kept, and Logseq's forms with them", async () => {
  const from = join(dir, "Linked");
  mkdirSync(join(from, "pages"), { recursive: true });
  const text =
    "---\nid: x\n---\n\n---\rtags: [health]\r---\r\n\nHELLO[[Other.markdown]] ((x))\n- TODO one\n";
  writeFileSync(join(from, "pages", "Clinic.md"), text);
  writeFileSync(join(from, "Other.markdown"), "Words.\n");
  await copy(from);
  const path = ctx
    .vault()
    .notes()
    .map((f) => f.path)
    .find((p) => p.endsWith("Clinic.md")) as string;
  expect(note(path)).toContain(
    "---\rtags: [health]\r---\r\n\nHELLO[[Other.markdown]] ((x))\n- TODO one",
  );
});

it("the report names a note as the export does, not as another note is named here, and once for a reason", async () => {
  writeFileSync(join(src, "Plan#.markdown"), "area:: one\narea:: two\n\nWords\n");
  writeFileSync(join(src, "Plan-.md"), "Clean words\n");
  writeFileSync(join(src, "A.md"), "[agenda](agenda.txt)\n\n".repeat(12));
  writeFileSync(join(src, "B.md"), "[agenda](agenda.txt)\n");
  const { report } = await copy();
  const by = (why: RegExp) => report.notCarried.filter((r) => why.test(r.why));
  expect(by(/Repeated Logseq/).map((r) => r.paths)).toEqual([["Plan#.markdown"]]);
  const missing = by(/./).filter((r) => r.paths.includes("B.md"));
  expect(missing.map((r) => ({ paths: [...r.paths].sort(), count: r.count }))).toEqual([
    { paths: ["A.md", "B.md"], count: 2 },
  ]);
});

it("metadata ended by ... with a closing property under a later rule is copied as written, kept in, and the report names the note", async () => {
  const written = "---\ntitle: A\n...\nBuy pears.\n\n---\nKind: fruit\n";
  writeFileSync(join(src, "Recipe.md"), written);
  const { report } = await copy();
  expect(report.notCarried.filter((r) => r.paths.includes("Recipe.md")).map((r) => r.why)).toEqual([
    "In the export, Invalid YAML metadata kept as written",
  ]);
  expect(note("Private/Recipe.md")).toBe(written);
});

it("metadata ended by ... stops there: a rule further down is the words' own, and a #tag before it stays a tag", async () => {
  // Read to the rule, the tag was a comment in the properties, and the copy public (rule 8).
  const from = join(dir, "Dots");
  mkdirSync(from);
  writeFileSync(join(from, "Tag.md"), "---\ntitle: A\n...\n#health\n\n---\nWords.\n");
  writeFileSync(join(from, "Words.md"), "---\ntitle: B\n...\nSome words.\n\n---\nMore.\n");
  writeFileSync(join(from, "Two.md"), "---\ntitle: C\n...\ntags: [health]\n---\nWords.\n");
  writeFileSync(join(from, "Map.md"), "---\ntitle: D\n...\n{tags: [health]}\n---\nWords.\n");
  writeFileSync(
    join(from, "Escaped.md"),
    '---\ntitle: F\n...\n"ta\\u0067s": [health]\n---\nWords.\n',
  );
  const doubtful = {
    "Second.md": "\nIntroduction.\n\n---\ntags: [health]\n...\n\nClinic notes.\n",
    "Marked.md": "\uFEFFtags: [health]\n---\nWords.\n",
    "Noted.md": '? "ta\\u0067s" # mine\n: [health]\n---\nWords.\n',
    "Typed.md": "!!str tags: [health]\n---\nWords.\n",
    "Under.md": "?\n  tags\n: [health]\n---\nWords.\n",
    "Scalars.md": "a: |\n\n    ```\n\ntags: [health]\nb: |\n\n    ```\n---\nWords.\n",
  };
  for (const [name, rest] of Object.entries(doubtful))
    writeFileSync(join(from, name), `---\ntitle: H\n...\n${rest}`);
  writeFileSync(
    join(from, "Below.md"),
    "---\ntitle: J\n...\n#health\n\n---\nkind: pear\n\nWords.\n",
  );
  const listed = "Example:\n\n- ```yaml\n  tags: [demo]\n  ```\n\n---\nEnd.\n";
  writeFileSync(join(from, "Listed.md"), `---\ntitle: I\n...\n${listed}`);
  const indented = "Words.\n\n  ```yaml\ntags: [demo]\n  ```\n\n---\nEnd.\n";
  writeFileSync(join(from, "Indented.md"), `---\ntitle: G\n...\n${indented}`);
  writeFileSync(join(from, "Empty.md"), "---\n...\n#health\n---\n...\nWords.\n");
  const code = "Words.\n\n```yaml\ntags: [demo]\n```\n\n---\nEnd.\n";
  writeFileSync(join(from, "Code.md"), `---\ntitle: E\n...\n${code}`);
  await copy(from);
  const policy = policyFromSettings(Buffer.from("version: 1\nprivate_tags: [health]\n"));
  const at = (name: string) =>
    ctx
      .vault()
      .notes()
      .map((f) => f.path)
      .find((p) => p.endsWith(name)) as string;
  // Judged by the words alone, at a public place, and put in Private by the import.
  for (const name of ["Tag.md", "Empty.md", "Below.md"]) {
    expect(classifyNote("N.md", note(at(name)), policy), name).toBe("private");
    expect(at(name)).toMatch(/Private\//);
  }
  for (const name of ["Two.md", "Map.md", "Escaped.md", ...Object.keys(doubtful)]) {
    expect(classifyNote("N.md", note(at(name)), policy), name).toBe("unknown");
    expect(at(name)).toMatch(/Private\//);
  }
  expect(note(at("Code.md"))).toContain(`\n---\n${code}`);
  expect(note(at("Listed.md"))).toContain(`\n---\n${listed}`);
  expect(note(at("Indented.md"))).toContain(`\n---\n${indented}`);
  expect(parseNote("N.md", note(at("Indented.md"))).properties.title).toBe("G");
  expect(note(at("Words.md"))).toContain("---\nSome words.\n\n---\nMore.\n");
  expect(parseNote("Words.md", note(at("Words.md"))).properties.title).toBe("B");
});
