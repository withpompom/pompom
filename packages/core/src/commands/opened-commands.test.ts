// biome-ignore-all lint/suspicious/noExplicitAny: command output is read loosely in these tests

// Any Markdown file's commands: `pompom open <path>` makes a grant at the terminal; the opened
// commands act on grants by id, for the terminal and Pompom's own pages, never outside clients.
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listFolder } from "../opened/files.ts";
import { makeGrant } from "../opened/grants.ts";
import { ownPlacesFor } from "../opened/open.ts";
import { searchOpened } from "../opened/search.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import { folderNameOf, folderPart, listedPart, NOT_LISTED } from "./opened-commands.ts";
import { allows } from "./registry.ts";

// test/setup.ts sets this for every file: put that value back, never delete it (platform/test-guard.ts).
const grantsDirBefore = process.env.POMPOM_GRANTS_DIR;

let dir: string;
let ctx: Context | undefined;
const VAULT_ID = "0123456789abcdef";

async function run(
  name: string,
  input: Record<string, unknown>,
  client: "cli" | "browser" = "cli",
  now = Date.UTC(2026, 10, 1),
): Promise<Record<string, any>> {
  ctx?.close();
  ctx = new Context({
    vault: join(dir, "vault"),
    cacheDir: join(dir, "cache"),
    now,
    client,
    cwd: dir,
  });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return (await command.run(ctx, command.input.parse(input))) as Record<string, any>;
}
async function refusal(p: Promise<unknown>): Promise<any> {
  try {
    await p;
  } catch (error) {
    return error;
  }
  throw new Error("it did not refuse");
}

function refusalOf(fn: () => unknown): any {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("it did not refuse");
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-opened-cmd-")));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  mkdirSync(join(dir, "vault", "Notes"), { recursive: true });
  writeFileSync(join(dir, "vault", "pompom.yaml"), `version: 1\nid: ${VAULT_ID}\n`);
  writeFileSync(join(dir, "vault", "Notes", "Plan.md"), "# Plan\n");
  mkdirSync(join(dir, "project", "docs"), { recursive: true });
  writeFileSync(join(dir, "project", "README.md"), "# Project\r\n\r\nWords\r\n");
  writeFileSync(join(dir, "project", "docs", "Guide.md"), "# Guide\n");
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  rmSync(dir, { recursive: true, force: true });
  process.env.POMPOM_GRANTS_DIR = grantsDirBefore;
});

describe("search in a cloud folder (macOS's flag decides what is read)", () => {
  // Only the Mac has these flags. A compressed file has no blocks, just as a file in the cloud has none.
  it.runIf(process.platform === "darwin")(
    "reads a compressed file, not one still in the cloud or one macOS cannot tell about",
    () => {
      const home = join(dir, "home");
      const root = join(home, "Library", "Mobile Documents", "com~apple~CloudDocs", "Notes");
      mkdirSync(root, { recursive: true });
      const words = { squeezed: "kestrel", cloud: "ibex", unsure: "marten" };
      for (const [name, word] of Object.entries(words))
        writeFileSync(join(root, `${name}.md`), `# ${name}\n\nThe ${word} went by.\n`);
      const { grant } = makeGrant(VAULT_ID, { kind: "folder", path: root, by: "cli" });
      const guard = {
        own: { ...ownPlacesFor(join(dir, "vault"), join(dir, "cache")), home },
        terminal: false,
      };
      const flags = new Map([
        [join(root, "squeezed.md"), 0x20],
        [join(root, "cloud.md"), 0x40000000],
      ]);
      const asked: string[][] = [];
      let clock = 1_000_000;
      const blocks = new Map<string, number>();
      const look = {
        now: () => clock,
        lstat: (p: string) => Object.assign(lstatSync(p), { blocks: blocks.get(p) ?? 0 }),
        flagsOfMany: (reals: string[]) => {
          asked.push(reals);
          return new Map(reals.flatMap((r) => (flags.has(r) ? [[r, flags.get(r) as number]] : [])));
        },
      } as const;
      const search = (q: string) =>
        searchOpened(join(dir, "cache"), grant, guard, root, q, 50, look).hits.map((h) => h.file);
      expect(search(words.squeezed)).toEqual(["squeezed.md"]);
      expect(search(words.cloud)).toEqual([]);
      expect(search(words.unsure)).toEqual([]);
      // Each is still found by its name.
      expect(search("cloud")).toEqual(["cloud.md"]);
      expect(search("unsure")).toEqual(["unsure.md"]);
      // Within the minute macOS is not asked again about what it has answered, at every key.
      flags.set(join(root, "cloud.md"), 0x20);
      asked.length = 0;
      expect(search(words.cloud)).toEqual([]);
      expect(asked).toEqual([]);
      // Then it is: downloaded and compressed since, it is read. The one already read is not asked.
      clock += 60_000;
      expect(search(words.cloud)).toEqual(["cloud.md"]);
      expect(asked.flat().sort()).toEqual([join(root, "cloud.md"), join(root, "unsure.md")]);
      // A file that has blocks now is here: read at once, with no question.
      blocks.set(join(root, "unsure.md"), 8);
      asked.length = 0;
      clock += 1;
      expect(search(words.unsure)).toEqual(["unsure.md"]);
      expect(asked).toEqual([]);
    },
  );
});

describe("search when a file cannot be read", () => {
  // Windows has no such permissions, and root reads past them.
  const noBar = process.platform === "win32" || process.getuid?.() === 0;
  it.skipIf(noBar)("finds it by name, and reads it once it can", () => {
    const root = join(dir, "open");
    mkdirSync(root, { recursive: true });
    const file = join(root, "locked.md");
    writeFileSync(file, "# locked\n\nThe ocelot went by.\n");
    const { grant } = makeGrant(VAULT_ID, { kind: "folder", path: root, by: "cli" });
    const guard = { own: ownPlacesFor(join(dir, "vault"), join(dir, "cache")), terminal: false };
    const search = (q: string) =>
      searchOpened(join(dir, "cache"), grant, guard, root, q, 50).hits.map((h) => h.file);
    chmodSync(file, 0o000);
    try {
      expect(search("ocelot")).toEqual([]);
      expect(search("locked")).toEqual(["locked.md"]);
    } finally {
      chmodSync(file, 0o644);
    }
    expect(search("ocelot")).toEqual(["locked.md"]);
  });
});

describe("search in a slow cloud folder", () => {
  it.runIf(process.platform === "darwin")(
    "reaches every file in the end, when macOS answers for only one at each asking",
    () => {
      const home = join(dir, "home");
      const root = join(home, "Library", "Mobile Documents", "com~apple~CloudDocs", "Slow");
      mkdirSync(root, { recursive: true });
      for (const n of ["a", "b", "c"])
        writeFileSync(join(root, `${n}.md`), `# ${n}\n\nThe word${n} went by.\n`);
      const { grant } = makeGrant(VAULT_ID, { kind: "folder", path: root, by: "cli" });
      const guard = {
        own: { ...ownPlacesFor(join(dir, "vault"), join(dir, "cache")), home },
        terminal: false,
      };
      let clock = 1_000_000;
      const look = {
        now: () => clock,
        lstat: (p: string) => Object.assign(lstatSync(p), { blocks: 0 }),
        // The limit runs out after the first file asked: the rest stay unknown. The file "a" is
        // first in the listing and stays in the cloud, so it would be first at every asking.
        flagsOfMany: (reals: string[]) => {
          const one = reals[0] as string;
          return new Map([[one, one.endsWith("a.md") ? 0x40000000 : 0x20]]);
        },
      } as const;
      const found = (word: string) =>
        searchOpened(join(dir, "cache"), grant, guard, root, word, 50, look).hits.length;
      for (let i = 0; i < 12; i++) {
        found("worda");
        clock += 60_000;
      }
      expect([found("worda"), found("wordb"), found("wordc")]).toEqual([0, 1, 1]);
    },
  );
});

describe("Desk's Outside the vault (8 November 2026)", () => {
  it("lists what was opened most recently first", async () => {
    const a = (await run("open", { path: "project/README.md" })).opened.grant.id as string;
    const b = (await run("open", { path: "project/docs/Guide.md" })).opened.grant.id as string;
    const later = Date.UTC(2026, 10, 1, 1);
    await run("recent record", { kind: "outside", path: b, tab: "tab-12345" }, "browser", later);
    const tab = await run("at-hand", {}, "browser", later);
    expect(tab.outside.map((g: { id: string }) => g.id)).toEqual([b, a]);
    expect(tab.outside[0].name).toBe("Guide.md");
    // Recent is what the asker asks for: left out by name, it does not list them.
    const skipped = await run("at-hand", { skip: ["outside"] });
    expect(skipped.recent.some((r: { what: string }) => r.what === "outside")).toBe(false);
  });
});

describe("the opened commands (markdown-reader-plan, Commands)", () => {
  it("a save whose answer was lost goes on from itself when tried again, in a file with Windows line ends", async () => {
    const file = join(dir, "project", "README.md");
    const { id } = (await run("open", { path: "project/README.md" })).opened.grant;
    const r = await run("opened read", { id }, "browser");
    const named = { id, hash: r.hash, save: "0".repeat(32) };
    await run("opened write", { ...named, text: "# Project\n\nMore\n" }, "browser");
    await run("opened write", { ...named, attempt: 2, text: r.text }, "browser");
    expect(readFileSync(file, "utf8")).toBe("# Project\r\n\r\nWords\r\n");
  });

  it("opens a file at the terminal, reads it, saves it byte for byte, and keeps the version it replaced", async () => {
    const o = await run("open", { path: "project/README.md" });
    expect(o.opened.made).toBe(true);
    expect(o.opened.grant).toMatchObject({ kind: "file", name: "README.md", readOnly: false });
    const id = o.opened.grant.id;
    const again = await run("open", { path: join(dir, "project", "README.md") });
    expect(again.opened).toMatchObject({ made: false, grant: { id } });

    const r = await run("opened read", { id }, "browser");
    expect(r.text).toBe("# Project\n\nWords\n");
    const w = await run(
      "opened write",
      { id, text: "# Project\n\nMore words\n", hash: r.hash, save: "1".repeat(32) },
      "browser",
    );
    expect(readFileSync(join(dir, "project", "README.md"), "utf8")).toBe(
      "# Project\r\n\r\nMore words\r\n",
    );
    // The old hash no longer saves.
    const stale = await refusal(run("opened write", { id, text: "x\n", hash: r.hash }, "browser"));
    expect(stale.code).toBe("conflict");
    // Nor under another name than the save that was made.
    const named = { id, hash: r.hash, save: "0".repeat(32) };
    const other = await refusal(run("opened write", { ...named, text: "x\n" }, "browser"));
    expect(other.code).toBe("conflict");

    const v = await run("opened versions", { id }, "browser");
    expect(v.versions).toHaveLength(1);
    await run("opened restore", { id, version: v.versions[0].version, hash: w.hash }, "browser");
    expect(readFileSync(join(dir, "project", "README.md"), "utf8")).toBe(
      "# Project\r\n\r\nWords\r\n",
    );
    // Putting back was itself a save: the version it replaced is kept too.
    expect((await run("opened versions", { id }, "browser")).versions).toHaveLength(2);
  });

  it("opens a file inside the vault as its note, with no grant", async () => {
    const o = await run("open", { path: "vault/Notes/Plan.md" });
    expect(o.opened).toEqual({ note: "Notes/Plan.md" });
    expect((await run("opened list", {})).grants).toEqual([]);
  });

  it("refuses folders it may never open, and says why", async () => {
    const e = await refusal(run("open", { path: "vault" }));
    expect(e.message).toMatch(/inside your vault/);
    const f = await refusal(run("open", { path: "." }));
    expect(f.message).toMatch(/holds your vault/);
    const missing = await refusal(run("open", { path: "nowhere.md" }));
    expect(missing.code).toBe("not_found");
  });

  it("works in a folder: files inside it, a new file, never one outside", async () => {
    const id = (await run("open", { path: "project" })).opened.grant.id;
    expect((await run("opened read", { id, file: "docs/Guide.md" })).text).toBe("# Guide\n");
    expect(await run("opened files", { id }, "browser")).toEqual({
      files: ["README.md", "docs/Guide.md"],
      capped: false,
      folder: "",
      folders: [{ name: "docs", count: 1 }],
    });
    await run("opened new", { id, file: "docs/New.md", text: "# New\n" }, "browser");
    expect(readFileSync(join(dir, "project", "docs", "New.md"), "utf8")).toBe("# New\n");
    const twice = await refusal(run("opened new", { id, file: "docs/New.md" }, "browser"));
    expect(twice.message).toMatch(/already there/);
    const out = await refusal(run("opened read", { id, file: "../vault/Notes/Plan.md" }));
    expect(out.code).toBe("refused");
  });

  it("searches an opened folder by its own index, built on the first search and kept up to date", async () => {
    writeFileSync(
      join(dir, "project", "docs", "Notes.md"),
      "# 训练笔记\n\n模型训练的步骤，and the setupGuide.\n",
    );
    mkdirSync(join(dir, "project", ".hidden"));
    writeFileSync(join(dir, "project", ".hidden", "Secret.md"), "# Guide hidden\n");
    const id = (await run("open", { path: "project" })).opened.grant.id;
    const index = join(dir, "cache", "opened-search", `${id}.db`);
    // Opening builds nothing: the index comes with the first search.
    expect(existsSync(index)).toBe(false);
    const first = await run("opened search", { id, query: "guide" }, "browser");
    expect(existsSync(index)).toBe(true);
    // Hidden files are never indexed; the vault's notes never appear.
    expect(first.hits.map((h: any) => h.file).sort()).toEqual(["docs/Guide.md", "docs/Notes.md"]);
    expect(first.hits[0]).toMatchObject({ file: "docs/Guide.md", title: "Guide" });
    expect((await run("opened search", { id, query: "plan" })).hits).toEqual([]);
    // Chinese by words and by character pairs, with the file's own words in the passage.
    const zh = await run("opened search", { id, query: "训练" }, "browser");
    expect(zh.hits).toHaveLength(1);
    expect(zh.hits[0]).toMatchObject({ file: "docs/Notes.md", title: "训练笔记" });
    expect(zh.hits[0].excerpt).toContain("模型训练的步骤");
    // A changed file is read again; a removed one leaves the index.
    writeFileSync(join(dir, "project", "README.md"), "# Project\n\nNow about kites\n");
    expect(
      (await run("opened search", { id, query: "kites" })).hits.map((h: any) => h.file),
    ).toEqual(["README.md"]);
    rmSync(join(dir, "project", "docs", "Guide.md"));
    expect(
      (await run("opened search", { id, query: "guide" })).hits.map((h: any) => h.file),
    ).toEqual(["docs/Notes.md"]);
    // A file grant has nothing to search; closing the grant removes its index.
    const one = (await run("open", { path: "project/README.md" })).opened.grant.id;
    expect((await refusal(run("opened search", { id: one, query: "x" }))).code).toBe("refused");
    await run("opened close", { id }, "browser");
    expect(existsSync(index)).toBe(false);
  });

  it("makes no new file inside an Obsidian vault, found at opening or made later, however deep (Codex 5)", async () => {
    mkdirSync(join(dir, "project", ".obsidian"));
    const id = (await run("open", { path: "project" })).opened.grant.id;
    const e = await refusal(run("opened new", { id, file: "docs/New.md" }, "browser"));
    expect(e.message).toMatch(/Obsidian vault/);
    mkdirSync(join(dir, "other", "inner", ".obsidian"), { recursive: true });
    const later = (await run("open", { path: "other" })).opened.grant.id;
    expect((await run("opened new", { id: later, file: "Top.md" }, "browser")).file).toBe("Top.md");
    const deep = await refusal(run("opened new", { id: later, file: "inner/New.md" }, "browser"));
    expect(deep.message).toMatch(/Obsidian vault/);
    expect(existsSync(join(dir, "other", "inner", "New.md"))).toBe(false);
  });

  it("renders an opened file by the notes' renderer, its links reaching only inside the grant", async () => {
    writeFileSync(join(dir, "outside.md"), "# Outside\n");
    writeFileSync(join(dir, "project", "docs", "shot.png"), "png");
    writeFileSync(
      join(dir, "project", "docs", "Guide.md"),
      "# Guide\n\nSee [the readme](../README.md), [[Notes]], ![](shot.png) and [out](../../outside.md).\n\n![[Notes]]\n",
    );
    writeFileSync(join(dir, "project", "docs", "Notes.md"), "# Notes\n\nEmbedded words here.\n");
    const id = (await run("open", { path: "project" })).opened.grant.id;
    const r = await run("opened render", { id, file: "docs/Guide.md" }, "browser");
    expect(r).toMatchObject({
      file: "docs/Guide.md",
      title: "Guide",
      source: { text: expect.stringContaining("# Guide") },
    });
    expect(r.where).toMatch(/project[\\/]docs$/);
    expect(r.html).toContain(`#/opened/${id}/README.md`);
    expect(r.html).toContain(`#/opened/${id}/docs/Notes.md`);
    expect(r.html).toContain(`/opened-file/${id}/docs/shot.png`);
    expect(r.html).toContain("Embedded words here.");
    // Nothing outside is linked or read, and no real path is in the page: the link out carries
    // only its own words, from the grant's place, for macOS's panel (step 3, part 3).
    expect(r.html).not.toMatch(/href="[^"]*outside\.md"/);
    expect(r.html).toContain('data-out="../outside.md"');
    expect(r.html).not.toContain(dir);
    const out = r.links.find((l: any) => l.kind === "outside");
    expect(out).toMatchObject({ out: "../outside.md" });
    // Unsaved text renders without reading the file; a file grant links to nothing beside it.
    const t = await run(
      "opened render",
      { id, file: "docs/Guide.md", text: "# Changed\n" },
      "browser",
    );
    expect(t.html).toContain("Changed");
    expect(t.source).toBeUndefined();
    const one = (await run("open", { path: "project/README.md" })).opened.grant.id;
    writeFileSync(join(dir, "project", "README.md"), "# Project\n\n[guide](docs/Guide.md)\n");
    const alone = await run("opened render", { id: one }, "browser");
    expect(alone.html).not.toMatch(/href="[^"]*Guide\.md"/);
    expect(alone.html).toContain('data-out="docs/Guide.md"');
  });

  it("names one file the same each time it is opened, and says nothing of where it is", async () => {
    const place = async (id: string, file?: string) =>
      (await run("opened render", { id, ...(file ? { file } : {}) }, "browser")).place;
    const id = (await run("open", { path: "project" })).opened.grant.id;
    const guide = await place(id, "docs/Guide.md");
    expect(guide).toMatch(/^[0-9a-f]{32}$/);
    expect(await place(id, "README.md")).not.toBe(guide);
    const { top } = await run("opened render", { id, file: "README.md" }, "browser");
    expect(top).toMatch(/^[0-9a-f]{32}$/);
    // The folder's own name comes with the close, so words kept of its files are found and forgotten.
    expect((await run("opened close", { id }, "browser")).top).toBe(top);
    const again = (await run("open", { path: "project" })).opened.grant.id;
    expect(again).not.toBe(id);
    expect(await place(again, "docs/Guide.md")).toBe(guide);
    // By a grant of the file alone too.
    const alone = (await run("open", { path: "project/docs/Guide.md" })).opened.grant.id;
    expect(await place(alone)).toBe(guide);
  });

  it("never offers to make a vault note from a missing link in an opened file", async () => {
    writeFileSync(join(dir, "project", "docs", "Guide.md"), "# Guide\n\nSee [[Not there]].\n");
    const id = (await run("open", { path: "project" })).opened.grant.id;
    const r = await run("opened render", { id, file: "docs/Guide.md" }, "browser");
    expect(r.html).not.toContain("new-note");
    expect(r.links.map((l: any) => l.kind)).toEqual(["missing"]);
  });

  it("brings a copy into the vault, saying which links will lead nowhere, and leaves the file", async () => {
    writeFileSync(
      join(dir, "project", "docs", "Guide.md"),
      "# Guide\n\nSee [the readme](../README.md) and [[Guide]].\n",
    );
    const id = (await run("open", { path: "project" })).opened.grant.id;
    const before = readFileSync(join(dir, "project", "docs", "Guide.md"), "utf8");
    const p = await run("opened bring", { id, file: "docs/Guide.md", preview: true }, "browser");
    expect(p).toEqual({ path: "Guide.md", left: ["README.md"], brought: false, shift: 0 });
    expect(existsSync(join(dir, "vault", "Guide.md"))).toBe(false);
    const b = await run("opened bring", { id, file: "docs/Guide.md", folder: "Notes" }, "browser");
    // Its id property puts four lines on top: a line of the file is that much lower in the copy.
    expect(b).toEqual({ path: "Notes/Guide.md", left: ["README.md"], brought: true, shift: 4 });
    const copy = readFileSync(join(dir, "vault", "Notes", "Guide.md"), "utf8").split("\n");
    expect(copy[2 + b.shift]).toBe("See [the readme](../README.md) and [[Guide]].");
    expect(readFileSync(join(dir, "project", "docs", "Guide.md"), "utf8")).toBe(before);
    // Twice is refused, plainly, never overwriting the note.
    const twice = await refusal(
      run("opened bring", { id, file: "docs/Guide.md", folder: "Notes" }, "browser"),
    );
    expect(twice.code).toBe("conflict");
  });

  it("says how many lines the copy's id puts on top, whatever properties the file already has (Claude's review)", async () => {
    const files: [string, string, number][] = [
      ["Plain.md", "# Plain\n\nThe line.\n", 4],
      ["Props.md", "---\ntitle: Props\n---\n# Props\n\nThe line.\n", 1],
      ["Ided.md", "---\nid: already-here\n---\n# Ided\n\nThe line.\n", 0],
      ["Crlf.md", "---\r\ntitle: Crlf\r\n---\r\n# Crlf\r\n\r\nThe line.\r\n", 1],
    ];
    for (const [name, text] of files) writeFileSync(join(dir, "project", "docs", name), text);
    const id = (await run("open", { path: "project" })).opened.grant.id;
    for (const [name, text, shift] of files) {
      const b = await run("opened bring", { id, file: `docs/${name}`, folder: "Shift" }, "browser");
      expect([name, b.shift]).toEqual([name, shift]);
      const at = text.split(/\r?\n/).indexOf("The line.");
      const copy = readFileSync(join(dir, "vault", "Shift", name), "utf8").split(/\r?\n/);
      expect([name, copy[at + b.shift]]).toEqual([name, "The line."]);
    }
  });

  it("brings a copy into a folder typed in another case, as the disk spells it, and says so first (3 November 2026)", async () => {
    mkdirSync(join(dir, "vault", "Project", "RBN"), { recursive: true });
    const id = (await run("open", { path: "project" })).opened.grant.id;
    const p = await run(
      "opened bring",
      { id, file: "docs/Guide.md", folder: "project/rbn", preview: true },
      "browser",
    );
    expect(p.path).toBe("Project/RBN/Guide.md");
    const b = await run(
      "opened bring",
      { id, file: "docs/Guide.md", folder: "project/rbn" },
      "browser",
    );
    expect(b.path).toBe("Project/RBN/Guide.md");
    expect(existsSync(join(dir, "vault", "Project", "RBN", "Guide.md"))).toBe(true);
  });

  it("shows an opened file in Finder, telling the page nothing of where it is", async () => {
    const id = (await run("open", { path: "project" })).opened.grant.id;
    const page = await run(
      "opened reveal",
      { id, file: "docs/Guide.md", preview: true },
      "browser",
    );
    expect(page).toEqual({ opened: false });
    const cli = await run("opened reveal", { id, file: "docs/Guide.md", preview: true });
    // Finder and Explorer select the file; on Linux the folder that holds it opens.
    expect(cli.command).toContain(
      process.platform === "linux" ? join("project", "docs") : join("project", "docs", "Guide.md"),
    );
    const folder = await run("opened reveal", { id, preview: true });
    expect(folder.command).toContain("project");
    expect((await refusal(run("opened reveal", { id, file: "../vault/Notes/Plan.md" }))).code).toBe(
      "refused",
    );
  });

  it("closes a grant, forgetting its earlier saves when asked", async () => {
    const id = (await run("open", { path: "project/README.md" })).opened.grant.id;
    const r = await run("opened read", { id });
    await run("opened write", { id, text: "changed\n", hash: r.hash });
    expect(await run("opened close", { id, earlier: "forget" }, "browser")).toEqual({
      top: expect.stringMatching(/^[0-9a-f]{32}$/),
      closed: true,
      count: 1,
      ids: [id],
      forgotten: 1,
    });
    const gone = await refusal(run("opened read", { id }));
    expect(gone.code).toBe("not_found");
  });

  // Guarded places are a Mac's alone (step 4 plan, part 1: nothing is guarded off a Mac).
  it.skipIf(process.platform !== "darwin")(
    "keeps the terminal out of a guarded place opened from Finder or the panel",
    async () => {
      // A grant Finder made in Documents (the path need not exist for the refusal).
      const home = (await import("node:os")).userInfo().homedir;
      const g = makeGrant(VAULT_ID, {
        kind: "file",
        path: join(realpathSync.native(home), "Documents", "x.md"),
        by: "finder",
      }).grant;
      const e = await refusal(run("opened read", { id: g.id }, "cli"));
      expect(e.message).toMatch(/read it in Pompom's window/);
      // Desk's list tells the terminal no more than `opened list` does.
      const ids = async (client: "cli" | "browser") =>
        (await run("at-hand", {}, client)).outside.map((o: { id: string }) => o.id);
      expect(await ids("cli")).not.toContain(g.id);
      expect(await ids("browser")).toContain(g.id);
      // Nor by a Recent row. ~/Library exists on every Mac (only its existence is looked at).
      const lib = makeGrant(VAULT_ID, {
        kind: "folder",
        path: join(realpathSync.native(home), "Library"),
        by: "finder",
      }).grant.id;
      await run("recent record", { kind: "outside", path: lib, tab: "tab-12345" }, "browser");
      const recent = async (client: "cli" | "browser") =>
        (await run("recent", {}, client)).rows.map((r: { target: string }) => r.target);
      expect(await recent("browser")).toContain(lib);
      expect(await recent("cli")).not.toContain(lib);
    },
  );

  it("is never open to outside clients, and the browser cannot make a grant", () => {
    for (const c of COMMANDS.filter((c) => c.name.startsWith("opened ") || c.name === "open")) {
      expect(allows(c, "guest"), c.name).toBe(false);
      expect(c.guest, c.name).toBeUndefined();
    }
    const open = COMMANDS.find((c) => c.name === "open");
    // The terminal, and the control socket (Open, docs/markdown-reader-step3-plan.md): never the page.
    expect(open?.clients).toEqual(["cli", "control"]);
    expect(open && allows(open, "browser")).toBe(false);
    // The terminal's runs in its own process; the server runs it only for the control socket.
    expect(open && allows(open, "cli")).toBe(false);
    expect(open && allows(open, "control")).toBe(true);
    // The page can use every opened command through the server, saving included.
    for (const c of COMMANDS.filter((c) => c.name.startsWith("opened ")))
      expect(allows(c, "browser"), c.name).toBe(true);
  });

  it("opens a file inside an Obsidian vault in an opened folder read only, found at every use", async () => {
    const id = (await run("open", { path: "project" })).opened.grant.id;
    mkdirSync(join(dir, "project", "docs", ".obsidian"));
    const r = await run("opened read", { id, file: "docs/Guide.md" });
    expect(r.readOnly).toMatch(/Obsidian vault/);
    const e = await refusal(
      run("opened write", { id, file: "docs/Guide.md", text: "x\n", hash: r.hash }),
    );
    expect(e.message).toMatch(/Obsidian vault/);
    expect(readFileSync(join(dir, "project", "docs", "Guide.md"), "utf8")).toBe("# Guide\n");
  });

  it("refuses text with a carriage return as a usage error", async () => {
    const id = (await run("open", { path: "project/README.md" })).opened.grant.id;
    const r = await run("opened read", { id });
    const e = await refusal(run("opened write", { id, text: "a\r\nb\n", hash: r.hash }));
    expect(e.code).toBe("usage");
  });
});

describe("a folder below an opened folder (outside files plan, Navigating: its own page)", () => {
  const files = (id: string, folder: string) => run("opened files", { id, folder }, "browser");
  const search = (id: string, query: string, folder: string) =>
    run("opened search", { id, query, folder }, "browser");
  const grantOf = async () => (await run("open", { path: "project" })).opened.grant.id as string;
  /** The whole of a refusal: its code, words and data. */
  const whole = (e: any) => ({ name: e.name, code: e.code, message: e.message, data: e.data });
  const NOT = whole(NOT_LISTED());

  it("lists a subfolder: its folders holding Markdown first with their counts, then its files", async () => {
    mkdirSync(join(dir, "project", "docs", "deep", "er"), { recursive: true });
    writeFileSync(join(dir, "project", "docs", "deep", "er", "Down.md"), "# Down\n");
    mkdirSync(join(dir, "project", "docs", "pictures"));
    writeFileSync(join(dir, "project", "docs", "pictures", "a.png"), "");
    mkdirSync(join(dir, "project", "docs", ".hidden"));
    writeFileSync(join(dir, "project", "docs", ".hidden", "Secret.md"), "# Secret\n");
    const id = await grantOf();
    expect(await files(id, "docs")).toEqual({
      files: ["docs/Guide.md", "docs/deep/er/Down.md"],
      capped: false,
      folder: "docs",
      folders: [{ name: "deep", count: 1 }],
    });
    expect((await files(id, "docs/deep")).folders).toEqual([{ name: "er", count: 1 }]);
    expect((await run("opened files", { id }, "browser")).folders).toEqual([
      { name: "docs", count: 2 },
    ]);
  });

  it("gives one answer, whole, for every folder it cannot list: missing, ignored, hidden, empty, a file, a link out, `..`, absolute", async () => {
    writeFileSync(join(dir, "project", ".gitignore"), "secret/\n");
    mkdirSync(join(dir, "project", "secret"));
    writeFileSync(join(dir, "project", "secret", "Plans.md"), "# Plans\n");
    mkdirSync(join(dir, "project", ".hidden"));
    writeFileSync(join(dir, "project", ".hidden", "Note.md"), "# Note\n");
    mkdirSync(join(dir, "project", "empty"));
    writeFileSync(join(dir, "project", "empty", "notes.txt"), "words");
    symlinkSync(join(dir, "vault", "Notes"), join(dir, "project", "out"));
    const id = await grantOf();
    for (const bad of [
      "secret",
      "nowhere",
      ".hidden",
      "empty",
      "docs/Guide.md",
      "out",
      "..",
      "docs/../..",
      "../vault",
      "/etc",
      `${dir}/vault`,
      "docs\\x",
      "docs%2F..%2F..%2Fvault",
    ]) {
      expect(whole(await refusal(files(id, bad))), bad).toEqual(NOT);
      expect(whole(await refusal(search(id, "plans", bad))), bad).toEqual(NOT);
    }
  });

  it("looks for the folder as asked: a link inside a left-out folder, leading to a listed one, is as unknown as a missing folder (Codex recheck)", async () => {
    writeFileSync(join(dir, "project", ".gitignore"), "secret/\n");
    mkdirSync(join(dir, "project", "secret"));
    symlinkSync(join(dir, "project", "docs"), join(dir, "project", "secret", "link"));
    symlinkSync(join(dir, "project", "docs"), join(dir, "project", "alias"));
    const id = await grantOf();
    const missing = whole(await refusal(files(id, "secret/gone")));
    expect(missing).toEqual(NOT);
    for (const asked of ["secret/link", "alias"]) {
      expect(whole(await refusal(files(id, asked))), asked).toEqual(missing);
      expect(whole(await refusal(search(id, "guide", asked))), asked).toEqual(missing);
    }
    // The folder it leads to is listed by its own name.
    expect((await files(id, "docs")).files).toEqual(["docs/Guide.md"]);
  });

  it("never lists a folder past the listing's cap, even though the listing says it is capped", () => {
    const listing = listFolder(join(dir, "project"), 1);
    expect(listing).toMatchObject({ files: ["README.md"], capped: true });
    expect(whole(refusalOf(() => listedPart(listing, "docs")))).toEqual(NOT);
    expect(listedPart(listing, "")).toEqual({
      files: ["README.md"],
      capped: true,
      folder: "",
      folders: [],
    });
  });

  it("searches a folder alone in core, before the limit: matches elsewhere never crowd it out", async () => {
    mkdirSync(join(dir, "project", "other"));
    for (let n = 0; n < 60; n++)
      writeFileSync(join(dir, "project", "other", `K${n}.md`), `# Kestrel ${n}\n\nkestrel\n`);
    writeFileSync(join(dir, "project", "docs", "Birds.md"), "# Birds\n\nA kestrel hovers.\n");
    const id = await grantOf();
    expect((await run("opened search", { id, query: "kestrel" }, "browser")).hits).toHaveLength(50);
    const here = await search(id, "kestrel", "docs");
    expect(here.hits.map((h: any) => h.file)).toEqual(["docs/Birds.md"]);
    expect((await search(id, "kestrel", "")).hits).toHaveLength(50);
  });

  it("counts many sibling folders in one pass", () => {
    const all = Array.from({ length: 20_000 }, (_, n) => `f${n}/a.md`);
    const t = performance.now();
    const part = folderPart(all, "");
    expect(performance.now() - t).toBeLessThan(200);
    expect(part.folders).toHaveLength(20_000);
    expect(part.folders[0]).toEqual({ name: "f0", count: 1 });
  });

  it("a file opened alone has no folder below it, and names its own folder", async () => {
    const id = (await run("open", { path: "project/docs/Guide.md" })).opened.grant.id;
    expect(whole(await refusal(files(id, "docs")))).toEqual(NOT);
    expect(await files(id, "")).toEqual({
      files: ["Guide.md"],
      capped: false,
      folder: "",
      folders: [],
      folderName: "docs",
    });
  });

  it("names a file's folder by the path's own separators", () => {
    expect(folderNameOf("C:\\Users\\person\\docs\\Guide.md")).toBe("docs");
    expect(folderNameOf("\\\\server\\share\\notes\\a.md")).toBe("notes");
    // On a Mac a backslash is part of a name, never a separator.
    expect(folderNameOf("/Users/person/a\\b/Guide.md")).toBe("a\\b");
    expect(folderNameOf("/Guide.md")).toBe("/");
  });
});
