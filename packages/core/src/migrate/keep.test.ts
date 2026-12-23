import {
  closeSync,
  cpSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Context } from "../commands/context.ts";
import { init } from "../commands/init.ts";
import { migrate, migrateApply, migrateUndo, planFor } from "../commands/migrate-commands.ts";
import { LinkResolver } from "../links/resolve.ts";
import { parseNote } from "../markdown/parse.ts";
import { readSettings } from "../vault/settings.ts";
import { type KeepSource, readKeep } from "./keep.ts";
import { makeZip } from "./make-zip.ts";
import { listFolder, readListed } from "./source.ts";

const FIXTURE = join(import.meta.dirname, "../../../../fixtures/migrate/keep");
let dir: string;
let src: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-keep-"));
  src = join(dir, "Takeout");
  cpSync(FIXTURE, src, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function note(name: string, data: Record<string, unknown>) {
  writeFileSync(join(src, "Keep", `${name}.json`), JSON.stringify(data));
}

const text = (source: KeepSource, path: string) => {
  const file = source.listing.files.find((f) => f.path === path);
  expect(file, path).toBeDefined();
  return source.read(file as never).toString("utf8");
};

function zipOfFixture() {
  const zip = join(dir, "Takeout.zip");
  writeFileSync(
    zip,
    makeZip(
      readdirSync(join(src, "Keep")).map((name) => ({
        name: `Takeout/Keep/${name}`,
        data: readFileSync(join(src, "Keep", name)),
      })),
    ),
  );
  return zip;
}

function snapshot(root: string) {
  return readdirSync(root, { recursive: true, withFileTypes: true }).map((e) => {
    const path = join(e.parentPath, e.name);
    return [path, statSync(path).mtimeMs, e.isFile() ? readFileSync(path).toString("base64") : ""];
  });
}

describe("reading Google Keep Takeout", () => {
  it("counts JSON/HTML pairs once, keeps metadata and tasks, and leaves trash and its attachments out", () => {
    const source = readKeep(src);
    try {
      expect(source.listing.files.map((f) => f.path)).toEqual([
        "Market · 菜单 picture.svg",
        "Market · 菜单.md",
        "Archive/Old ideas.md",
      ]);
      const markdown = text(source, "Market · 菜单.md");
      const parsed = parseNote("Market · 菜单.md", markdown);
      expect(parsed.properties).toMatchObject({
        source: "keep",
        created: "2025-10-09T08:53:20.123Z",
        modified: "2025-10-09T08:53:21.123Z",
        tags: ["Shopping-list", "中文"],
        color: "YELLOW",
        pinned: true,
        keep: {
          createdTimestampUsec: 1760000000123456,
          labels: [{ name: "Shopping list" }, { name: "中文" }],
          reminders: [{ due: "2027-01-01T09:00:00Z" }],
          taskAssist: { taskId: "synthetic-task" },
        },
      });
      expect(parsed.tasks.map((t) => t.done)).toEqual([false, true]);
      expect(markdown).toContain("- [x] 茶\n  Green tea");
      expect(parsed.headings).toEqual([]);
      expect(parsed.links).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ target: "not a link" })]),
      );
      expect(markdown).not.toContain("Companion copy");
      expect(markdown).toContain(
        "![picture\\.svg](Market%20%C2%B7%20%E8%8F%9C%E5%8D%95%20picture.svg)",
      );
      expect(source.origin.get("Market · 菜单.md")).toBe("Market.json");
      expect(source.refused).toContainEqual(
        expect.objectContaining({ path: "Deleted.json", why: expect.stringContaining("trashed") }),
      );
    } finally {
      source.close();
    }
  });

  it("accepts the Keep folder, Takeout wrapper and zip without reading other products", () => {
    mkdirSync(join(src, "Mail"));
    writeFileSync(join(src, "Mail", "unrelated.json"), "broken");
    for (const path of [src, join(src, "Keep"), zipOfFixture()]) {
      const source = readKeep(path);
      try {
        expect(source.listing.files).toHaveLength(3);
      } finally {
        source.close();
      }
    }
    const outer = join(dir, "Download");
    mkdirSync(outer);
    cpSync(src, join(outer, "Takeout"), { recursive: true });
    const source = readKeep(outer);
    try {
      expect(source.listing.files).toHaveLength(3);
    } finally {
      source.close();
    }
  });

  it("uses rich JSON text for headings, lists and tables, sanitises it and never loads remote pictures", () => {
    note("Rich", {
      title: "Rich",
      textContent: "plain fallback",
      textContentHtml:
        '<h2>Plan</h2><p><strong>Bold</strong> and <em>calm</em></p><ul><li>One</li><li>Two<ul><li>Child</li></ul></li></ul><table><tr><th>Name</th><th>Value</th></tr><tr><td>茶</td><td>A|B</td></tr></table><script>steal()</script><img src="https://example.invalid/remote.png" onerror="steal()"><img src="picture.svg"><a href="javascript:steal()">bad</a>',
    });
    const source = readKeep(src);
    try {
      const markdown = text(source, "Rich.md");
      expect(markdown).toContain("## Plan");
      expect(markdown).toContain("**Bold** and *calm*");
      expect(markdown).toContain("- One");
      expect(markdown).toContain("  - Child");
      expect(markdown).toContain("| Name | Value |\n| --- | --- |\n| 茶 | A\\|B |");
      expect(markdown).not.toMatch(/<script|steal\(|remote\.png|plain fallback/);
      expect(markdown).toContain("![](Market%20%C2%B7%20%E8%8F%9C%E5%8D%95%20picture.svg)");
      expect(source.refused.some((r) => /unsafe HTML.*script/.test(r.why))).toBe(true);
    } finally {
      source.close();
    }
  });

  it("keeps duplicate titles, untitled notes, audio and collaborator metadata without recreating sharing", () => {
    note("Again", { title: "Market · 菜单", textContent: "Second" });
    note("Empty", { title: "", textContent: "Empty title" });
    note("Shared", {
      title: "Shared",
      isArchived: true,
      sharees: [{ email: "person@example.invalid" }],
      attachments: [{ filePath: "voice.ogg", mimetype: "audio/ogg" }],
    });
    writeFileSync(join(src, "Keep", "voice.ogg"), "synthetic audio");
    const source = readKeep(src);
    try {
      const notes = source.listing.files.filter((f) => f.path.endsWith(".md"));
      expect(notes.map((f) => f.path)).toEqual(
        expect.arrayContaining([
          "Market · 菜单.md",
          "Market · 菜单 2.md",
          "Untitled.md",
          "Private/Archive/Shared.md",
        ]),
      );
      expect(text(source, "Private/Archive/Shared.md")).toContain(
        "[voice\\.ogg](Private/Archive/Shared%20voice.ogg)",
      );
      expect(text(source, "Private/Archive/Shared.md")).toContain("person@example.invalid");
    } finally {
      source.close();
    }
  });

  it("reports malformed notes and HTML-only files without substituting a stale companion", () => {
    note("Invalid", { title: "Invalid", isTrashed: "false" });
    writeFileSync(join(src, "Keep", "Invalid.html"), "<p>Stale copy</p>");
    writeFileSync(join(src, "Keep", "Orphan.html"), "<p>No JSON</p>");
    const source = readKeep(src);
    try {
      expect(source.listing.files).toHaveLength(3);
      expect(source.refused.map((r) => r.path)).toEqual(
        expect.arrayContaining(["Invalid.json", "Orphan.html"]),
      );
      expect(source.refused.map((r) => r.path)).not.toContain("Invalid.html");
    } finally {
      source.close();
    }
  });

  it("reports missing, external and escaping attachment paths and refuses symlinks", () => {
    note("Hostile", {
      title: "Hostile",
      attachments: [
        "../outside.txt",
        "/absolute.png",
        "https://example.invalid/a.png",
        "%2e%2e/outside.txt",
        "C:\\secret.png",
        "missing.png",
        "linked.png",
      ].map((filePath) => ({ filePath })),
    });
    writeFileSync(join(src, "outside.txt"), "never imported");
    symlinkSync(join(src, "outside.txt"), join(src, "Keep", "linked.png"));
    const source = readKeep(src);
    try {
      expect(source.listing.files).toHaveLength(4);
      expect(source.listing.skipped).toContainEqual({ path: "linked.png", why: "link" });
      expect(source.refused.filter((r) => r.path.startsWith("Hostile.json:"))).toHaveLength(7);
    } finally {
      source.close();
    }
    const outer = join(dir, "Linked");
    mkdirSync(outer);
    symlinkSync(join(src, "Keep"), join(outer, "Keep"));
    expect(() => readKeep(outer)).toThrow(/not a link/);
  });

  it("uses the existing zip checks and rejects duplicate paths", () => {
    const zip = join(dir, "hostile.zip");
    writeFileSync(
      zip,
      makeZip([
        { name: "Keep/Note.json", data: '{"title":"Note","textContent":"Words"}' },
        { name: "Keep/../escape.json", data: "{}" },
        { name: "Keep/link.json", data: "{}", link: true },
        { name: "Keep/locked.json", data: "{}", encrypted: true },
        { name: "Takeout/Mail/private.json", data: "not JSON" },
      ]),
    );
    const source = readKeep(zip);
    try {
      expect(source.listing.files.map((f) => f.path)).toEqual(["Note.md"]);
      expect(source.refused).toHaveLength(3);
    } finally {
      source.close();
    }
    writeFileSync(
      zip,
      makeZip([
        { name: "Keep/A.json", data: "{}" },
        { name: "Keep/a.json", data: "{}" },
      ]),
    );
    expect(() => readKeep(zip)).toThrow(/repeats a path/);
  });

  it("caps folder reads before allocating and zipped text even when the zip lies about its size", () => {
    const path = join(src, "Keep", "Growing.json");
    writeFileSync(path, "{}");
    const listing = listFolder(join(src, "Keep"));
    const file = listing.files.find((f) => f.path === "Growing.json");
    const fd = openSync(path, "r+");
    ftruncateSync(fd, 16 * 1024 * 1024 + 1);
    closeSync(fd);
    expect(() => readListed(listing, file as never, 16 * 1024 * 1024)).toThrow(/too large/);
    const zip = join(dir, "lying.zip");
    writeFileSync(
      zip,
      makeZip([{ name: "Keep/Huge.json", data: " ".repeat(16 * 1024 * 1024 + 1), claim: 2 }]),
    );
    expect(() => readKeep(zip)).toThrow(/too large/);
  });

  it("checks original JSON and paired HTML again when a converted note is read", () => {
    for (const name of ["Market.json", "Market.html"]) {
      const source = readKeep(src);
      try {
        const path = join(src, "Keep", name);
        const before = readFileSync(path);
        writeFileSync(path, "changed");
        expect(() => text(source, "Market · 菜单.md")).toThrow(/changed since the report/);
        writeFileSync(path, before);
      } finally {
        source.close();
      }
    }
  });

  it("keeps long Chinese titles and attachment names within a portable component size", () => {
    const name = `${"长".repeat(80)}.png`;
    writeFileSync(join(src, "Keep", name), "synthetic picture");
    note("Long", {
      title: "标题".repeat(100),
      attachments: [{ filePath: name, mimetype: "image/png" }],
    });
    const source = readKeep(src);
    try {
      for (const file of source.listing.files)
        for (const part of file.path.split("/")) expect(Buffer.byteLength(part)).toBeLessThan(240);
      expect(source.listing.files.some((f) => f.path.endsWith(".png"))).toBe(true);
    } finally {
      source.close();
    }
  });

  it("bounds table expansion and keeps no attachments from a note refused during conversion", () => {
    writeFileSync(join(src, "Keep", "only.svg"), "synthetic picture");
    note("Wide table", {
      title: "Wide table",
      textContentHtml: `<img src="only.svg"><table><tr>${"<td>Column</td>".repeat(100)}</tr>${"<tr><td>Value</td></tr>".repeat(1000)}</table>`,
    });
    const source = readKeep(src);
    try {
      expect(source.listing.files).toHaveLength(3);
      expect(source.refused).toContainEqual(expect.objectContaining({ path: "Wide table.json" }));
      expect(source.listing.files.some((f) => source.origin.get(f.path) === "only.svg")).toBe(
        false,
      );
    } finally {
      source.close();
    }
  });
});

describe("Google Keep commands", { timeout: 30_000 }, () => {
  it("offers Keep in report and apply without changing the other sources", () => {
    expect(migrate.input.parse({ path: src, from: "keep" }).from).toBe("keep");
    expect(migrateApply.input.parse({ path: src, from: "keep", token: "t" }).from).toBe("keep");
  });

  it("reports without writing, applies and undoes through the shared flow, keeping later edits and the original unchanged", async () => {
    const before = snapshot(src);
    const vault = join(dir, "Notes");
    const ctx = new Context({ cacheDir: join(dir, "cache") });
    await init.run(ctx, init.input.parse({ path: vault, service: false }));
    ctx.close();
    const c = new Context({ vault, cacheDir: join(dir, "cache") });
    try {
      const beforeVault = snapshot(vault);
      const input = migrate.input.parse({ path: src, from: "keep" });
      const report = await migrate.run(c, input);
      expect(report).toMatchObject({ from: "keep", counts: { notes: 2, files: 1 } });
      expect(migrate.output.parse(report).from).toBe("keep");
      expect(migrate.format?.(report)).toContain("Google Keep export");
      expect(snapshot(vault)).toEqual(beforeVault);
      const done = await migrateApply.run(c, { ...input, token: report.token });
      expect(done.summary).toBe("Imported from Google Keep.md");
      expect(readSettings(c.vault()).settings.migrations[0]?.from).toBe("keep");
      expect(readSettings(c.vault()).settings.migrations[0]?.quiet).toHaveLength(1);
      expect(readFileSync(join(vault, done.summary), "utf8")).toContain(
        "from a Google Keep export",
      );
      expect(readFileSync(join(vault, "Archive/Old ideas.md"), "utf8")).toContain(
        "A quiet archive",
      );
      const note = join(vault, "Market · 菜单.md");
      expect(readFileSync(join(vault, "Market · 菜单 picture.svg"))).toEqual(
        readFileSync(join(src, "Keep/picture.svg")),
      );
      await expect(
        migrateApply.run(c, { ...input, token: (await migrate.run(c, input)).token }),
      ).rejects.toThrow(/imported already/);
      writeFileSync(note, "My later edit\n");
      const undone = await migrateUndo.run(c, { id: done.id });
      expect(undone.kept).toContain("Market · 菜单.md");
      expect(readFileSync(note, "utf8")).toBe("My later edit\n");
      expect(existsSync(join(vault, "Archive/Old ideas.md"))).toBe(false);
      expect(snapshot(src)).toEqual(before);
    } finally {
      c.close();
    }
  });

  it("lapses approval when JSON or its unused HTML companion changes", async () => {
    const vault = join(dir, "Notes");
    const ctx = new Context({ cacheDir: join(dir, "cache") });
    await init.run(ctx, init.input.parse({ path: vault, service: false }));
    ctx.close();
    const c = new Context({ vault, cacheDir: join(dir, "cache") });
    try {
      const input = migrate.input.parse({ path: src, from: "keep" });
      for (const filename of ["Market.json", "Market.html"]) {
        const report = await migrate.run(c, input);
        const path = join(src, "Keep", filename);
        writeFileSync(path, `${readFileSync(path, "utf8")} `);
        await expect(migrateApply.run(c, { ...input, token: report.token })).rejects.toThrow(
          /changed since that report/,
        );
        expect(existsSync(join(vault, "Imported from Google Keep.md"))).toBe(false);
      }
    } finally {
      c.close();
    }
  });

  it("moves labelled-private notes and shared pictures together, resolves a destination clash and imports a zip", async () => {
    note("Private", {
      title: "Private words",
      textContent: "Only here",
      labels: [{ name: "Health" }],
      attachments: [{ filePath: "picture.svg", mimetype: "image/svg+xml" }],
    });
    const zip = zipOfFixture();
    const before = readFileSync(zip);
    const vault = join(dir, "Notes");
    const ctx = new Context({ cacheDir: join(dir, "cache") });
    await init.run(ctx, init.input.parse({ path: vault, service: false }));
    ctx.close();
    writeFileSync(join(vault, "Market · 菜单.md"), "Existing note\n");
    const c = new Context({ vault, cacheDir: join(dir, "cache") });
    try {
      const input = migrate.input.parse({ path: zip, from: "keep" });
      const report = await migrate.run(c, input);
      expect(report.counts.private).toBe(2);
      expect(migrate.format?.(report)).toContain("Reminders stay as properties only");
      const done = await migrateApply.run(c, { ...input, token: report.token });
      expect(readFileSync(join(vault, "Market · 菜单.md"), "utf8")).toBe("Existing note\n");
      const publicNote = readFileSync(join(vault, "Market · 菜单 2.md"), "utf8");
      const names = c.index().nameData();
      const link = parseNote("Market · 菜单 2.md", publicNote).links.find((l) => l.embed);
      expect(link).toBeDefined();
      expect(
        new LinkResolver(names.files, names.notes).resolve(link as never, "Market · 菜单 2.md").to,
      ).toBe("Private/Market · 菜单 picture.svg");
      expect(existsSync(join(vault, "Private/Private words.md"))).toBe(true);
      expect(readFileSync(join(vault, "Imported from Google Keep.csv"), "utf8")).not.toContain(
        "Private.json",
      );
      const undone = await migrateUndo.run(c, { id: done.id });
      expect(undone.kept).toEqual([]);
      expect(readFileSync(zip)).toEqual(before);
    } finally {
      c.close();
    }
  });

  it("rolls back when an original JSON changes after planning and before copying", async () => {
    const vault = join(dir, "Notes");
    const ctx = new Context({ cacheDir: join(dir, "cache") });
    await init.run(ctx, init.input.parse({ path: vault, service: false }));
    ctx.close();
    const c = new Context({ vault, cacheDir: join(dir, "cache") });
    try {
      const got = planFor(c, { path: src, from: "keep" });
      try {
        writeFileSync(join(src, "Keep/Market.json"), '{"title":"Replaced"}');
        const { applyPlan } = await import("./apply.ts");
        await expect(applyPlan(c, got.plan, { ...got, from: "keep" })).rejects.toThrow(
          /changed since the report/,
        );
        expect(existsSync(join(vault, "Archive/Old ideas.md"))).toBe(false);
        expect(readSettings(c.vault()).settings.migrations[0]?.undone).toBe(true);
      } finally {
        got.close();
      }
    } finally {
      c.close();
    }
  });
});
