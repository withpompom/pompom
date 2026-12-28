// The trash's own index and search (docs/trash-plan.md, step 2): `trash.sqlite` kept equal to a
// fresh build from `.trash` through every change, the main search's tokenising (Chinese, mixed
// text, typos, day words), `path:` and `#tag`, the Private rule for the terminal without the grant,
// and a folder of 2,000 notes indexed in slices that yield.
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { Scope } from "../privacy/scope.ts";
import { DOC_COLUMNS } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import { VaultWriter } from "../write/writer.ts";
import { forgetEntryOps, readDeletion, trashReader } from "./trash.ts";
import { closeTrashIndexes, searchTrash, TrashIndex, trashIndexAt } from "./trash-index.ts";

let dir: string;
let vault: string;
let cache: string;
const NOW = Date.UTC(2026, 10, 1, 9, 0);
const DAY = 24 * 60 * 60 * 1000;

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};

const command = (name: string) => {
  const c = COMMANDS.find((x) => x.name === name);
  if (!c) throw new Error(`no command ${name}`);
  return c;
};

/** Run a command as the CLI does without a server. */
async function run(name: string, input: Record<string, unknown>, now = NOW) {
  const ctx = new Context({ vault, cacheDir: cache, now });
  try {
    const c = command(name);
    const out = (await c.run(ctx, c.input.parse(input))) as Record<string, unknown>;
    await ctx.finish();
    return out;
  } finally {
    ctx.close();
  }
}

/** Run a command's scoped form, as the terminal without the Private grant gets it. */
async function scoped(name: string, input: Record<string, unknown>, now = NOW) {
  const ctx = new Context({ vault, cacheDir: cache, now });
  try {
    const c = command(name);
    if (!c.scoped) throw new Error(`${name} has no scoped form`);
    const scope = new Scope(ctx.index(), new Vault(vault));
    return (await c.scoped({ scope, now }, c.input.parse(input))) as Record<string, unknown>;
  } finally {
    ctx.close();
  }
}

type Hit = {
  id: string;
  path: string;
  kind: string;
  title: string;
  private: boolean;
  why: string;
  passage: { text: string; highlights: [number, number][] };
  group?: { path: string; picked: boolean; files: number };
};
const find = async (words: string, extra: Record<string, unknown> = {}, now = NOW) =>
  ((await run("trash search", { words, ...extra }, now)).results ?? []) as Hit[];

/** Everything the index holds, by path rather than row number, so two builds compare. */
function dump(t: TrashIndex) {
  const db = t.db;
  const notes = db.prepare("select * from notes order by path").all() as Array<{
    id: number;
    path: string;
  }>;
  const at = new Map(notes.map((n) => [n.id, n.path]));
  const by = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    deletions: db
      .prepare("select id, deleted_at, day, record, mhash, complete from deletions order by id")
      .all(),
    notes: notes.map(({ id: _id, ...r }) => r),
    names: (db.prepare("select key, note from names").all() as { key: string; note: number }[])
      .map((r) => `${r.key}\0${at.get(r.note)}`)
      .sort(by),
    paras: (db.prepare("select * from paras").all() as Array<{ note: number; pos: number }>)
      .map((r) => JSON.stringify({ ...r, note: at.get(r.note) }))
      .sort(by),
    fts: (
      db.prepare(`select rowid, ${DOC_COLUMNS.join(", ")} from doc_fts`).all() as Array<{
        rowid: number;
      }>
    )
      .map(({ rowid, ...r }) => JSON.stringify({ ...r, at: at.get(rowid) }))
      .sort(by),
    vocab: db.prepare("select * from vocab order by w").all(),
    typo: db.prepare("select * from typo_keys order by k, w").all(),
  };
}

let fresh = 0;
/** A build of the index from nothing but `.trash`. */
async function freshDump() {
  const t = new TrashIndex(join(dir, `fresh-${fresh++}`, "trash.sqlite"));
  try {
    await t.ready(trashReader(vault));
    return dump(t);
  } finally {
    t.close();
  }
}

/** The index this process keeps, as it stands: no update first. */
const kept = () => dump(trashIndexAt(cache));

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-trash-index-"));
  vault = join(dir, "vault");
  cache = join(dir, "cache");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
  await run("history checkpoint", {});
});
afterEach(() => {
  closeTrashIndexes();
  rmSync(dir, { recursive: true, force: true });
});

describe("the trash's index", { timeout: 60000 }, () => {
  it("is its own file in the cache, never part of the vault's index", async () => {
    put("Gripper.md", "# Gripper plan\n\nThe soft gripper for the arm.\n");
    await run("history checkpoint", {});
    await run("note trash", { note: "Gripper" });
    expect((await find("gripper")).map((h) => h.path)).toEqual(["Gripper.md"]);
    const tables = trashIndexAt(cache)
      .db.prepare("select name from sqlite_master where type = 'table'")
      .all() as { name: string }[];
    expect(tables.map((t) => t.name)).toContain("deletions");
    expect(trashIndexAt(cache).file).toBe(join(cache, "trash.sqlite"));
  });

  it("equals a fresh build after trash, restore, removing one entry, purge and a deleted cache", async () => {
    put("Gripper.md", "# Gripper plan\n\nThe soft gripper. #robots\n");
    put("Projects/Arm.md", "# Arm\n\n## Joints\n\nSix joints and a wrist.\n");
    put("Projects/Hand.md", "# Hand\n\nFingers that bend.\n");
    put("Projects/scan.png", "png");
    put("Work/A.md", "alpha words\n");
    put("Work/B.md", "beta words\n");
    put("Old.md", "an old note\n");
    await run("history checkpoint", {});
    const single = await run("note trash", { note: "Gripper" });
    const folder = await run("folder trash", { folder: "Projects" });
    const picked = await run("note trash", { note: "Work/A", also: ["Work/B"] });
    const old = await run("note trash", { note: "Old" }, NOW - 40 * DAY);
    // Each change reaches the index in the same turn: no read needed.
    expect(kept()).toEqual(await freshDump());
    expect(kept().deletions).toHaveLength(4);

    // One file of a folder put back: its rows go, the rest stay as they were.
    await run("trash restore", { id: folder.id, path: "Projects/Hand.md" });
    expect(kept()).toEqual(await freshDump());
    expect(kept().notes.map((n) => (n as { entry: string }).entry)).not.toContain(
      "Projects/Hand.md",
    );
    // A whole deletion put back.
    await run("trash restore", { id: single.id });
    expect(kept()).toEqual(await freshDump());

    // One entry removed by a change Pompom's trash commands did not make (forget's own ops): the
    // next read finds the manifest changed and reads only it again.
    const w = new VaultWriter(new Vault(vault), cache, { now: () => NOW });
    try {
      const d = readDeletion(w, picked.id as string);
      if (!d) throw new Error("no deletion");
      w.change({
        kind: "forget",
        author: "you",
        reason: "Forgot",
        ops: forgetEntryOps(w, d, "Work/A.md"),
      });
    } finally {
      w.close();
    }
    await run("trash list", {});
    expect(kept()).toEqual(await freshDump());

    // Emptying the old deletion.
    const purged = await run("trash purge", {});
    expect(purged.removed).toBe(1);
    expect(kept().deletions.map((d) => (d as { id: string }).id)).not.toContain(old.id);
    expect(kept()).toEqual(await freshDump());

    // The cache deleted: rebuilt from `.trash` on first use, and equal again.
    closeTrashIndexes();
    for (const f of ["trash.sqlite", "trash.sqlite-wal", "trash.sqlite-shm"])
      rmSync(join(cache, f), { force: true });
    expect((await find("joints")).map((h) => h.path)).toEqual(["Projects/Arm.md"]);
    expect(kept()).toEqual(await freshDump());
  });

  it("lists from the index a page at a time, with a single note's title and first words", async () => {
    for (const n of ["One", "Two", "Three"])
      put(`${n}.md`, `# ${n} title\n\nFirst words of ${n}.\n`);
    await run("history checkpoint", {});
    const ids: string[] = [];
    for (const [i, n] of ["One", "Two", "Three"].entries())
      ids.push((await run("note trash", { note: n }, NOW + i * 1000)).id as string);
    const p1 = await run("trash list", { limit: 2 });
    const rows = p1.deletions as Array<{ id: string; title?: string; first?: string }>;
    expect(rows.map((r) => r.id)).toEqual([ids[2], ids[1]]);
    expect(rows[0]).toMatchObject({ title: "Three", first: "First words of Three." });
    const p2 = await run("trash list", { limit: 2, after: p1.next });
    expect((p2.deletions as { id: string }[]).map((r) => r.id)).toEqual([ids[0]]);
    expect(p2.next).toBeUndefined();
  });
});

describe("trash search", { timeout: 60000 }, () => {
  beforeEach(async () => {
    put("机器人抓手.md", "# 机器人抓手\n\n我们设计了一个新的机器人抓手，用于分拣水果。\n");
    put("Notes/Training.md", "# 训练笔记\n\nPyTorch训练 runs on the cluster overnight.\n");
    put("Gripper.md", "# Gripper plan\n\nThe soft gripper for the arm. #robots\n");
    put("Projects/Arm.md", "# Arm plan\n\nSix joints. #robots\n");
    put("Projects/Robots/Wrist.md", "# Wrist\n\nThe wrist plan.\n");
    put("Daily/2026-10-24.md", "A Saturday walk by the river.\n");
    await run("history checkpoint", {});
  });

  it("finds Chinese by words and character pairs, mixed text, and forgives a typo", async () => {
    await run("note trash", { note: "机器人抓手" });
    await run("note trash", { note: "Notes/Training" });
    await run("note trash", { note: "Gripper" });
    expect((await find("抓手"))[0]?.path).toBe("机器人抓手.md");
    // A pair inside a word jieba keeps whole.
    expect((await find("分拣"))[0]?.path).toBe("机器人抓手.md");
    expect((await find("pytorch 训练"))[0]?.path).toBe("Notes/Training.md");
    const typo = await find("griper");
    expect(typo[0]?.path).toBe("Gripper.md");
    // The passage, with where the words sit.
    const hit = (await find("soft gripper"))[0];
    const [s, e] = hit?.passage.highlights[0] ?? [0, 0];
    expect(hit?.passage.text.slice(s, e).toLowerCase()).toBe("soft");
  });

  it("finds what was removed on a day the query names, and a trashed daily note of that day", async () => {
    await run("note trash", { note: "Gripper" }, NOW - DAY);
    await run("note trash", { note: "Notes/Training" }, NOW - 3 * DAY);
    await run("note trash", { note: "Daily/2026-10-24" }, NOW - 3 * DAY);
    const y = await find("yesterday");
    expect(y.map((h) => [h.path, h.why])).toEqual([["Gripper.md", "removed"]]);
    const day = await find("24 Oct");
    expect(day.map((h) => [h.path, h.why])).toContainEqual(["Daily/2026-10-24.md", "day"]);
  });

  it("narrows by path: and #tag, a folder trashed whole first", async () => {
    await run("note trash", { note: "Gripper" });
    const folder = await run("folder trash", { folder: "Projects" });
    const inFolder = await find("path:Projects");
    expect(inFolder[0]).toMatchObject({ kind: "folder", path: "Projects", id: folder.id });
    expect(
      inFolder
        .slice(1)
        .map((h) => h.path)
        .sort(),
    ).toEqual(["Projects/Arm.md", "Projects/Robots/Wrist.md"]);
    // Words and a folder together: only what was in it.
    expect((await find("plan path:Projects/Robots")).map((h) => h.path)).toEqual([
      "Projects/Robots/Wrist.md",
    ]);
    expect((await find("#robots")).map((h) => h.path).sort()).toEqual([
      "Gripper.md",
      "Projects/Arm.md",
    ]);
    expect((await find("plan #robots path:Projects")).map((h) => h.path)).toEqual([
      "Projects/Arm.md",
    ]);
    // A note inside a folder deletion is named with it.
    expect((await find("wrist"))[0]?.group).toEqual({ path: "Projects", picked: false, files: 2 });
  });

  it("the Private chip finds only what was private", async () => {
    put("Clinic.md", "# Clinic\n\nThe plan for the visit. #health\n");
    await run("history checkpoint", {});
    await run("note trash", { note: "Clinic" });
    await run("note trash", { note: "Gripper" });
    expect((await find("plan")).map((h) => h.path).sort()).toEqual(["Clinic.md", "Gripper.md"]);
    expect((await find("plan", { private: true })).map((h) => [h.path, h.private])).toEqual([
      ["Clinic.md", true],
    ]);
  });
});

describe("the Private rule", { timeout: 60000 }, () => {
  it("leaves private entries out of every scoped answer, and the trash out of the main search", async () => {
    put("Open.md", "# Open plan\n\nzebrafish notes, tagged #later\n");
    put("Clinic.md", "# Clinic plan\n\nzebrafish dosage. #health\n");
    put("Private/Diary.md", "# Diary\n\nzebrafish dreams\n");
    put("Mixed/Shown.md", "# Shown\n\nzebrafish shown\n");
    put("Mixed/Hidden.md", "---\ntags: [health]\n---\n# Hidden\n\nzebrafish hidden\n");
    put("Live.md", "# Live\n\nnothing to see\n");
    await run("history checkpoint", {});
    const open = await run("note trash", { note: "Open" });
    const clinic = await run("note trash", { note: "Clinic" });
    await run("note trash", { note: "Private/Diary" });
    const mixed = await run("folder trash", { folder: "Mixed" });

    // The user sees all of it.
    expect((await find("zebrafish")).length).toBe(5);

    const words = async (w: string) =>
      ((await scoped("trash search", { words: w })).results as Hit[]).map((h) => h.path);
    expect((await words("zebrafish")).sort()).toEqual(["Mixed/Shown.md", "Open.md"]);
    for (const w of ["dosage", "dreams", "clinic", "diary", "hidden", "path:Private", "#health"])
      expect(await words(w), w).toEqual([]);
    expect(await words("zebrafish")).not.toContain("Mixed/Hidden.md");
    // The folder's count is its public part only.
    const shown = ((await scoped("trash search", { words: "shown" })).results as Hit[])[0];
    expect(shown?.group).toEqual({ path: "Mixed", picked: false, files: 1 });
    expect(await scoped("trash search", { words: "zebrafish", private: true })).toEqual({
      results: [],
    });

    // Show: a private one is answered exactly as one that is not there.
    const missing = async (input: Record<string, unknown>) => {
      try {
        await scoped("trash show", input);
        return "shown";
      } catch (error) {
        return (error as Error).message;
      }
    };
    const none = await missing({ id: "20260101-000000-zzzz" });
    expect(await missing({ id: clinic.id })).toBe(none);
    expect(await missing({ id: mixed.id, path: "Mixed/Hidden.md" })).toBe(none);
    expect(await missing({ id: mixed.id, path: "Mixed/Nothing.md" })).toBe(none);
    const listed = await scoped("trash show", { id: mixed.id });
    expect(listed.entries).toEqual([{ path: "Mixed/Shown.md", private: false }]);
    const text = await scoped("trash show", { id: open.id });
    expect(text.text).toMatch(/zebrafish notes/);
    // Drawn for a screen, through the renderer and sanitiser, links reaching nothing.
    put("Link.md", "# Link\n\n[[Live]] <script>alert(1)</script>\n");
    await run("history checkpoint", {});
    const link = await run("note trash", { note: "Link" });
    const html = (await scoped("trash show", { id: link.id, html: true })).html as string;
    expect(html).not.toMatch(/<script/);
    expect(html).not.toMatch(/#\/note\/Live/);
    // Nor offering to make a note: the preview is read only.
    expect(html).not.toMatch(/new-note/);

    // A tag made private now hides a row at once, judged under the policy of this moment.
    put("pompom.yaml", "version: 1\nprivate_tags: [health, later]\n");
    expect(await words("zebrafish")).toEqual(["Mixed/Shown.md"]);
    expect(await missing({ id: open.id })).toBe(none);
    const list = (await scoped("trash list", {})).deletions as { id: string }[];
    expect(list.map((d) => d.id)).not.toContain(open.id);

    // The main search never shows what is in the trash.
    const main = (await run("search", { query: "zebrafish" })).results as { path: string }[];
    expect(main).toEqual([]);
  });

  it("never shows a row whose saved copy changed in the trash", async () => {
    put("Open.md", "# Open\n\nquokka words\n");
    await run("history checkpoint", {});
    const t = await run("note trash", { note: "Open" });
    expect((await scoped("trash search", { words: "quokka" })).results).toHaveLength(1);
    // The saved copy changed underneath (a private tag added): the index is stale until read.
    writeFileSync(
      join(vault, ".trash", t.id as string, "files", "Open.md"),
      "# Open\n\nquokka #health\n",
    );
    expect((await scoped("trash search", { words: "quokka" })).results).toEqual([]);
  });
});

describe("a folder of 2,000 notes", { timeout: 120000 }, () => {
  it("is listed at once, indexed in slices that yield, and searchable once indexing finishes", async () => {
    // Written into `.trash` as `folder trash` writes it (version 2), without 2,000 commits' wait.
    const t = { id: "20261101-080000-bigf" };
    const entries: string[] = [];
    for (let i = 0; i < 2000; i++) {
      const text = `# Note ${i}\n\nword${i}x and a shared line.\n`;
      put(`.trash/${t.id}/files/Big/Note ${i}.md`, text);
      entries.push(
        `  - path: Big/Note ${i}.md\n    hash: ${sha256(Buffer.from(text))}\n    private: false`,
      );
    }
    put(
      `.trash/${t.id}/manifest.yaml`,
      `version: 2\npath: Big\ndeletedAt: ${NOW - 3600_000}\nprivate: false\nauthor: you\nattachments: judged\nentries:\n${entries.join("\n")}\n`,
    );
    // A cache made afresh: listed from the manifest at once, its files not read yet.
    const index = new TrashIndex(join(dir, "other", "trash.sqlite"));
    try {
      const reader = trashReader(vault);
      expect(index.update(reader).pending).toBe(1);
      expect(index.list({ limit: 10 }).deletions).toEqual([
        expect.objectContaining({ id: t.id, path: "Big" }),
      ]);
      expect(searchTrash(index, "word1999x", { limit: 5 })).toEqual([]);
      // Other work runs between slices.
      let turns = 0;
      let going = true;
      const tick = () => {
        if (!going) return;
        turns++;
        setImmediate(tick);
      };
      setImmediate(tick);
      await index.finish(reader);
      going = false;
      expect(turns).toBeGreaterThan(10);
      expect(index.update(reader).pending).toBe(0);
      expect(searchTrash(index, "word1999x", { limit: 5 }).map((h) => h.path)).toEqual([
        "Big/Note 1999.md",
      ]);
    } finally {
      index.close();
    }
    // And through the command, which brings the cache up to date first.
    expect((await find("word1999x")).map((h) => h.path)).toEqual(["Big/Note 1999.md"]);
    expect((await find("path:Big", { limit: 200 }))[0]).toMatchObject({ kind: "folder" });
  });
});

describe("what reaches the trash's index", { timeout: 60000 }, () => {
  it("is on the CLI and Pompom's own screens only, never MCP or a guest", () => {
    for (const name of ["trash list", "trash search", "trash show"]) {
      const c = command(name);
      expect(c.clients, name).toEqual(["cli", "browser"]);
      expect(c.guest, name).toBeUndefined();
    }
  });

  it("goes when a note is forgotten: its pages may still hold the words", async () => {
    put("Diary.md", "Secret plans for the surprise party.\n");
    await run("history checkpoint", {});
    await run("note trash", { note: "Diary" });
    expect((await find("surprise")).map((h) => h.path)).toEqual(["Diary.md"]);
    expect(existsSync(join(cache, "trash.sqlite"))).toBe(true);
    await run("forget", { path: "Diary.md" });
    expect(existsSync(join(cache, "trash.sqlite"))).toBe(false);
    expect(await find("surprise")).toEqual([]);
  });
});

describe("after review", { timeout: 60000 }, () => {
  let made = 0;
  /** A deletion written into `.trash` as Pompom writes it: one file, or a folder (version 2). */
  function trashed(
    files: Array<{ path: string; text: string; private?: boolean }>,
    folder?: string,
  ): string {
    const id = `20261101-${String(made).padStart(6, "0")}-tidx`;
    const at = NOW - 3600_000 + made++;
    for (const f of files) put(`.trash/${id}/files/${f.path}`, f.text);
    put(`.trash/${id}/manifest.yaml`, manifestOf(files, at, folder));
    return id;
  }
  const manifestOf = (
    files: Array<{ path: string; text: string; private?: boolean }>,
    at: number,
    folder?: string,
  ) => {
    const hash = (t: string) => sha256(Buffer.from(t));
    if (folder === undefined) {
      const f = files[0] as { path: string; text: string; private?: boolean };
      return `path: ${f.path}\nhash: ${hash(f.text)}\ndeletedAt: ${at}\nprivate: ${f.private === true}\nauthor: you\nattachments: judged\n`;
    }
    const entries = files
      .map(
        (f) => `  - path: ${f.path}\n    hash: ${hash(f.text)}\n    private: ${f.private === true}`,
      )
      .join("\n");
    return `version: 2\npath: ${folder}\ndeletedAt: ${at}\nprivate: ${files.some((f) => f.private)}\nauthor: you\nattachments: judged\nentries:\n${entries}\n`;
  };
  const many = (folder: string, n: number, word: string) =>
    Array.from({ length: n }, (_, i) => ({
      path: `${folder}/N${i}.md`,
      text: `# N${i}\n\n${word}${i}q here.\n`,
    }));
  /** The terminal without the grant's Scope, for as long as `fn` runs. */
  async function asScope<T>(fn: (scope: Scope) => Promise<T>): Promise<T> {
    const ctx = new Context({ vault, cacheDir: cache, now: NOW });
    try {
      return await fn(new Scope(ctx.index(), new Vault(vault)));
    } finally {
      ctx.close();
    }
  }

  it("judges what the terminal may see after indexing, not before (Codex 1)", async () => {
    trashed(many("Big", 70, "big"), "Big");
    const id = trashed([{ path: "Open.md", text: "# Open\n\nquokka words\n" }]);
    const hits = await asScope(async (scope) => {
      const p = scope.trashSearch("quokka", { limit: 5 });
      // Made private while the big folder is still being read.
      put(
        `.trash/${id}/manifest.yaml`,
        manifestOf([{ path: "Open.md", text: "# Open\n\nquokka words\n", private: true }], NOW),
      );
      return p;
    });
    expect(hits).toEqual([]);
  });

  it("finds a folder for the terminal the same whether or not it holds hidden files (Codex 2)", async () => {
    const shown = { path: "Projects/Public.md", text: "# Public\n\nopen words\n" };
    const at = NOW - 3600_000 + made;
    const id = trashed([shown], "Projects");
    const before = await asScope((s) => s.trashSearch("Projects", { limit: 10 }));
    expect(before.map((h) => h.kind)).toContain("folder");
    put(
      `.trash/${id}/manifest.yaml`,
      manifestOf(
        [shown, { path: "Projects/Secret.md", text: "# Secret\n\nhidden\n", private: true }],
        at,
        "Projects",
      ),
    );
    put(`.trash/${id}/files/Projects/Secret.md`, "# Secret\n\nhidden\n");
    const after = await asScope((s) => s.trashSearch("Projects", { limit: 10 }));
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
  });

  it("never waits on files that cannot be read: the rest are searchable, and they are later (Codex 3)", async () => {
    const files = many("Sync", 65, "sync");
    const id = trashed(files, "Sync");
    // The first 50 have not arrived yet.
    for (const f of files.slice(0, 50)) rmSync(join(vault, ".trash", id, "files", f.path));
    const index = trashIndexAt(cache);
    const settled = await Promise.race([
      index.ready(trashReader(vault)).then(() => true),
      new Promise((r) => setTimeout(() => r(false), 10_000)),
    ]);
    expect(settled).toBe(true);
    expect((await find("sync64q")).map((h) => h.path)).toEqual(["Sync/N64.md"]);
    for (const f of files.slice(0, 50)) put(`.trash/${id}/files/${f.path}`, f.text);
    expect((await find("sync3q")).map((h) => h.path)).toEqual(["Sync/N3.md"]);
  });

  it("indexes only the bytes the manifest saved, and the right ones once they arrive (Codex 4)", async () => {
    const id = trashed([{ path: "Note.md", text: "# Note\n\nnewer words\n" }]);
    // The manifest arrived before its file: an older copy sits there.
    put(`.trash/${id}/files/Note.md`, "# Note\n\nolder words\n");
    expect(await find("older")).toEqual([]);
    put(`.trash/${id}/files/Note.md`, "# Note\n\nnewer words\n");
    expect((await find("newer")).map((h) => h.path)).toEqual(["Note.md"]);
  });

  it("sees a manifest rewritten in place with its time put back (Codex 5)", async () => {
    const id = trashed([{ path: "Note.md", text: "# Note\n\nfirst words\n" }]);
    const file = join(vault, ".trash", id, "manifest.yaml");
    const t = Math.floor(NOW / 1000);
    utimesSync(file, t, t);
    expect((await find("first")).map((h) => h.path)).toEqual(["Note.md"]);
    // Same size, same file, same modified time: only its words and the saved copy changed.
    writeFileSync(
      file,
      manifestOf([{ path: "Note.md", text: "# Note\n\nlater words\n" }], NOW - 3600_000),
    );
    utimesSync(file, t, t);
    put(`.trash/${id}/files/Note.md`, "# Note\n\nlater words\n");
    expect((await find("later")).map((h) => h.path)).toEqual(["Note.md"]);
    expect(await find("first")).toEqual([]);
  });

  it("a run another caller joins takes in a deletion that came after it began (Codex 6)", async () => {
    const reader = trashReader(vault);
    const index = new TrashIndex(join(dir, "own", "trash.sqlite"));
    try {
      trashed(many("One", 70, "one"), "One");
      index.update(reader);
      const first = index.finish(reader);
      trashed(many("Two", 70, "two"), "Two");
      await index.ready(reader);
      await first;
      expect(searchTrash(index, "two69q", { limit: 5 }).map((h) => h.path)).toEqual(["Two/N69.md"]);
    } finally {
      index.close();
    }
  });

  it("rebuilds an index of an older version from .trash (Codex recheck 2 and 4)", async () => {
    trashed([{ path: "Note.md", text: "# Note\n\nkept words\n" }]);
    expect((await find("kept")).map((h) => h.title)).toEqual(["Note"]);
    // An index from before the fixes: its rows as that build left them.
    const old = trashIndexAt(cache).db;
    old.prepare("update meta set v = '1' where k = 'schema'").run();
    old.prepare("update notes set title = 'Stale'").run();
    closeTrashIndexes();
    expect((await find("kept")).map((h) => h.title)).toEqual(["Note"]);
  });

  it("reads a row again when its indexed bytes are not the saved ones (Codex recheck 4)", async () => {
    const a = { path: "F/A.md", text: "# A\n\nalpha words\n" };
    const b = { path: "F/B.md", text: "# B\n\nbeta words\n" };
    const at = NOW - 3600_000 + made;
    const id = trashed([a, b], "F");
    expect((await find("alpha")).map((h) => h.title)).toEqual(["A"]);
    // A row an older build indexed from other bytes than the manifest saved.
    trashIndexAt(cache)
      .db.prepare("update notes set title = 'Stale', hash = 'other' where entry = 'F/A.md'")
      .run();
    // The manifest changes (another file of it goes): the bad row is not kept.
    put(`.trash/${id}/manifest.yaml`, manifestOf([a], at, "F"));
    expect((await find("alpha")).map((h) => h.title)).toEqual(["A"]);
  });

  it("the Private chip leaves public daily notes out before a day's limit (Codex recheck 7)", async () => {
    trashed([{ path: "Daily/2026-10-30.md", text: "the river\n" }]);
    trashed([{ path: "Daily/2026-10-29.md", text: "the hill\n" }]);
    trashed([{ path: "Daily/2026-10-02.md", text: "the clinic\n", private: true }]);
    expect((await find("October", { private: true, limit: 1 })).map((h) => h.path)).toEqual([
      "Daily/2026-10-02.md",
    ]);
  });

  it("the Private chip is applied before the results are cut (Codex 7)", async () => {
    for (let i = 0; i < 7; i++) trashed([{ path: `Plan ${i}.md`, text: `# Plan ${i}\n\nplan\n` }]);
    trashed([{ path: "Clinic.md", text: "# Clinic\n\nthe plan for the visit\n", private: true }]);
    expect((await find("plan", { private: true, limit: 1 })).map((h) => h.path)).toEqual([
      "Clinic.md",
    ]);
  });
});
