import {
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Context } from "../commands/context.ts";
import { init } from "../commands/init.ts";
import { migrate, migrateApply, migrateUndo, planFor } from "../commands/migrate-commands.ts";
import { reminders } from "../tasks/reminders.ts";
import { readSettings } from "../vault/settings.ts";
import { makeZip } from "./make-zip.ts";
import { parseXml } from "./xml.ts";

const FIXTURE = join(import.meta.dirname, "../../../../fixtures/migrate/evernote");
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-evernote-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const xml = (body: string, extra = "") =>
  `<en-export><note><title>Note</title><content><![CDATA[<en-note>${body}</en-note>]]></content>${extra}</note></en-export>`;
async function read(contents: string, name = "Notebook.enex") {
  const path = join(dir, name);
  writeFileSync(path, contents);
  return (await import("./evernote.ts")).readEvernote(path);
}
const text = (n: Awaited<ReturnType<typeof read>>, path: string) =>
  n.read(n.listing.files.find((f) => f.path === path) as never).toString("utf8");

describe("Evernote exports", () => {
  it("converts ENML, checklists, tables and resources, with dates and exact tags", async () => {
    const n = (await import("./evernote.ts")).readEvernote(join(FIXTURE, "Projects.enex"));
    const t = text(n, "Projects/Plan 中文.md");
    expect(t).toContain("# A calm page");
    expect(t).toContain("English 与中文 & words.");
    expect(t).toContain("- First\n  - Nested");
    expect(t).toContain("- [x] Done");
    expect(t).toContain("- [ ] Call tomorrow");
    expect(t).toContain("| Name | State |\n| --- | --- |\n| Paper | - [ ] Read |");
    expect(t).toContain("![[Projects/Plan 中文 files/picture.png|300]]");
    expect(t).toContain('created: "2026-01-02T03:04:05.000Z"');
    expect(t).toContain('modified: "2026-10-25T10:11:12.000Z"');
    expect(t).toContain('tags: ["研究","two words"]');
    expect(t).toContain('source: "evernote"');
    expect(t).toContain('"reminder-time":"20310101T090000Z"');
    expect(n.read(n.listing.files.find((f) => f.path.endsWith("picture.png")) as never)).toEqual(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAIAAAAECAIAAAArjXluAAAAEElEQVR4nGPoWHUGiBiwUQDdHA/xTDod2AAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    expect(n.refused.some((r) => /inferred/.test(r.why))).toBe(true);
  });

  it("maps explicit stacks and cross-file identities without guessing from duplicate titles", async () => {
    const n = (await import("./evernote.ts")).readEvernote(FIXTURE);
    expect(text(n, "Projects/Plan 中文.md")).toContain("[[Work/Reading/Plan 中文|Other]]");
    expect(text(n, "Work/Reading/Plan 中文.md")).toContain("[Unresolved](<evernote:///view/");
    expect(n.unresolved).toHaveLength(1);
    expect(n.origin.get("Work/Reading/Plan 中文.md")).toContain("Other.enex#note-1");
  });

  it("keeps duplicate and absent GUID links unresolved, even when the label matches a title", async () => {
    const note =
      "<note><title>Note</title><guid>11111111-1111-1111-1111-111111111111</guid><content><![CDATA[<en-note>Body</en-note>]]></content></note>";
    const n = await read(
      `<en-export>${note}${note}<note><content><![CDATA[<en-note><a href="evernote:///view/1/s1/11111111-1111-1111-1111-111111111111/">Note</a></en-note>]]></content></note></en-export>`,
    );
    expect(n.listing.files.filter((f) => f.path.endsWith(".md"))).toHaveLength(3);
    expect(n.unresolved).toHaveLength(1);
    expect(text(n, "Notebook/Untitled.md")).not.toContain("[[");
  });

  it("keeps ciphertext and its attributes as a plain marked block and defaults the note to Private", async () => {
    const n = await read(
      xml(
        '<p>Before</p><en-crypt cipher="AES" hint="not a command">YWJj\nZGVm</en-crypt><p>After</p>',
      ),
    );
    const t = text(n, "Private/Notebook/Note.md");
    expect(t).toContain("Encrypted Evernote text (not decrypted)");
    expect(t).toContain('cipher="AES" hint="not a command"');
    expect(t).toContain("YWJj\nZGVm");
    expect(t).toContain("Before");
    expect(t).toContain("After");
  });

  it("sanitises hostile HTML, keeps literal Markdown literal, and never loads references", async () => {
    const n = await read(
      xml(
        '<script>bad()</script><div onclick="bad()" style="position:fixed"># literal [[Other]]</div><img src="https://example.com/tracker"/><a href="javascript:bad()">click</a><a href="file:///secret">local</a><iframe src="https://example.com"/>',
      ),
    );
    const t = text(n, "Notebook/Note.md");
    expect(t).toContain("\\# literal \\[\\[Other\\]\\]");
    expect(t).not.toMatch(
      /<script|<iframe|javascript:|file:|https:\/\/example.com|onclick|position:fixed/,
    );
    expect(n.refused.some((r) => /sanitis/.test(r.why))).toBe(true);
  });

  it.each([
    '<!DOCTYPE en-export [<!ENTITY x SYSTEM "file:///secret">]><en-export>&x;</en-export>',
    "<en-export>&unknown;</en-export>",
    "<en-export><note></en-export>",
    `<en-export>${"<x>".repeat(70)}${"</x>".repeat(70)}</en-export>`,
  ])(
    "refuses entity declarations, unknown entities, broken XML and excessive depth: %s",
    async (content) => {
      expect(() => parseXml(content)).toThrow();
    },
  );

  it("retains preformatted whitespace, long fences, list spacing and links inside tables", async () => {
    const ticks = "`x".repeat(150_000);
    const n = await read(
      xml(
        `<p>Before</p><pre>  first\n    second\n- - [ ] literal\n${ticks}</pre><p>After</p><p>1. literal</p><table><tr><td><a href="evernote:///view/1/s1/11111111-1111-1111-1111-111111111111/">Self</a></td></tr></table>`,
        "<guid>11111111-1111-1111-1111-111111111111</guid>",
      ),
    );
    const t = text(n, "Notebook/Note.md");
    expect(t).toContain(`  first\n    second\n- - [ ] literal\n${ticks}`);
    expect(t).toContain("1\\. literal");
    expect(t).toContain("| [[Notebook/Note\\|Self]] |");
    expect(t.includes("\n\n\n\n")).toBe(false);
  });

  it("preserves unsupported note Tasks, recognises encoded ENML and keeps resource names inert", async () => {
    const n = await read(
      '<en-export><note><title>Encoded</title><content>&lt;en-note&gt;&lt;p&gt;Words&lt;/p&gt;&lt;/en-note&gt;</content><task><title>Assign it</title><due>20310101T090000Z</due></task><resource><data encoding="base64">aGk=</data><mime>text/plain</mime><resource-attributes><file-name>AGENTS.md</file-name></resource-attributes></resource></note></en-export>',
    );
    const t = text(n, "Notebook/Encoded.md");
    expect(t).toContain("Words");
    expect(t).toContain("<task><title>Assign it</title>");
    expect(n.listing.files.map((f) => f.path)).toContain("Notebook/Encoded files/AGENTS.md.bin");
    expect(t).not.toMatch(/created:|modified:/);
    expect(n.refused.some((r) => /Task metadata/.test(r.why))).toBe(true);
  });

  it("preserves repeated, unnamed and unreferenced resources without trusting the claimed hash", async () => {
    const resource = (name: string, data: string) =>
      `<resource><data encoding="base64" hash="bad">${data}</data><mime>application/pdf</mime><resource-attributes><file-name>${name}</file-name></resource-attributes></resource>`;
    const n = await read(
      xml(
        '<en-media hash="49F68A5C8493EC2C0BF489821C21FC3B"/> <en-media hash="49f68a5c8493ec2c0bf489821c21fc3b"/>',
        resource("paper.pdf", "aGk=") + resource("paper.pdf", "Ynll") + resource("", "eA=="),
      ),
    );
    expect(n.listing.files).toHaveLength(4);
    expect(
      text(n, "Notebook/Note.md").match(/\[\[Notebook\/Note files\/paper.pdf\]\]/g),
    ).toHaveLength(2);
    expect(n.read(n.listing.files.find((f) => f.path.endsWith("paper 2.pdf")) as never)).toEqual(
      Buffer.from("bye"),
    );
    expect(n.listing.files.some((f) => /[0-9a-f]{32}\.pdf$/.test(f.path))).toBe(true);
  });

  it("reads ENML named character references without accepting custom XML entities", async () => {
    const n = await read(xml("<p>&eacute; &mdash; &copy;</p>"));
    expect(text(n, "Notebook/Note.md")).toContain("é — ©");
    expect(() => parseXml("<en-export>&eacute;</en-export>")).toThrow();
    expect(() => parseXml("<en-note>&notAReal;</en-note>", true)).toThrow();
  });

  it.skipIf(sep === "\\")(
    "refuses an export that is not downloaded before reading it",
    async () => {
      const path = join(dir, "Cloud.enex");
      writeFileSync(path, "");
      truncateSync(path, 100);
      expect(lstatSync(path).blocks).toBe(0);
      const { readEvernote } = await import("./evernote.ts");
      expect(() => readEvernote(path)).toThrow(/download/i);
    },
  );

  it("recognises the export extension without depending on its case", async () => {
    const n = await read(xml("Words"), "Book.ENEX");
    expect(text(n, "Book/Note.md")).toContain("Words");
  });

  it("keeps long Unicode names portable and image extensions usable", async () => {
    const name = "测".repeat(100);
    const n = await read(
      xml(
        '<en-media hash="49f68a5c8493ec2c0bf489821c21fc3b"/>',
        `<resource><data encoding="base64">aGk=</data><mime>image/png</mime><resource-attributes><file-name>${name}.png</file-name></resource-attributes></resource><resource><data encoding="base64">eA==</data><mime>image/png</mime><resource-attributes><file-name>scan</file-name></resource-attributes></resource>`,
      ).replace("<title>Note</title>", `<title>${name}</title>`),
    );
    expect(
      n.listing.files.every((f) =>
        f.path.split("/").every((part) => Buffer.byteLength(part) <= 180),
      ),
    ).toBe(true);
    expect(n.listing.files.filter((f) => f.path.endsWith(".png"))).toHaveLength(2);
    expect(n.listing.files.some((f) => f.path.endsWith("scan.png"))).toBe(true);
  });

  it("caps input before reading, decoded resources and generated file counts", async () => {
    const { LIMITS } = await import("./source.ts");
    const old = { ...LIMITS };
    try {
      LIMITS.input = 50;
      await expect(read(xml("a".repeat(100)))).rejects.toThrow(/large/i);
      LIMITS.input = old.input;
      LIMITS.attachment = 1;
      await expect(
        read(
          xml(
            "",
            '<resource><data encoding="base64">aGk=</data><mime>text/plain</mime></resource>',
          ),
        ),
      ).rejects.toThrow(/large/i);
      LIMITS.attachment = old.attachment;
      LIMITS.note = 1;
      await expect(read(xml("Words"))).rejects.toThrow(/large/i);
      LIMITS.note = old.note;
      LIMITS.nodes = 5;
      await expect(read(xml("Words"))).rejects.toThrow(/many/i);
      LIMITS.nodes = old.nodes;
      LIMITS.files = 1;
      await expect(
        read(
          xml(
            "",
            '<resource><data encoding="base64">aGk=</data><mime>text/plain</mime></resource>',
          ),
        ),
      ).rejects.toThrow(/many/i);
    } finally {
      Object.assign(LIMITS, old);
    }
  });

  it("reports invalid base64, missing media and unsupported Tasks without silently losing their data", async () => {
    const n = await read(
      xml(
        '<en-media hash="deadbeef"/><en-task><title>Assign it</title><recurrence>weekly</recurrence></en-task>',
        '<resource><data encoding="base64">!!</data><mime>image/png</mime></resource>',
      ),
    );
    expect(text(n, "Notebook/Note.md")).toContain("Missing Evernote resource");
    expect(text(n, "Notebook/Note.md")).toContain("Assign it");
    expect(n.refused.map((r) => r.why).join()).toMatch(/base64/);
    expect(n.refused.map((r) => r.why).join()).toMatch(/Task/);
  });

  it("refuses resource names and supplied folders that escape before making them portable", async () => {
    const n = await read(
      xml(
        "",
        '<resource><data encoding="base64">aGk=</data><mime>text/plain</mime><resource-attributes><file-name>../escape.txt</file-name></resource-attributes></resource>',
      ),
    );
    expect(n.listing.files).toHaveLength(1);
    expect(n.refused.some((r) => /name/.test(r.why))).toBe(true);
    await expect(
      read('<en-export notebook="../escape"><note><title>N</title></note></en-export>'),
    ).rejects.toThrow(/folder/i);
  });

  it("binds approval to archive bytes even when only an excluded entry changes", async () => {
    const path = join(dir, "Export.zip");
    const { readEvernote } = await import("./evernote.ts");
    const zip = (ignored: string) =>
      makeZip([
        { name: "Book.enex", data: xml("Words") },
        { name: "extra.txt", data: ignored },
      ]);
    writeFileSync(path, zip("first"));
    const before = readEvernote(path).approval?.[0]?.text;
    writeFileSync(path, zip("other"));
    expect(readEvernote(path).approval?.[0]?.text).not.toBe(before);
  });

  it("uses the checked zip reader and never follows source symlinks", async () => {
    const path = join(dir, "Export.zip");
    writeFileSync(
      path,
      makeZip([
        { name: "Book.enex", data: xml("Safe") },
        { name: "../bad.enex", data: xml("Bad") },
        { name: "link.enex", data: xml("Bad"), link: true },
      ]),
    );
    const { readEvernote } = await import("./evernote.ts");
    const n = readEvernote(path);
    expect(n.listing.files).toHaveLength(1);
    expect(n.refused).toHaveLength(3);
    symlinkSync(path, join(dir, "link.zip"));
    expect(() => readEvernote(join(dir, "link.zip"))).toThrow(/link/i);
  });
});

describe("Evernote report, apply and undo", { timeout: 30_000 }, () => {
  it("uses the shared flow, refuses changed source approval, keeps later edits, and leaves exports unchanged", async () => {
    expect(migrate.input.parse({ from: "evernote", path: dir }).from).toBe("evernote");
    const src = join(dir, "export");
    cpSync(FIXTURE, src, { recursive: true });
    const before = readFileSync(join(src, "Projects.enex"));
    const vault = join(dir, "Notes");
    const home = process.env.HOME;
    process.env.HOME = dir;
    let c = new Context({ cacheDir: join(dir, "cache") });
    try {
      await init.run(c, init.input.parse({ path: vault, service: false }));
      c.close();
      c = new Context({ vault, cacheDir: join(dir, "cache") });
      const report = await migrate.run(c, migrate.input.parse({ from: "evernote", path: src }));
      expect(report.from).toBe("evernote");
      expect(existsSync(join(vault, "Projects"))).toBe(false);
      writeFileSync(
        join(src, "Projects.enex"),
        before.toString().replace('version="10"', 'version="11"'),
      );
      await expect(
        migrateApply.run(
          c,
          migrateApply.input.parse({ from: "evernote", path: src, token: report.token }),
        ),
      ).rejects.toThrow(/changed/);
      writeFileSync(join(src, "Projects.enex"), before);
      const got = planFor(c, migrate.input.parse({ from: "evernote", path: src }));
      writeFileSync(join(src, "Projects.enex"), `${before}\n`);
      expect(() => got.read(got.listing.files[0] as never)).toThrow(/changed/);
      got.close();
      writeFileSync(join(src, "Projects.enex"), before);
      const done = await migrateApply.run(
        c,
        migrateApply.input.parse({ from: "evernote", path: src, token: report.token }),
      );
      expect(done.summary).toBe("Imported from Evernote.md");
      expect(readFileSync(join(vault, done.summary), "utf8")).toContain("an Evernote export");
      expect(readSettings(c.vault()).settings.migrations.at(-1)?.from).toBe("evernote");
      expect(reminders(c.vault(), c.index())).toEqual([]);
      const note = join(vault, "Projects/Plan 中文.md");
      writeFileSync(note, `${readFileSync(note, "utf8")}\nLater words.\n`);
      const undone = await migrateUndo.run(c, { id: done.id });
      expect(undone.kept).toContain("Projects/Plan 中文.md");
      expect(existsSync(join(vault, "Work/Reading/Plan 中文.md"))).toBe(false);
      expect(readFileSync(note, "utf8")).toContain("Later words.");
      expect(readFileSync(join(src, "Projects.enex"))).toEqual(before);
    } finally {
      c.close();
      process.env.HOME = home;
    }
  });
});
