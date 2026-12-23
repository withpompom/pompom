// At hand, step 1 (docs/at-hand-plan.md, section 8): the record of what you open.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AT_HAND_FILE, KEEP_DAYS, MAX_ROWS, OpenRecord, recordFile } from "../athand/record.ts";
import { movedFolders } from "../write/writer.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import { allows, type Client } from "./registry.ts";

const NOW = Date.parse("2026-11-05T12:00:00Z");
const TAB = "tab-0123456789";
let dir: string;
let vault: string;
let cache: string;

const put = (path: string, text = "# Note\n") => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const command = (name: string) => {
  const c = COMMANDS.find((x) => x.name === name);
  if (!c) throw new Error(`no command ${name}`);
  return c;
};
async function run(
  name: string,
  input: Record<string, unknown>,
  o: { client?: Client; now?: number } = {},
) {
  const ctx = new Context({ vault, cacheDir: cache, now: o.now ?? NOW, client: o.client ?? "cli" });
  try {
    ctx.index().sync();
    const c = command(name);
    const out = (await c.run(ctx, c.input.parse(input))) as Record<string, unknown>;
    await ctx.finish();
    return out;
  } finally {
    ctx.close();
  }
}
const opened = (path: string, kind = "note", now = NOW) =>
  run("recent record", { kind, path, tab: TAB }, { client: "browser", now });
const kept = () => {
  const r = OpenRecord.ifExists(cache, vault);
  if (!r) return [];
  try {
    return r.all();
  } finally {
    r.close();
  }
};
const paths = () => kept().map((o) => o.path);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-at-hand-"));
  vault = join(dir, "vault");
  cache = join(dir, "cache");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the open record", () => {
  it("keeps an open with its tab, the previous open in that tab and the note's id", async () => {
    put("Robots/Hands.md", "---\nid: hands-1\n---\n# Hands\n");
    put("World models.md");
    await opened("Robots/Hands.md");
    await opened("World models.md", "note", NOW + 90_000);
    const [a, b] = kept();
    expect(a).toMatchObject({
      kind: "note",
      path: "Robots/Hands.md",
      noteId: "hands-1",
      prev: null,
    });
    expect(b).toMatchObject({ path: "World models.md", noteId: null, prev: a?.seq, tab: TAB });
    // To the minute, no finer.
    expect(b?.at).toBe(NOW + 60_000);
  });

  it("keeps folders and pictures, and refuses what is not there or not what it says", async () => {
    put("Robots/arm.png", "png");
    put("Robots/Hands.md");
    await opened("Robots", "folder");
    await opened("Robots/arm.png", "file");
    expect(paths()).toEqual(["Robots", "Robots/arm.png"]);
    await expect(opened("Missing.md")).rejects.toThrow(/no such thing/);
    await expect(opened("Robots", "note")).rejects.toThrow(/no such thing/);
    await expect(opened("Robots/Hands.md", "file")).rejects.toThrow(/no such thing/);
    await expect(opened("../outside.md")).rejects.toThrow();
    await expect(opened("not-a-grant", "outside")).rejects.toThrow(/not opened in Pompom/);
    await expect(opened("bad id!", "conversation")).rejects.toThrow(/conversation/);
    expect(paths()).toEqual(["Robots", "Robots/arm.png"]);
    // A conversation's id is base64url, so it may hold "_" (Hunt P, 12 November 2026).
    await opened("ab_cd-EF12gh", "conversation");
    expect(paths()).toContain("ab_cd-EF12gh");
  });

  it("is written and forgotten only by Pompom's own screens and the terminal", () => {
    const record = command("recent record");
    const forget = command("recent forget");
    for (const client of ["guest", "control", "cli"] as Client[])
      expect(allows(record, client), client).toBe(false);
    expect(allows(record, "browser")).toBe(true);
    for (const client of ["guest", "control"] as Client[])
      expect(allows(forget, client), client).toBe(false);
    expect(record.feature).toBe("at-hand");
    expect(forget.feature).toBe("at-hand");
  });

  it("is pruned after 30 days and past 20,000 opens, oldest first", () => {
    mkdirSync(cache, { recursive: true });
    const r = OpenRecord.open(cache, vault) as OpenRecord;
    try {
      const old = NOW - (KEEP_DAYS + 1) * 86_400_000;
      r.record({ kind: "note", path: "Old.md", at: old, tab: TAB });
      r.record({ kind: "note", path: "New.md", at: NOW, tab: TAB });
      expect(r.all().map((o) => o.path)).toEqual(["New.md"]);
      const insert = r.db.prepare(
        "insert into opens (kind, path, at, tab) values ('note', ?, ?, 't')",
      );
      r.db.transaction(() => {
        for (let i = 0; i < MAX_ROWS; i++) insert.run(`N${i}.md`, NOW);
      })();
      r.prune(NOW);
      const all = r.all();
      expect(all).toHaveLength(MAX_ROWS);
      expect(all[0]?.path).toBe("N0.md");
      expect(all.some((o) => o.path === "New.md")).toBe(false);
    } finally {
      r.close();
    }
  });

  it("Forget clears it, and a vault never opened makes no record file", async () => {
    put("A.md");
    expect(await run("recent forget", {})).toEqual({ forgotten: true });
    expect(existsSync(join(cache, AT_HAND_FILE))).toBe(false);
    await opened("A.md");
    await opened("A.md");
    // The same answer whatever was kept: no count tells how many private things were opened.
    expect(await run("recent forget", {}, { client: "browser" })).toEqual({ forgotten: true });
    expect(kept()).toEqual([]);
  });

  it("is never kept in the vault, even with the cache pointed there", async () => {
    put("A.md");
    const inside = join(vault, ".pompom");
    const ctx = new Context({ vault, cacheDir: inside, now: NOW, client: "browser" });
    try {
      ctx.index().sync();
      const c = command("recent record");
      expect(await c.run(ctx, c.input.parse({ kind: "note", path: "A.md", tab: TAB }))).toEqual({
        recorded: false,
      });
      await ctx.finish();
    } finally {
      ctx.close();
    }
    expect(existsSync(join(inside, AT_HAND_FILE))).toBe(false);
  });

  it("a folder in the vault whose name starts with two dots is inside it too", () => {
    for (const name of ["..cache", "...", "..pompom/deeper"])
      expect(recordFile(join(vault, name), vault), name).toBeNull();
    expect(recordFile(join(dir, "elsewhere"), vault)).not.toBeNull();
    expect(recordFile(join(dir, "..elsewhere"), vault)).not.toBeNull();
  });

  it("lets go of opens past 30 days when read, not only when something is opened", async () => {
    put("A.md");
    await opened("A.md");
    const later = NOW + (KEEP_DAYS + 1) * 86_400_000;
    await run("recent", {}, { client: "browser", now: later });
    expect(kept()).toEqual([]);
  });
});

describe("the record follows the vault's paths", () => {
  it("a rename and a move carry a note's opens", async () => {
    put("Hands.md");
    await opened("Hands.md");
    await run("note rename", { note: "Hands.md", name: "Grippers" });
    expect(paths()).toEqual(["Grippers.md"]);
    mkdirSync(join(vault, "Robots"));
    await run("note move", { note: "Grippers.md", folder: "Robots" });
    expect(paths()).toEqual(["Robots/Grippers.md"]);
  });

  it("a folder's rename and move carry its notes' opens and its own", async () => {
    put("Robots/Hands.md");
    put("Robots/Arms/Elbow.md");
    put("Robotics.md");
    await opened("Robots/Hands.md");
    await opened("Robots/Arms/Elbow.md");
    await opened("Robots", "folder");
    await opened("Robotics.md");
    await run("folder rename", { folder: "Robots", name: "Machines" });
    expect(paths()).toEqual([
      "Machines/Hands.md",
      "Machines/Arms/Elbow.md",
      "Machines",
      "Robotics.md",
    ]);
    mkdirSync(join(vault, "Projects"));
    await run("folder move", { folder: "Machines", to: "Projects" });
    expect(paths()).toEqual([
      "Projects/Machines/Hands.md",
      "Projects/Machines/Arms/Elbow.md",
      "Projects/Machines",
      "Robotics.md",
    ]);
  });

  it("a note in the Trash keeps its opens and gets them back when put back; removing it deletes them", async () => {
    put("Hands.md");
    await opened("Hands.md");
    const { id } = (await run("note trash", { note: "Hands.md" })) as { id: string };
    expect(paths()).toHaveLength(1);
    expect(paths()[0]).not.toBe("Hands.md");
    // A new note at the old path inherits nothing.
    put("Hands.md", "# New hands\n");
    await run("trash restore", { id, as: "Hands again.md" });
    expect(paths().filter((p) => p.startsWith(".trash"))).toEqual([]);
    expect(paths()).toEqual(["Hands again.md"]);

    const again = (await run("note trash", { note: paths()[0] as string })) as { id: string };
    const preview = (await run("trash remove", { id: again.id, preview: true })) as {
      token: string;
    };
    await run("trash remove", { id: again.id, confirm: preview.token });
    expect(kept()).toEqual([]);
  });

  it("a note moved alone leaves its folder's own opens where they are", async () => {
    put("Robots/Hands.md");
    put("Robots/Arms.md");
    await opened("Robots", "folder");
    mkdirSync(join(vault, "Archive"));
    await run("note move", { note: "Robots/Hands.md", folder: "Archive" });
    expect(paths()).toEqual(["Robots"]);
  });

  it("undoing a folder's rename takes the opens back", async () => {
    put("Robots/Hands.md");
    await opened("Robots/Hands.md");
    await opened("Robots", "folder");
    const out = (await run("folder rename", { folder: "Robots", name: "Machines" })) as {
      change?: number;
    };
    expect(paths()).toEqual(["Machines/Hands.md", "Machines"]);
    expect(out.change).toBeTypeOf("number");
    await run("change undo", { id: String(out.change) }).catch(() =>
      run("change undo", { id: out.change }),
    );
    expect(paths()).toEqual(["Robots/Hands.md", "Robots"]);
  });

  it("a folder trashed whole keeps its opens there: a new folder at its path has none; put back they return; removed for good they go", async () => {
    put("Projects/Plan.md");
    put("Other.md");
    await opened("Projects", "folder");
    const { id } = (await run("folder trash", { folder: "Projects" })) as { id: string };
    expect(paths()[0]?.startsWith(".trash/")).toBe(true);
    // A folder made anew at its path has none of its opens.
    put("Projects/New.md");
    expect(kept().filter((o) => o.path === "Projects")).toEqual([]);
    rmSync(join(vault, "Projects"), { recursive: true });
    await run("trash restore", { id });
    expect(paths()).toEqual(["Projects"]);
    const again = (await run("folder trash", { folder: "Projects" })) as { id: string };
    const preview = (await run("trash remove", { id: again.id, preview: true })) as {
      token: string;
    };
    await run("trash remove", { id: again.id, confirm: preview.token });
    expect(kept()).toEqual([]);
  });

  it("a folder named with an emoji renamed: its subfolders' paths stay whole", () => {
    mkdirSync(cache, { recursive: true });
    const r = OpenRecord.open(cache, vault) as OpenRecord;
    try {
      r.record({ kind: "folder", path: "🤖/Arms", at: NOW, tab: TAB });
      r.record({ kind: "note", path: "🤖/Arms/Elbow.md", at: NOW, tab: TAB });
      r.moved("🤖", "Robots");
      r.movedFolder("🤖", "Robots");
      expect(r.all().map((o) => o.path)).toEqual(["Robots/Arms", "Robots/Arms/Elbow.md"]);
    } finally {
      r.close();
    }
  });

  it("a change a crash cut off from its following is followed when the writer next starts", async () => {
    put("Robots/Hands.md");
    put("Old/Other.md");
    await opened("Robots/Hands.md");
    await opened("Old/Other.md");
    // A first change followed as usual: the record knows where it stands.
    await run("folder rename", { folder: "Old", name: "Older" });
    expect(paths()).toContain("Older/Other.md");
    // The next change lands while its following cannot happen (the crash's window): the
    // record is set aside for it, as if the process stopped before following.
    const file = join(cache, AT_HAND_FILE);
    const { renameSync } = await import("node:fs");
    renameSync(file, `${file}.aside`);
    await run("folder rename", { folder: "Robots", name: "Machines" });
    renameSync(`${file}.aside`, file);
    expect(paths()).toContain("Robots/Hands.md");
    // The next writer to start catches up.
    await run("note new", { name: "Later" });
    expect(paths()).toContain("Machines/Hands.md");
    expect(paths()).not.toContain("Robots/Hands.md");
  });

  it("the record's first journalled change, cut off from its following, is followed too; after Forget as well", async () => {
    put("Robots/Hands.md");
    await opened("Robots/Hands.md");
    const file = join(cache, AT_HAND_FILE);
    const { renameSync } = await import("node:fs");
    // No change followed yet: the crash comes in the very first one.
    renameSync(file, `${file}.aside`);
    await run("folder rename", { folder: "Robots", name: "Machines" });
    renameSync(`${file}.aside`, file);
    expect(paths()).toContain("Robots/Hands.md");
    await run("note new", { name: "Later" });
    expect(paths()).toEqual(["Machines/Hands.md"]);
    // Forget clears what was followed; the next open's first change is caught up the same way.
    await run("recent forget", {});
    await opened("Machines/Hands.md");
    renameSync(file, `${file}.aside`);
    await run("folder rename", { folder: "Machines", name: "Robots" });
    renameSync(`${file}.aside`, file);
    await run("note new", { name: "Later still" });
    expect(paths()).toEqual(["Robots/Hands.md"]);
  });

  it("a change made before the record began is never followed onto a new note's opens", async () => {
    put("A.md");
    // Renamed while nothing has been opened, so there is no record yet.
    await run("note rename", { note: "A.md", name: "B" });
    expect(existsSync(join(cache, AT_HAND_FILE))).toBe(false);
    // A new A.md, opened: the record begins now.
    put("A.md");
    await opened("A.md");
    await run("note new", { name: "Later" });
    expect(paths()).toEqual(["A.md"]);
  });

  it("pompom forget deletes a forgotten note's opens at once", async () => {
    put("Hands.md");
    await run("note new", { title: "Keep" }).catch(() => undefined);
    await opened("Hands.md");
    await run("note trash", { note: "Hands.md" });
    expect(paths()).toHaveLength(1);
    await run("forget", { path: "Hands.md" });
    expect(kept()).toEqual([]);
  });
});

describe("movedFolders", () => {
  it("reads a folder moved as a whole from its files' moves, into the Trash too", () => {
    const holds = (p: string) => ["Machines", "Projects/Robots"].includes(p);
    expect(
      movedFolders(
        [
          { from: "Robots/Hands.md", to: "Machines/Hands.md" },
          { from: "Robots/Arms/Elbow.md", to: "Machines/Arms/Elbow.md" },
        ],
        holds,
      ),
    ).toEqual([{ from: "Robots", to: "Machines" }]);
    expect(
      movedFolders([{ from: "Robots/Hands.md", to: "Projects/Robots/Hands.md" }], holds),
    ).toEqual([{ from: "Robots", to: "Projects/Robots" }]);
    // The old folder still holds files: one note moved out of it.
    expect(
      movedFolders([{ from: "Machines/Hands.md", to: "Projects/Robots/Hands.md" }], holds),
    ).toEqual([]);
    expect(movedFolders([{ from: "Hands.md", to: "Grippers.md" }], () => true)).toEqual([]);
    expect(
      movedFolders(
        [{ from: "Robots/Hands.md", to: ".trash/x/files/Robots/Hands.md" }],
        (p) => p === ".trash/x/files/Robots",
      ),
    ).toEqual([{ from: "Robots", to: ".trash/x/files/Robots" }]);
  });
});
