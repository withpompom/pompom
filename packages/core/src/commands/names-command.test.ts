// biome-ignore-all lint/suspicious/noExplicitAny: command output is read loosely in these tests

// `names fix` (D7): names other systems cannot take, renamed through the usual renames so every
// link is kept and each rename can be undone; collisions of case and Unicode form judged by name.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Vault } from "../vault/vault.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import { nameProblems, newNameIn, portableFor } from "./names-command.ts";

let dir: string;
let vault: string;
let ctx: Context | undefined;
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const read = (path: string) => readFileSync(join(vault, path), "utf8");
const has = (path: string) => existsSync(join(vault, path));

async function run(name: string, input: Record<string, unknown>): Promise<Record<string, any>> {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), client: "cli" });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return (await command.run(ctx, command.input.parse(input))) as Record<string, any>;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-names-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\n");
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("names other systems cannot take", () => {
  it("are found shallowest first, a folder before what is in it, with why", () => {
    const found = nameProblems([
      "Bad: folder/Inside?.md",
      "Fine/CON.md",
      "Fine/ok.md",
      "Trailing./x.md",
      "Notes/Café.md",
      "Notes/Café.md",
      "Notes/readme.md",
      "Notes/README.md",
      `${"Long ".repeat(50)}.md`,
    ]);
    expect(found.map((p) => [p.path, p.kind, p.fixable])).toEqual([
      ["Bad: folder", "folder", true],
      [`${"Long ".repeat(50)}.md`, "file", false],
      ["Trailing.", "folder", true],
      ["Fine/CON.md", "file", true],
      // Pairs Pompom's safe writes read as one name cannot be renamed through them.
      ["Notes/Café.md", "file", false],
      ["Notes/readme.md", "file", false],
    ]);
    expect(found.find((p) => p.path === "Notes/readme.md")?.why).toBe(
      '"readme.md" and "README.md" are one name on Windows and on a Mac\'s usual disk; rename one of them in your file manager',
    );
    // σ and ς are one name only to Windows; Pompom reads them apart, so the rename can be made.
    expect(nameProblems(["σ.md", "ς.md"]).map((p) => p.fixable)).toEqual([true]);
  });

  it("are given a name that works everywhere and is free in its folder", () => {
    expect(portableFor("Meeting: 10?.md", new Set())).toBe("Meeting- 10-.md");
    expect(portableFor("CON.md", new Set())).toBe("_CON.md");
    expect(portableFor("Draft.", new Set())).toBe("Draft");
    expect(portableFor("README.md", new Set(["readme.md"]))).toBe("README 2.md");
    expect(portableFor("a<b>.png", new Set(["a-b-.png"]))).toBe("a-b- 2.png");
  });
});

describe("a new name beside siblings that differ only in case", () => {
  it("is distinct from the sibling, for a file and for a folder", () => {
    // nameProblems gives the later of a pair; the earlier keeps its name.
    expect(newNameIn("readme.md", new Set(["README.md", "readme.md", "Other.md"]))).toBe(
      "readme 2.md",
    );
    expect(newNameIn("docs", new Set(["Docs", "docs"]))).toBe("docs 2");
    expect(newNameIn("Cafe\u0301.md", new Set(["Caf\u00e9.md", "Cafe\u0301.md"]))).toBe(
      "Caf\u00e9 2.md",
    );
    // With no such sibling, its own name stays free.
    expect(newNameIn("Notes", new Set(["Notes", "Other"]))).toBe("Notes");
  });
});

describe("names fix", () => {
  // Windows cannot create these Unix filenames; the pure Windows-name rules above still run.
  it.skipIf(process.platform === "win32")(
    "renames files and folders, keeping every link to them, each rename a change of its own",
    async () => {
      put("Bad: folder/Plan.md", "# Plan\n");
      put("Ideas?.md", "# Ideas\n\nSee [[Plan]].\n");
      put("Journal.md", "# Journal\n\n[[Ideas?]] and [the plan](Bad%3A%20folder/Plan.md)\n");
      const preview = await run("names fix", { preview: true });
      expect(preview.preview).toBe(true);
      expect(has("Ideas?.md")).toBe(true);
      put("Private/Diary: 2026/Today.md", "# Today\n");
      const r = await run("names fix", {});
      // Public notes are named, and a folder holding one (its path shows the folder's name anyway);
      // one in the Private folder is only counted.
      expect(r.fixed.map((f: any) => [f.from, f.to])).toEqual([
        ["Bad: folder", "Bad- folder"],
        ["Ideas?.md", "Ideas-.md"],
      ]);
      expect(r.unnamed).toBe(1);
      expect(has("Private/Diary- 2026/Today.md")).toBe(true);
      expect(has("Bad- folder/Plan.md")).toBe(true);
      expect(has("Ideas-.md")).toBe(true);
      expect(read("Journal.md")).toContain("[[Ideas-]]");
      expect(read("Journal.md")).not.toContain("Bad%3A");
      expect(r.fixed.every((f: any) => typeof f.change === "number")).toBe(true);
      // Run again, there is nothing left to do.
      const again = await run("names fix", {});
      expect(again.fixed).toEqual([]);
      expect(again.left).toEqual([]);
    },
  );

  // Windows cannot create these Unix filenames; the pure Windows-name rules above still run.
  it.skipIf(process.platform === "win32")(
    "gives two names in one folder that would become one name two different names, reading the vault once per folder renamed",
    async () => {
      put("A?.md", "# A\n");
      put("A*.md", "# A too\n");
      const files = Vault.prototype.files;
      let reads = 0;
      Vault.prototype.files = function (this: Vault) {
        reads++;
        return files.call(this);
      };
      let preview: Record<string, any>;
      try {
        preview = await run("names fix", { preview: true });
      } finally {
        Vault.prototype.files = files;
      }
      expect(preview.fixed.map((f: any) => f.to).sort()).toEqual(["A- 2.md", "A-.md"]);
      expect(reads).toBe(1);
      const r = await run("names fix", {});
      expect(r.fixed.map((f: any) => f.to).sort()).toEqual(["A- 2.md", "A-.md"]);
      expect(has("A-.md") && has("A- 2.md")).toBe(true);
    },
  );

  it("leaves a path too long for Windows as it is, and says to shorten it", async () => {
    const long = `${"A long folder name ".repeat(7).trim()}/${"And a long note ".repeat(7).trim()}.md`;
    put(long, "# Long\n");
    const r = await run("names fix", {});
    expect(r.fixed).toEqual([]);
    expect(r.left).toEqual([
      { path: long, why: "is too long a path for Windows; shorten it by hand" },
    ]);
  });
});
