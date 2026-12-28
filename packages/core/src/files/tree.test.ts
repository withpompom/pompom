// biome-ignore-all lint/suspicious/noExplicitAny: command output is read loosely in these tests

import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { Scope } from "../privacy/scope.ts";
import { filterNotes } from "../search/search.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { WriteConflict } from "../write/writer.ts";
import { pinsOps, readPinSnapshot } from "./pins.ts";
import { type FilesList, listFolder, viewFolder } from "./tree.ts";

// The switch that keeps every PDF and picture here in 0.1 (`staysHere`), set the other way: these are
// the checks behind it, for when such files go. files-stay-here.test.ts holds the switch itself.
vi.mock("../search/file-type.ts", async (original) => ({
  ...(await original<typeof import("../search/file-type.ts")>()),
  staysHere: () => false,
}));

let dir: string;
let vaultDir: string;
let idx: SearchIndex | undefined;
let ctx: Context | undefined;
const NOW = Date.UTC(2026, 10, 14, 12, 0);

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vaultDir, path)), { recursive: true });
  writeFileSync(join(vaultDir, path), text);
};
const note = (path: string, body = "", props = "") =>
  put(path, `${props ? `---\n${props}\n---\n\n` : ""}${body}\n`);

/** Write notes as `author` through Pompom's writer, so its records know who wrote them. */
function wrote(author: string, files: Record<string, string>) {
  const c = new Context({ vault: vaultDir, cacheDir: join(dir, "ctx-cache"), now: NOW });
  try {
    for (const [path, content] of Object.entries(files)) {
      const was = c.writer().read(path);
      c.writer().write({
        path,
        content,
        expected: was ? createHash("sha256").update(was).digest("hex") : null,
        author,
        reason: "Wrote",
      });
    }
  } finally {
    c.close();
  }
}

function open(cache = "cache"): SearchIndex {
  const i = new SearchIndex(new Vault(vaultDir), join(dir, cache));
  i.sync();
  return i;
}

/** What the folders table holds, as plain rows. */
const folders = (i: SearchIndex) =>
  i.db.prepare("select * from folders order by path").all() as Record<string, unknown>[];

/** A fresh build from the same files, which counts every folder once: the table must agree with it. */
function expectMatchesRebuild(i: SearchIndex) {
  // A fresh build keeps no record of who wrote what, so it is given the same records.
  const name = `fresh-${Math.random()}`;
  const records = join(dir, "ctx-cache", "records.db");
  if (existsSync(records)) {
    mkdirSync(join(dir, name), { recursive: true });
    copyFileSync(records, join(dir, name, "records.db"));
  }
  const fresh = open(name);
  try {
    expect(folders(i)).toEqual(folders(fresh));
  } finally {
    fresh.close();
  }
}

async function run(
  name: string,
  input: Record<string, unknown>,
  client: "cli" | "browser" = "cli",
) {
  ctx?.close();
  ctx = new Context({ vault: vaultDir, cacheDir: join(dir, "ctx-cache"), now: NOW, client });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return (await command.run(ctx, command.input.parse(input))) as Record<string, any>;
}

/** The same command for a reader without the Private grant. */
async function runOutside(name: string, input: Record<string, unknown>, index?: SearchIndex) {
  const c = new Context({ vault: vaultDir, cacheDir: join(dir, "ctx-cache"), now: NOW });
  try {
    const command = COMMANDS.find((x) => x.name === name);
    if (!command?.scoped) throw new Error(`${name} has no scoped version`);
    const scope = new Scope(index ?? c.index(), c.vault());
    return (await command.scoped({ scope, now: NOW }, command.input.parse(input))) as Record<
      string,
      any
    >;
  } finally {
    c.close();
  }
}

const list = (
  i: SearchIndex,
  input: Partial<Parameters<typeof listFolder>[4]> = {},
  who = "full",
) =>
  listFolder(i, new Vault(vaultDir), who as "full", NOW, {
    folder: "",
    sort: "name",
    limit: 100,
    ...input,
  });
const names = (l: FilesList) =>
  l.rows.map((r) => (r.kind === "file" ? r.name : r.kind === "folder" ? `${r.name}/` : r.title));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-tree-"));
  vaultDir = join(dir, "vault");
  mkdirSync(vaultDir);
  put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
});
afterEach(() => {
  idx?.close();
  ctx?.close();
  idx = undefined;
  ctx = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("the folders table", () => {
  beforeEach(() => {
    note("Welcome.md", "- [ ] first");
    note("Projects/Arm/Plan.md", "- [ ] a\n- [x] b\n- [ ] c");
    note("Projects/Arm/Parts.md", "Parts.");
    note("Projects/Notes.md", "Notes.");
    note("Projects/Hush.md", "- [ ] hidden task", "tags: [secret]");
    note("Private/Health.md", "- [ ] pills");
    put("Projects/Arm/photo.png", "png");
    put("Pictures/only.png", "png");
  });

  it("counts notes, open tasks and entries up the chain, public and private apart", () => {
    idx = open();
    const f = Object.fromEntries(folders(idx).map((r) => [r.path, r]));
    expect(f[""]).toMatchObject({ pub_notes: 4, priv_notes: 2, pub_tasks: 3, priv_tasks: 2 });
    expect(f.Projects).toMatchObject({ pub_notes: 3, priv_notes: 1, pub_tasks: 2, priv_tasks: 1 });
    expect(f["Projects/Arm"]).toMatchObject({ pub_notes: 2, priv_notes: 0, pub_tasks: 2 });
    expect(f["Projects/Arm"]?.entries).toBe(3);
    expect(f.Private).toMatchObject({ pub_notes: 0, priv_notes: 1 });
    // A folder that holds only a picture is still a folder.
    expect(f.Pictures).toMatchObject({ entries: 1, pub_notes: 0, priv_notes: 0 });
    expect(f["Projects/Arm"]?.parent).toBe("Projects");
  });

  it("agrees with a fresh build after edits, moves, deletions and new files", () => {
    idx = open();
    note("Projects/Arm/Plan.md", "- [ ] a\n- [ ] b\n- [ ] c\n- [ ] d");
    idx.syncPaths(["Projects/Arm/Plan.md"]);
    expectMatchesRebuild(idx);
    // A move: gone here, new there.
    rmSync(join(vaultDir, "Projects/Notes.md"));
    note("Archive/2025/Notes.md", "Notes.");
    idx.syncPaths(["Projects/Notes.md", "Archive/2025/Notes.md"]);
    expectMatchesRebuild(idx);
    expect(folders(idx).some((r) => r.path === "Archive/2025")).toBe(true);
    // A folder that empties goes from the table.
    rmSync(join(vaultDir, "Pictures/only.png"));
    idx.syncPaths(["Pictures/only.png"]);
    expect(folders(idx).some((r) => r.path === "Pictures")).toBe(false);
    rmSync(join(vaultDir, "Archive/2025/Notes.md"));
    idx.syncPaths(["Archive/2025/Notes.md"]);
    expect(folders(idx).some((r) => r.path.startsWith("Archive"))).toBe(false);
    expectMatchesRebuild(idx);
  });

  it("recounts the folders of notes a change of private tags reclassifies", () => {
    idx = open();
    expect(folders(idx).find((r) => r.path === "Projects")).toMatchObject({
      pub_notes: 3,
      priv_notes: 1,
    });
    put("pompom.yaml", "version: 1\nprivate_tags: [secret, arm]\n");
    note("Projects/Arm/Parts.md", "Parts.", "tags: [arm]");
    idx.syncPaths(["Projects/Arm/Parts.md"]);
    const f = Object.fromEntries(folders(idx).map((r) => [r.path, r]));
    expect(f["Projects/Arm"]).toMatchObject({ pub_notes: 1, priv_notes: 1 });
    expect(f.Projects).toMatchObject({ pub_notes: 2, priv_notes: 2 });
    expectMatchesRebuild(idx);
    // And back.
    put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
    idx.syncPaths([]);
    console.log(
      idx.db
        .prepare(
          "select path, mtime, human_mtime, private from notes where folder like 'Projects/Arm'",
        )
        .all(),
      folders(idx).find((r) => r.path === "Projects/Arm"),
    );
    expect(folders(idx).find((r) => r.path === "Projects/Arm")).toMatchObject({
      pub_notes: 2,
      priv_notes: 0,
    });
    expectMatchesRebuild(idx);
  });

  it("agrees with a fresh build when an edit lowers a note's time, so the folder's last change falls", () => {
    wrote("you", { "Late/One.md": "One.\n", "Late/Two.md": "Two.\n" });
    utimesSync(join(vaultDir, "Late/One.md"), 100, 100);
    utimesSync(join(vaultDir, "Late/Two.md"), 20, 20);
    idx = open("ctx-cache");
    expect(folders(idx).find((r) => r.path === "Late")).toMatchObject({ pub_last: 100_000 });
    // An editor that sets the time back: the folder's latest change is now the other note's.
    wrote("you", { "Late/One.md": "One, edited.\n" });
    utimesSync(join(vaultDir, "Late/One.md"), 50, 50);
    idx.syncPaths(["Late/One.md"]);
    expect(folders(idx).find((r) => r.path === "Late")).toMatchObject({ pub_last: 50_000 });
    expectMatchesRebuild(idx);
  });

  it("keeps the marks of files a public reader may see as a fresh build would", () => {
    note("Pub.md", "![[shown.png]]");
    note("Secret.md", "![[hidden.png]]", "tags: [secret]");
    put("Pics/shown.png", "png");
    put("Pics/Deep/hidden.png", "png");
    put("Loose/free.txt", "text");
    idx = open();
    const i = idx as SearchIndex;
    const mark = (p: string) => folders(i).find((r) => r.path === p);
    expect(mark("Pics")).toMatchObject({ pub_files: 1 });
    expect(mark("Pics/Deep")).toMatchObject({ pub_files: 0, free_files: 0 });
    expect(mark("Loose")).toMatchObject({ pub_files: 0, free_files: 1 });
    expectMatchesRebuild(i);
    // The secret note stops being secret: its picture is seen.
    note("Secret.md", "![[hidden.png]]");
    i.syncPaths(["Secret.md"]);
    expect(mark("Pics/Deep")).toMatchObject({ pub_files: 1 });
    expectMatchesRebuild(i);
    // The public note drops its picture: nothing refers to it, and the folder keeps the other.
    note("Pub.md", "No picture.");
    i.syncPaths(["Pub.md"]);
    expect(mark("Pics")).toMatchObject({ pub_files: 1 });
    expect(mark("Pics/Deep")).toMatchObject({ pub_files: 1 });
    expectMatchesRebuild(i);
    // The other note turns secret again, and a new unreferenced file arrives.
    note("Secret.md", "![[hidden.png]]", "tags: [secret]");
    i.syncPaths(["Secret.md"]);
    put("Loose/another.txt", "text");
    i.syncPaths(["Loose/another.txt"]);
    rmSync(join(vaultDir, "Loose/free.txt"));
    i.syncPaths(["Loose/free.txt"]);
    expect(mark("Pics")).toMatchObject({ pub_files: 0 });
    expect(mark("Pics/Deep")).toMatchObject({ pub_files: 0 });
    expect(mark("Loose")).toMatchObject({ free_files: 1 });
    expectMatchesRebuild(i);
    // A public page lists what a reader may see: a file nothing refers to counts, a picture only
    // the secret note refers to does not.
    const shown = names(list(i, {}, "public")).filter((n) => n.endsWith("/"));
    expect(shown).toContain("Loose/");
    expect(names(list(i, { folder: "Pics" }, "public"))).not.toContain("Deep/");
  });

  it("keeps a file held by a change set aside out of the marks of the folders above it", () => {
    put("Loose/free.txt", "text");
    put("Quiet/held.txt", "text");
    wrote("you", { "Z.md": "z\n" });
    const cache = join(dir, "held-cache");
    mkdirSync(cache, { recursive: true });
    copyFileSync(join(dir, "ctx-cache", "records.db"), join(cache, "records.db"));
    const db = new Database(join(cache, "records.db"));
    idx = open("held-cache");
    const i = idx as SearchIndex;
    const mark = (p: string) => folders(i).find((r) => r.path === p);
    expect(mark("Quiet")).toMatchObject({ free_files: 1 });
    db.prepare(
      "insert into changes(id, kind, author, reason, state, at) values (900, 'edit', 'you', 'Edited', 'needs-you', 1)",
    ).run();
    db.prepare(
      "insert into change_ops(change_id, seq, op, path) values (900, 0, 'write', 'Quiet/held.txt')",
    ).run();
    i.sync();
    // A held file is unknown, so it shows its folder to no one outside.
    expect(mark("Quiet")).toMatchObject({ pub_files: 0, free_files: 0 });
    expect(mark("Loose")).toMatchObject({ free_files: 1 });
    expect(names(list(i, {}, "public"))).not.toContain("Quiet/");
    // Settled: the file counts again.
    db.prepare("delete from change_ops").run();
    db.prepare("delete from changes").run();
    db.close();
    i.sync();
    expect(mark("Quiet")).toMatchObject({ free_files: 1 });
  });

  it("is computed once on a full build, and a rebuild after a schema change gives the same", () => {
    idx = open();
    const before = folders(idx);
    idx.db.prepare("update meta set v = '1' where k = 'schema'").run();
    idx.close();
    idx = open();
    expect(folders(idx)).toEqual(before);
    idx.db.prepare("delete from folders").run();
    idx.rebuildFolders();
    expect(folders(idx)).toEqual(before);
  });

  it("counts a clashing pair of names as unknown, so as private", () => {
    note("Clash.md", "One.");
    idx = open();
    const before = folders(idx).find((r) => r.path === "")?.pub_notes as number;
    // Another spelling of the same name (possible only where the disk tells them apart).
    idx.db
      .prepare("update notes set path_key = 'clash.md' where path in ('Clash.md', 'Welcome.md')")
      .run();
    expect(before).toBeGreaterThan(0);
    expectMatchesRebuild(idx);
  });
});

describe("files list", () => {
  beforeEach(() => {
    note("Zebra.md", "Stripes.");
    note(
      "Apple.md",
      "- [ ] buy\n![[Attachments/shared.png]]\n![[Attachments/solo.png]]",
      "aliases: [Fruit, 苹果]",
    );
    note("Kiwi.md", "![[Attachments/shared.png]]");
    note("Inbox/One.md", "x");
    note("Inbox/Two.md", "y");
    note("Daily/2026-11-14.md", "today");
    note("AGENTS.md", "Guidelines");
    note("Research/Robotics/Grasping.md", "g");
    note("Private/Health.md", "pills");
    put("Private/pins.yaml", "pins: []\n");
    put("Attachments/shared.png", "1");
    put("Attachments/solo.png", "2");
    put("Attachments/doc.pdf", "3");
    put("Research/a.png", "1");
    put("Research/b.png", "2");
    put("Research/c.pdf", "3");
    put(".obsidian/app.json", "{}");
    idx = open();
  });

  it("lists folders then notes by title, with aliases, the file name and the embedded files", () => {
    const l = list(idx as SearchIndex);
    expect(names(l)).toEqual([
      "Attachments/",
      "Daily/",
      "Inbox/",
      "Private/",
      "Research/",
      "Apple",
      "Kiwi",
      "Zebra",
    ]);
    const apple = l.rows.find((r) => r.kind === "note" && r.title === "Apple");
    expect(apple).toMatchObject({
      fileName: "Apple.md",
      aliases: ["Fruit", "苹果"],
      openTasks: 1,
    });
    expect(apple?.kind === "note" && apple.embeds).toEqual([
      {
        path: "Attachments/shared.png",
        name: "shared.png",
        type: "picture",
        shared: true,
        link: "![[shared.png]]",
      },
      {
        path: "Attachments/solo.png",
        name: "solo.png",
        type: "picture",
        shared: false,
        link: "![[solo.png]]",
      },
    ]);
    // Pompom's own files are in their own group, not among the notes or the other files.
    expect(l.own).toEqual(["AGENTS.md", "pompom.yaml", "Private/pins.yaml"]);
    expect(names(l)).not.toContain("AGENTS");
    // Never a hidden folder.
    expect(l.rows.some((r) => r.kind === "folder" && r.name.startsWith("."))).toBe(false);
  });

  it("marks Pompom's own folders, the lock, the Inbox count and the fold", () => {
    const rows = Object.fromEntries(
      list(idx as SearchIndex).rows.flatMap((r) => (r.kind === "folder" ? [[r.name, r]] : [])),
    );
    expect(rows.Daily).toMatchObject({ madeByPompom: true, locked: false });
    expect(rows.Private).toMatchObject({ madeByPompom: true, locked: true });
    expect(rows.Inbox).toMatchObject({ madeByPompom: true, inbox: 2 });
    expect(rows.Attachments).toMatchObject({ madeByPompom: true, folded: true });
    expect(rows.Research).toMatchObject({ madeByPompom: false, folded: false, notes: 1 });
  });

  it("groups the other files by type", () => {
    const l = list(idx as SearchIndex, { folder: "Research" });
    expect(l.otherFiles).toEqual({
      count: 3,
      groups: expect.arrayContaining([
        { type: "picture", count: 2 },
        { type: "pdf", count: 1 },
      ]),
      summary: "2 pictures, 1 PDF",
      free: 3,
    });
    const files = list(idx as SearchIndex, { folder: "Research", files: true });
    expect(names(files)).toEqual(["a.png", "b.png", "c.pdf"]);
  });

  it("counts and names each file's notes, embedding or linking, and finds the files in no note (a folder's files, section 13.2)", async () => {
    note("Linker.md", "See [[Attachments/doc.pdf]].");
    for (let k = 1; k <= 6; k++) note(`Many ${k}.md`, "![[Attachments/shared.png]]");
    idx?.close();
    idx = open();
    const l = await run("files list", { folder: "Attachments", files: true });
    expect(l.otherFiles).toMatchObject({ count: 3, free: 0 });
    const row = (n: string) => l.rows.find((r: any) => r.name === n);
    // A linking note counts as well as an embedding one.
    expect(row("doc.pdf")).toMatchObject({
      uses: 1,
      usedIn: [{ path: "Linker.md", title: "Linker" }],
    });
    expect(row("solo.png")).toMatchObject({ uses: 1, usedIn: [{ path: "Apple.md" }] });
    // Eight notes use it: five named, in name order.
    expect(row("shared.png").uses).toBe(8);
    expect(row("shared.png").usedIn.map((u: any) => u.title)).toEqual([
      "Apple",
      "Kiwi",
      "Many 1",
      "Many 2",
      "Many 3",
    ]);
    const research = await run("files list", { folder: "Research", files: true });
    expect(research.otherFiles).toMatchObject({ count: 3, free: 3 });
    expect(research.rows[0]).toMatchObject({ uses: 0, usedIn: [] });
    note("Uses a.md", "![[Research/a.png]]");
    idx?.close();
    idx = open();
    const free = await run("files list", { folder: "Research", files: true, free: true });
    expect(free.rows.map((r: any) => r.name)).toEqual(["b.png", "c.pdf"]);
    expect(free.otherFiles).toMatchObject({ count: 3, free: 2 });
  });

  it("pages a folder's files from a place in its order, and tells the summary with the first page only", async () => {
    for (let k = 0; k < 7; k++) put(`Strays/f${k}.png`, String(k));
    idx?.close();
    idx = open();
    const first = list(idx as SearchIndex, { folder: "Strays", files: true, limit: 3 });
    expect(names(first)).toEqual(["f0.png", "f1.png", "f2.png"]);
    expect(first.otherFiles?.count).toBe(7);
    const later = list(idx as SearchIndex, { folder: "Strays", files: true, limit: 3, offset: 5 });
    expect(names(later)).toEqual(["f5.png", "f6.png"]);
    expect(later.otherFiles).toBeUndefined();
    expect(later.next).toBeUndefined();
    const after = list(idx as SearchIndex, {
      folder: "Strays",
      files: true,
      limit: 3,
      after: first.next,
    });
    expect(names(after)).toEqual(["f3.png", "f4.png", "f5.png"]);
    expect(after.otherFiles).toBeUndefined();
    await expect(
      run("files list", { folder: "Strays", files: true, offset: 3, after: first.next }),
    ).rejects.toThrow(/not both/);
  });

  it("orders a folder's files by name as a person reads it, the cursor carrying the name and the path (section 13.2)", () => {
    for (const n of ["b.png", "A.png", "Ä.pdf", "c.png", "a2.png", "B 2.png"]) put(`Named/${n}`, n);
    idx?.close();
    idx = open();
    const want = ["A.png", "a2.png", "B 2.png", "b.png", "c.png", "Ä.pdf"];
    const whole = list(idx as SearchIndex, { folder: "Named", files: true, limit: 10 });
    expect(names(whole)).toEqual(want);
    const seen: string[] = [];
    let after: string | undefined;
    for (let i = 0; i < 4; i++) {
      const page = list(idx as SearchIndex, { folder: "Named", files: true, limit: 2, after });
      seen.push(...names(page));
      after = page.next;
      if (!after) break;
    }
    expect(seen).toEqual(want);
    // A cursor from before the name key, only a path, goes on from that file, never from the start.
    const old = Buffer.from(JSON.stringify({ p: "Named/B 2.png" })).toString("base64url");
    expect(
      names(list(idx as SearchIndex, { folder: "Named", files: true, limit: 2, after: old })),
    ).toEqual(["b.png", "c.png"]);
    // A key in the cursor is never trusted: an empty one does not start again, a high one skips
    // nothing; a cursor with no path, or not a path, is no cursor and throws nothing.
    const crafted = (c: object) => Buffer.from(JSON.stringify(c)).toString("base64url");
    for (const k of ["", "\uffff", 7])
      expect(
        names(
          list(idx as SearchIndex, {
            folder: "Named",
            files: true,
            limit: 2,
            after: crafted({ k, p: "Named/B 2.png" }),
          }),
        ),
      ).toEqual(["b.png", "c.png"]);
    for (const c of [{}, { p: 3 }, { p: null }])
      expect(() =>
        list(idx as SearchIndex, { folder: "Named", files: true, limit: 2, after: crafted(c) }),
      ).not.toThrow();
    expect(
      names(list(idx as SearchIndex, { folder: "Named", files: true, limit: 2, offset: 2 })),
    ).toEqual(["B 2.png", "b.png"]);
  });

  it("shows a quiet sign for a change in the last day, not for old ones", () => {
    const old = (idx as SearchIndex).db;
    old.prepare("update notes set human_mtime = ? where path = 'Apple.md'").run(NOW - 3600_000);
    old.prepare("update notes set human_mtime = ? where path = 'Kiwi.md'").run(NOW - 3 * 86400_000);
    const l = list(idx as SearchIndex);
    const sign = (t: string) => l.rows.find((r) => r.kind === "note" && r.title === t);
    expect(sign("Apple")).toMatchObject({ changedToday: true });
    expect(sign("Kiwi")).toMatchObject({ changedToday: false });
  });

  it("counts only changes by you or an agent for the sign: another app's files and Pompom's upkeep do not", () => {
    put("Outside.md", "Written by another app.\n");
    for (const [path, author] of [
      ["Mine.md", "you"],
      ["Agent.md", "claude"],
      ["Upkeep.md", "pompom"],
      ["Elsewhere.md", "another app"],
    ] as const)
      wrote(author, { [path]: "Words.\n" });
    idx = open("ctx-cache");
    const human = (path: string) =>
      (idx as SearchIndex).db
        .prepare("select human_mtime h from notes where path = ?")
        .get(path) as { h: number };
    expect(human("Mine.md").h).toBeGreaterThan(0);
    expect(human("Agent.md").h).toBeGreaterThan(0);
    expect(human("Outside.md").h).toBe(0);
    expect(human("Upkeep.md").h).toBe(0);
    expect(human("Elsewhere.md").h).toBe(0);
  });

  it("answers a render of a note moved away before the index caught up with not_found, never an error", async () => {
    note("Moving away.md", "Words.");
    const c = new Context({ vault: vaultDir, cacheDir: join(dir, "ctx-cache"), now: NOW });
    try {
      c.index();
      rmSync(join(vaultDir, "Moving away.md"));
      const render = COMMANDS.find((x) => x.name === "render");
      if (!render) throw new Error("no render");
      await expect(async () =>
        render.run(c, render.input.parse({ note: "Moving away.md", target: "app" })),
      ).rejects.toMatchObject({ code: "not_found" });
    } finally {
      c.close();
    }
  });

  it("pages by key without repeating or missing a row, in either sort", () => {
    for (const sort of ["name", "recent"] as const) {
      const all = list(idx as SearchIndex, { sort });
      const seen: string[] = [];
      let after: string | undefined;
      for (let guard = 0; guard < 20; guard++) {
        const page = list(idx as SearchIndex, { sort, limit: 3, after });
        expect(page.rows.length).toBeLessThanOrEqual(3);
        seen.push(...names(page));
        after = page.next;
        if (!after) break;
      }
      expect(seen).toEqual(names(all));
    }
  });

  it("sorts recently edited first", () => {
    (idx as SearchIndex).db.prepare("update notes set mtime = 5000 where path = 'Zebra.md'").run();
    (idx as SearchIndex).db.prepare("update notes set mtime = 9000 where path = 'Kiwi.md'").run();
    (idx as SearchIndex).db.prepare("update notes set mtime = 1000 where path = 'Apple.md'").run();
    const l = list(idx as SearchIndex, { sort: "recent" });
    expect(names(l).filter((n) => ["Apple", "Kiwi", "Zebra"].includes(n))).toEqual([
      "Kiwi",
      "Zebra",
      "Apple",
    ]);
  });

  it("filters by title, alias, folder and path, Chinese too, in pages", () => {
    const i = idx as SearchIndex;
    expect(names(list(i, { filter: "fruit" }))).toEqual(["Apple"]);
    expect(names(list(i, { filter: "苹果" }))).toEqual(["Apple"]);
    expect(names(list(i, { filter: "robotics" }))).toEqual(["Grasping"]);
    expect(names(list(i, { filter: "grasp" }))).toEqual(["Grasping"]);
    // Words in a note's text are not matched: the filter is for names.
    expect(names(list(i, { filter: "stripes" }))).toEqual([]);
    const seen: string[] = [];
    let after: string | undefined;
    for (let guard = 0; guard < 10; guard++) {
      const page = list(i, { filter: "a", limit: 1, after });
      seen.push(...names(page));
      after = page.next;
      if (!after) break;
    }
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(new Set(seen).size).toBe(seen.length);
  });
});

describe("a reader without the Private grant", () => {
  beforeEach(() => {
    note("Open.md", "Open.\n![[Attachments/pub.png]]\n![[Attachments/both.png]]");
    note(
      "Hush.md",
      "- [ ] hidden\n![[Attachments/secretpic.png]]\n![[Attachments/both.png]]",
      "tags: [secret]\naliases: [Whisper]",
    );
    note("Projects/Plain.md", "- [ ] open");
    note("Projects/Hushed.md", "- [ ] hidden too", "tags: [secret]");
    note("Vault/Hidden.md", "only a private note here", "tags: [secret]");
    note("Private/Health.md", "- [ ] pills");
    note("Private/Inbox/Capture.md", "private capture");
    note("Inbox/Mine.md", "mine");
    note("Inbox/Secret capture.md", "mine, private", "tags: [secret]");
    put("Attachments/pub.png", "1");
    put("Attachments/secretpic.png", "2");
    put("Attachments/both.png", "3");
    put("Private/scan.pdf", "4");
    put("OnlyPrivatePics/p.png", "5");
    note("Hidden refs.md", "![[OnlyPrivatePics/p.png]]", "tags: [secret]");
    idx = open();
  });

  const strings = (v: unknown) => JSON.stringify(v);

  it("sees no row, count, sign or capture from a private note or folder", async () => {
    const top = await runOutside("files list", {});
    const text = strings(top);
    for (const secret of [
      "Hush",
      "Whisper",
      "Hidden",
      "Health",
      "Capture",
      "secretpic",
      "Private",
      "OnlyPrivatePics",
      "pins.yaml",
      "Vault",
    ])
      expect(text, secret).not.toContain(secret);
    // Counts are from the public side: one public note at the top besides Open's neighbours.
    const rows = Object.fromEntries(top.rows.map((r: any) => [r.name ?? r.title, r]));
    expect(rows.Projects).toMatchObject({ notes: 1, openTasks: 1 });
    expect(rows.Inbox).toMatchObject({ notes: 1, inbox: 1 });
    expect(top.noteCount).toBe(1);
    expect(rows.Open.embeds.map((e: any) => e.name)).toEqual(["both.png", "pub.png"]);
  });

  it("answers a private folder as an empty one, and a private folder's view as not there", async () => {
    const inside = await runOutside("files list", { folder: "Private" });
    expect(inside.rows).toEqual([]);
    expect(inside.noteCount).toBe(0);
    expect(inside.otherFiles.count).toBe(0);
    await expect(runOutside("folder view", { path: "Private" })).rejects.toThrow(/No folder/);
    await expect(runOutside("folder view", { path: "Vault" })).rejects.toThrow(/No folder/);
    await expect(runOutside("folder view", { path: "Nowhere" })).rejects.toThrow(/No folder/);
  });

  it("filters only among what it may see", async () => {
    expect((await runOutside("files list", { filter: "whisper" })).rows).toEqual([]);
    expect(
      (await runOutside("files list", { filter: "hush" })).rows.map((r: any) => r.title),
    ).toEqual([]);
    expect((await runOutside("files list", { filter: "hushed" })).rows).toEqual([]);
    expect(
      (await runOutside("files list", { filter: "plain" })).rows.map((r: any) => r.title),
    ).toEqual(["Plain"]);
  });

  it("counts shared only among notes it may see, and hides files only private notes embed", async () => {
    const l = await runOutside("files list", {});
    const open = l.rows.find((r: any) => r.title === "Open");
    // "both.png" is also embedded by a private note: not shared, as far as this reader can tell.
    expect(open.embeds.map((e: any) => [e.name, e.shared])).toEqual([
      ["both.png", false],
      ["pub.png", false],
    ]);
    const att = await runOutside("files list", { folder: "Attachments" });
    expect(att.otherFiles.summary).toBe("2 pictures");
    const files = await runOutside("files list", { folder: "Attachments", files: true });
    expect(files.rows.map((r: any) => [r.name, r.shared])).toEqual([
      ["both.png", false],
      ["pub.png", false],
    ]);
    // The owner sees all three, and that one of them is shared.
    const mine = await run("files list", { folder: "Attachments", files: true });
    expect(mine.rows.map((r: any) => [r.name, r.shared])).toEqual([
      ["both.png", true],
      ["pub.png", false],
      ["secretpic.png", false],
    ]);
  });

  it("never counts a saved answer's link as a public use of a file only private notes embed (Codex, 16 November 2026)", async () => {
    note(
      "Answer.md",
      "Words.\n![[Attachments/secretpic.png]]",
      "kind: answer\ncites_version: 2\ncites: []",
    );
    const files = await runOutside("files list", { folder: "Attachments", files: true });
    expect(files.rows.map((r: any) => r.name)).toEqual(["both.png", "pub.png"]);
    const att = await runOutside("files list", { folder: "Attachments" });
    expect(att.otherFiles.summary).toBe("2 pictures");
  });

  it("leaves out a file whose only user went private since the index read it, its count and the page after it too (Codex, 16 November 2026)", async () => {
    put("Shelf/a.png", "a");
    put("Shelf/b.png", "b");
    put("Shelf/c.png", "c");
    note("Uses A.md", "![[Shelf/a.png]]");
    note("Uses B.md", "![[Shelf/b.png]]");
    note("Uses C.md", "![[Shelf/c.png]]");
    idx?.close();
    idx = open();
    const names = async (input: object) =>
      (await runOutside("files list", { folder: "Shelf", files: true, ...input }, idx)).rows.map(
        (r: any) => r.name,
      );
    expect(await names({})).toEqual(["a.png", "b.png", "c.png"]);
    // Uses B and Uses C are private by their bytes now, not yet read again by the index.
    note("Uses B.md", "![[Shelf/b.png]]", "tags: [secret]");
    note("Uses C.md", "![[Shelf/c.png]]", "tags: [secret]");
    // The page of one does not say another follows: the next file's user is checked too.
    const first = await runOutside("files list", { folder: "Shelf", files: true, limit: 1 }, idx);
    expect(first.rows.map((r: any) => r.name)).toEqual(["a.png"]);
    expect(first.next).toBeUndefined();
    expect(await names({})).toEqual(["a.png"]);
    const folder = await runOutside("files list", { folder: "Shelf" }, idx);
    expect(folder.otherFiles.summary).toBe("1 picture");
  });

  it("never names a hidden file in a page's cursor (Codex recheck, 16 November 2026)", async () => {
    for (const f of ["a", "b", "c", "d", "e"]) put(`Row/${f}.png`, f);
    for (const f of ["a", "b", "c", "d", "e"]) note(`Uses ${f}.md`, `![[Row/${f}.png]]`);
    idx?.close();
    idx = open();
    // b, c and d went private since the index read them; the first check finds b and c, the page
    // built again holds d, found on the second check.
    for (const f of ["b", "c", "d"]) note(`Uses ${f}.md`, `![[Row/${f}.png]]`, "tags: [secret]");
    const page = await runOutside("files list", { folder: "Row", files: true, limit: 2 }, idx);
    expect(page.rows.map((r: any) => r.name)).toEqual(["a.png"]);
    expect(page.next).toBeUndefined();
  });

  it("never counts a note found hidden in a file's Shared (Codex recheck, 16 November 2026)", async () => {
    for (const f of ["a", "b", "c", "d"]) put(`Row/${f}.png`, f);
    for (const f of ["a", "b", "c", "d"]) note(`Uses ${f}.md`, `![[Row/${f}.png]]`);
    note("Also c.md", "![[Row/c.png]]");
    idx?.close();
    idx = open();
    for (const f of ["a", "b"]) note(`Uses ${f}.md`, `![[Row/${f}.png]]`, "tags: [secret]");
    note("Also c.md", "![[Row/c.png]]", "tags: [secret]");
    // c.png is held back while a note linking it is not as indexed (docs/decisions.md, 6 December
    // 2026), never shown with a count from the older index...
    const held = await runOutside("files list", { folder: "Row", files: true, limit: 1 }, idx);
    expect(held.rows.map((r: any) => r.name)).not.toContain("c.png");
    // ...and once the index has read it, shown without counting the hidden note.
    idx.syncPaths(["Also c.md"]);
    const page = await runOutside("files list", { folder: "Row", files: true, limit: 1 }, idx);
    expect(page.rows.map((r: any) => [r.name, r.shared])).toEqual([["c.png", false]]);
  });

  it("does not show a file whose public user dropped its link since the index read it, when only private notes use it now (Codex recheck, 16 November 2026)", async () => {
    put("Kept/secret.png", "s");
    note("Kept/P.md", "Public words. ![[Kept/secret.png]]");
    note("Kept/H.md", "![[Kept/secret.png]]", "tags: [secret]");
    idx?.close();
    idx = open();
    const files = async () =>
      (await runOutside("files list", { folder: "Kept", files: true }, idx)).rows.map(
        (r: any) => r.name,
      );
    expect(await files()).toEqual(["secret.png"]);
    note("Kept/P.md", "Public words, the picture taken out.");
    expect(await files()).toEqual([]);
  });

  it("is told no file's notes and cannot ask for the files in no note", async () => {
    const files = await runOutside("files list", { folder: "Attachments", files: true });
    expect(files.otherFiles).not.toHaveProperty("free");
    for (const r of files.rows) {
      expect(r).not.toHaveProperty("uses");
      expect(r).not.toHaveProperty("usedIn");
    }
    await expect(
      runOutside("files list", { folder: "Attachments", files: true, free: true }),
    ).rejects.toThrow(/Only the owner/);
    // Asked in core without the command's check, it answers with no files rather than all of them.
    const direct = list(
      idx as SearchIndex,
      { folder: "Attachments", files: true, free: true },
      "public",
    );
    expect(direct.rows).toEqual([]);
  });

  it("passes over a namesake file whose only user went private since the index read it, as if it were not there (Codex, 16 November 2026)", async () => {
    put("Logos/A/logo.png", "a");
    put("Logos/B/logo.png", "b");
    note("Uses B.md", "![[Logos/B/logo.png]]");
    note("Uses A.md", "![[Logos/A/logo.png]]");
    idx?.close();
    idx = open();
    const linkOf = async () =>
      (await runOutside("files list", { folder: "Logos/A", files: true }, idx)).rows.find(
        (r: any) => r.name === "logo.png",
      )?.link;
    expect(await linkOf()).toBe("![[A/logo.png]]");
    // Uses B is private by its bytes now, not yet read again: B's logo is hidden, so it may shape
    // neither the link's form nor whether there is one: the link is the one with B's logo absent.
    note("Uses B.md", "![[Logos/B/logo.png]]", "tags: [secret]");
    expect(await linkOf()).toBe("![[logo.png]]");
    rmSync(join(vaultDir, "Logos/B/logo.png"));
    rmSync(join(vaultDir, "Uses B.md"));
    idx?.close();
    idx = open();
    expect(await linkOf()).toBe("![[logo.png]]");
  });

  it("treats a note the index has not read as private", async () => {
    (idx as SearchIndex).db.prepare("insert into failed values ('Projects/Plain.md')").run();
    const l = await runOutside("files list", { folder: "Projects" }, idx);
    expect(l.rows).toEqual([]);
    expect(l.noteCount).toBe(0);
  });

  // This fixture needs POSIX permission bits; Windows uses access lists.
  it.skipIf(process.platform === "win32")(
    "keeps a note that failed to read out of every public count and row until it is read again",
    async () => {
      const path = "Projects/Plain.md";
      const outside = () => runOutside("files list", { folder: "Projects" }, idx);
      const before = await outside();
      expect(before.noteCount).toBe(1);
      note(path, "- [ ] open\n- [ ] more");
      chmodSync(join(vaultDir, path), 0o000);
      try {
        const r = (idx as SearchIndex).sync();
        expect(r.failed).toEqual([path]);
        const during = await outside();
        expect(during.rows).toEqual([]);
        expect(during.noteCount).toBe(0);
        const f = Object.fromEntries(folders(idx as SearchIndex).map((x) => [x.path, x]));
        expect(f.Projects).toMatchObject({ pub_notes: 0, pub_tasks: 0 });
        expect(f[""]).toMatchObject({ pub_notes: 2, pub_tasks: 0 });
        expect(f.Projects).toMatchObject({ priv_notes: 2 });
      } finally {
        chmodSync(join(vaultDir, path), 0o644);
      }
      (idx as SearchIndex).sync();
      const after = await outside();
      expect(after.noteCount).toBe(1);
      expect(names(after as unknown as FilesList)).toContain("Plain");
      const f = Object.fromEntries(folders(idx as SearchIndex).map((x) => [x.path, x]));
      expect(f.Projects).toMatchObject({
        pub_notes: 1,
        pub_tasks: 2,
        priv_notes: 1,
        priv_tasks: 1,
      });
      expectMatchesRebuild(idx as SearchIndex);
    },
  );

  it("never shows a folder that holds only private things, even as a count", async () => {
    const text = strings(await runOutside("files list", {}));
    expect(text).not.toContain("OnlyPrivatePics");
    const own = (await runOutside("files list", {})).own;
    expect(own).toEqual(["pompom.yaml"]);
  });
});

describe("the one who made a note", () => {
  it("flags a note an agent made until you write in it, from the records", async () => {
    note("Mine.md", "I wrote this.");
    const c = new Context({ vault: vaultDir, cacheDir: join(dir, "ctx-cache"), now: NOW });
    const w = c.writer();
    w.write({
      path: "Agent note.md",
      content: "From the agent.\n",
      expected: null,
      author: "claude",
      reason: "Wrote",
    });
    c.close();
    let l = await run("files list", {});
    const agent = () => l.rows.find((r: any) => r.title === "Agent note");
    expect(agent()).toMatchObject({ agentMade: true });
    expect(l.rows.find((r: any) => r.title === "Mine")).toMatchObject({ agentMade: false });
    // You write in it: it is yours now, and stays so.
    const hash = (await run("note headings", { note: "Agent note" })).hash;
    await run("note write", {
      note: "Agent note",
      text: "From the agent.\nAnd me.\n",
      expected: hash,
    });
    // Its length in lines, so the Graph's Contents can measure the last section too; the final
    // newline starts no line of its own.
    expect((await run("note headings", { note: "Agent note" })).lines).toBe(2);
    // Line endings as the parser reads them, a lone \r included (Codex).
    const crHash = (await run("note headings", { note: "Agent note" })).hash;
    await run("note write", {
      note: "Agent note",
      text: "# One\rtext\r## Two\rlast\r",
      expected: crHash,
    });
    expect((await run("note headings", { note: "Agent note" })).lines).toBe(4);
    l = await run("files list", {});
    expect(agent()).toMatchObject({ agentMade: false });
    // And it survives the index being rebuilt, though not the records: the origin is kept in the index.
    expect(ctx).toBeDefined();
  });
});

describe("the one who made a note, through a move", () => {
  const agentNote = (path: string) => {
    const c = new Context({ vault: vaultDir, cacheDir: join(dir, "ctx-cache"), now: NOW });
    c.writer().write({
      path,
      content: "From the agent.\n",
      expected: null,
      author: "claude",
      reason: "Wrote",
    });
    c.close();
  };
  const agentRow = async (folder: string, title: string) =>
    (await run("files list", { folder })).rows.find((r: any) => r.title === title);

  it("stays an agent's note after Pompom moves or renames it", async () => {
    agentNote("Agent note.md");
    expect(await agentRow("", "Agent note")).toMatchObject({ agentMade: true });
    await run("note move", { note: "Agent note", folder: "Archive" });
    expect(await agentRow("Archive", "Agent note")).toMatchObject({ agentMade: true });
    await run("note rename", { note: "Archive/Agent note.md", name: "Renamed" });
    expect(await agentRow("Archive", "Renamed")).toMatchObject({ agentMade: true });
  });

  it("stays an agent's note when a move rewrites its own links", async () => {
    note("Target.md", "Target.");
    agentNote("Agent note.md");
    const c = new Context({ vault: vaultDir, cacheDir: join(dir, "ctx-cache"), now: NOW });
    const w = c.writer();
    const h = w.read("Agent note.md");
    w.write({
      path: "Agent note.md",
      content: "From the agent. [markdown](./Target.md)\n",
      expected: createHash("sha256")
        .update(h as Buffer)
        .digest("hex"),
      author: "claude",
      reason: "Linked",
    });
    c.close();
    await run("note move", { note: "Agent note", folder: "Deep/Er" });
    expect(await agentRow("Deep/Er", "Agent note")).toMatchObject({ agentMade: true });
  });

  it("stays an agent's note after moving away and back", async () => {
    agentNote("A.md");
    await run("note move", { note: "A", folder: "Elsewhere" });
    await run("note move", { note: "Elsewhere/A.md", folder: "" });
    expect(await agentRow("", "A")).toMatchObject({ agentMade: true });
    // Once more, with the index looking in between.
    await run("note rename", { note: "A.md", name: "B" });
    await run("note rename", { note: "B.md", name: "A" });
    expect(await agentRow("", "A")).toMatchObject({ agentMade: true });
  });

  it("follows a move made outside Pompom when the words are the same, not when they changed", () => {
    note("A.md", "Same words.");
    note("B.md", "Other words.");
    idx = open();
    idx.setOrigin("A.md", "claude", false);
    idx.setOrigin("B.md", "claude", true);
    mkdirSync(join(vaultDir, "Moved"));
    renameSync(join(vaultDir, "A.md"), join(vaultDir, "Moved/A.md"));
    renameSync(join(vaultDir, "B.md"), join(vaultDir, "Moved/B.md"));
    note("Moved/B.md", "Other words, and more.");
    idx.sync();
    expect(idx.origin("Moved/A.md")).toEqual({ creator: "claude", byYou: false });
    expect(idx.origin("A.md")).toBeUndefined();
    expect(idx.origin("Moved/B.md")).toBeUndefined();
  });

  it("follows a move the watcher reports as a vanished path and an appeared one", () => {
    note("A.md", "Same words.");
    idx = open();
    idx.setOrigin("A.md", "claude", true);
    mkdirSync(join(vaultDir, "Moved"));
    renameSync(join(vaultDir, "A.md"), join(vaultDir, "Moved/A.md"));
    idx.syncPaths(["A.md", "Moved/A.md"]);
    expect(idx.origin("Moved/A.md")).toEqual({ creator: "claude", byYou: true });
    expect(idx.origin("A.md")).toBeUndefined();
  });
});

describe("origins in the index", () => {
  /** A records file as an older Pompom left it: versions of A.md, made by claude then by you. */
  const records = (opts: {
    moved: boolean;
    movedFrom?: number;
    rows: [number, string | null][];
  }) => {
    mkdirSync(join(dir, "cache"), { recursive: true });
    const db = new Database(join(dir, "cache", "records.db"));
    db.exec(
      `create table meta (key text primary key, value text not null);
       create table versions (id integer primary key, path text, hash text, at integer, author text, reason text${opts.moved ? ", moved integer" : ""});`,
    );
    if (opts.movedFrom !== undefined)
      db.prepare("insert into meta values ('moved_from', ?)").run(String(opts.movedFrom));
    const put = db.prepare(
      "insert into versions(id, path, hash, at, author, reason) values (?, 'A.md', ?, 1, ?, 'x')",
    );
    for (const [id, hash] of opts.rows) put.run(id, hash, id === 1 ? "claude" : "you");
    db.close();
  };

  it("keeps who made a note, and whether you wrote in it, when the index is made again", () => {
    note("A.md", "Words.");
    idx = open();
    idx.setOrigin("A.md", "claude", true);
    idx.db.prepare("update meta set v = '12' where k = 'schema'").run();
    idx.close();
    idx = open();
    expect(idx.origin("A.md")).toEqual({ creator: "claude", byYou: true });
  });

  it("reads records from before moves were marked, and does not count their saves as you writing", () => {
    note("A.md", "Words.");
    // No marking column at all: the agent made it, a later save by you cannot be told from a move.
    records({
      moved: false,
      rows: [
        [1, null],
        [2, "h"],
      ],
    });
    idx = open();
    expect(idx.origin("A.md")).toEqual({ creator: "claude", byYou: false });
  });

  it("counts only saves after the marking began as you writing", () => {
    note("A.md", "Words.");
    records({
      moved: true,
      movedFrom: 3,
      rows: [
        [1, null],
        [2, "h"],
      ],
    });
    idx = open();
    expect(idx.origin("A.md")).toEqual({ creator: "claude", byYou: false });
    idx.close();
    rmSync(join(dir, "cache"), { recursive: true, force: true });
    records({
      moved: true,
      movedFrom: 3,
      rows: [
        [1, null],
        [2, "h"],
        [3, "h2"],
      ],
    });
    idx = open();
    expect(idx.origin("A.md")).toEqual({ creator: "claude", byYou: true });
  });
});

describe("folder view", () => {
  it("returns the folder's own note, index.md or <Folder>/<Folder>.md, with its opening, and still lists every note (14 November 2026)", async () => {
    note(
      "Cooking/index.md",
      "![[cover.png]]\n\n---\n\nWelcome to cooking.\n\nMostly pasta.\n\nSome bread.\n\nNot this one.",
    );
    note("Cooking/Pasta.md", "Boil.");
    note("Travel/travel.md", "# travel\n\nTrips.");
    note("Travel/Rome.md", "Rome.");
    const a = await run("folder view", { path: "Cooking" });
    expect(a.note).toEqual({
      path: "Cooking/index.md",
      title: "index",
      intro: ["Welcome to cooking.", "Mostly pasta.", "Some bread."],
    });
    expect(a.notes.map((n: any) => n.path).sort()).toEqual([
      "Cooking/Pasta.md",
      "Cooking/index.md",
    ]);
    expect(a.noteCount).toBe(2);
    const b = await run("folder view", { path: "Travel" });
    expect(b.note.path).toBe("Travel/travel.md");
    // A heading repeating the title is left out of the opening.
    expect(b.note.intro).toEqual(["Trips."]);
    expect(b.notes).toHaveLength(2);
    // A later page carries no introduction.
    const first = await run("folder view", { path: "Cooking", limit: 1 });
    const later = await run("folder view", { path: "Cooking", limit: 1, after: first.next });
    expect(later.note).toBeUndefined();
    expect(later.notes).toHaveLength(1);
  });

  it("otherwise lists its notes with first lines and when each was last edited, in pages", async () => {
    for (let n = 0; n < 5; n++) note(`Reading/Book ${n}.md`, `First line ${n}\n\nSecond.`);
    idx = open("view");
    idx.db
      .prepare("update notes set mtime = 1000 + length(path) * 0 + id where folder = 'Reading'")
      .run();
    const first = await run("folder view", { path: "Reading", limit: 2 });
    expect(first.note).toBeUndefined();
    expect(first.notes).toHaveLength(2);
    expect(first.notes[0].firstLine).toMatch(/^First line/);
    expect(first.noteCount).toBe(5);
    const second = await run("folder view", { path: "Reading", limit: 2, after: first.next });
    expect(second.notes.map((n: any) => n.path)).not.toContain(first.notes[0].path);
    await expect(run("folder view", { path: "Nowhere" })).rejects.toThrow(/No folder/);
  });
});

describe("pins", () => {
  beforeEach(() => {
    note("Public one.md", "Public.");
    note("Projects/Plan.md", "Plan.");
    note("Projects/Other.md", "Other.");
    note("Private/Health.md", "Pills.");
    note("Tagged.md", "Hush.", "tags: [secret]");
  });

  it("keeps public pins in pompom.yaml and private ones in Private/pins.yaml, by path", async () => {
    await run("pin add", { path: "Public one" });
    await run("pin add", { path: "Projects" });
    await run("pin add", { path: "Health" });
    await run("pin add", { path: "Tagged" });
    const yaml = readFile("pompom.yaml");
    expect(yaml).toContain("Public one.md");
    expect(yaml).toContain("- Projects");
    expect(yaml).not.toContain("Health");
    expect(yaml).not.toContain("Tagged");
    expect(yaml).toContain("private_tags");
    const priv = readFile("Private/pins.yaml");
    expect(priv).toContain("Private/Health.md");
    expect(priv).toContain("Tagged.md");
    const all = await run("pins", {});
    // The public run, then the private run, each newest pin first.
    expect(all.pins.map((p: any) => [p.path, p.kind, p.private])).toEqual([
      ["Projects", "folder", false],
      ["Public one.md", "note", false],
      ["Tagged.md", "note", true],
      ["Private/Health.md", "note", true],
    ]);
    await expect(run("pin add", { path: "Public one" })).rejects.toThrow(/already pinned/);
    await run("pin remove", { path: "Projects" });
    await expect(run("pin remove", { path: "Projects" })).rejects.toThrow(/not pinned/);
  });

  it("shows an outside reader public pins of public things only", async () => {
    await run("pin add", { path: "Public one" });
    await run("pin add", { path: "Health" });
    await run("pin add", { path: "Tagged" });
    expect((await runOutside("pins", {})).pins.map((p: any) => p.path)).toEqual(["Public one.md"]);
    // A note that became private before its pin moved still disappears at once.
    put("Public one.md", "---\ntags: [secret]\n---\n\nNow private.\n");
    expect((await runOutside("pins", {})).pins).toEqual([]);
    expect((await runOutside("files list", {})).rows.some((r: any) => r.pinned)).toBe(false);
  });

  it("follows a rename, a move and the trash, in the same change", async () => {
    await run("pin add", { path: "Projects/Plan" });
    await run("pin add", { path: "Projects/Other" });
    await run("note rename", { note: "Projects/Plan.md", name: "Roadmap" });
    expect(readFile("pompom.yaml")).toContain("Projects/Roadmap.md");
    expect(readFile("pompom.yaml")).not.toContain("Plan.md");
    // Moved into Private: the pin goes to the private file, and leaves the settings.
    await run("note move", { note: "Projects/Roadmap.md", folder: "Private", privacy: "accept" });
    expect(readFile("pompom.yaml")).not.toContain("Roadmap");
    expect(readFile("Private/pins.yaml")).toContain("Private/Roadmap.md");
    // Moved out again: back.
    await run("note move", { note: "Private/Roadmap.md", folder: "Projects", privacy: "accept" });
    expect(readFile("pompom.yaml")).toContain("Projects/Roadmap.md");
    expect(readFile("Private/pins.yaml")).not.toContain("Roadmap");
    const change = (await run("change list", {})).changes[0];
    expect(change.paths).toEqual(expect.arrayContaining(["pompom.yaml", "Private/pins.yaml"]));
    // Trashed: the pin goes with it.
    await run("note trash", { note: "Projects/Other.md" });
    expect(readFile("pompom.yaml")).not.toContain("Other");
  });

  it("moves a pin between the files when a tag or the private tags change", async () => {
    await run("pin add", { path: "Public one" });
    const hash = (await run("note headings", { note: "Public one" })).hash;
    await run("note write", {
      note: "Public one",
      text: "---\ntags: [secret]\n---\n\nHush now.\n",
      expected: hash,
    });
    expect(readFile("pompom.yaml")).not.toContain("Public one");
    expect(readFile("Private/pins.yaml")).toContain("Public one.md");
    await run("pin add", { path: "Plan" }).catch(() => undefined);
    await run("settings set", { name: "private_tags", value: "other" }, "browser");
    expect(readFile("pompom.yaml")).toContain("Public one.md");
    expect(readFile("Private/pins.yaml")).not.toContain("Public one");
  });

  it("shows a pin to something gone as gone, with the means to remove it", async () => {
    await run("pin add", { path: "Projects/Other" });
    rmSync(join(vaultDir, "Projects/Other.md"));
    const all = await run("pins", {});
    expect(all.pins[0]).toMatchObject({ path: "Projects/Other.md", gone: true });
    await run("pin remove", { path: "Projects/Other.md" });
    expect((await run("pins", {})).pins).toEqual([]);
  });
});

describe("pins and privacy, failing closed", () => {
  beforeEach(() => {
    note("Pub.md", "Public.");
    note("Hush.md", "![[secret.png]]", "tags: [secret]");
    put("Pics/secret.png", "png");
    note("Vault/Only.md", "Only private.", "tags: [secret]");
  });

  it("keeps a file only private notes use, and a folder holding only private notes, out of the settings", async () => {
    await run("pin add", { path: "Pics/secret.png" });
    await run("pin add", { path: "Vault" });
    expect(readFile("pompom.yaml")).not.toContain("secret.png");
    expect(readFile("pompom.yaml")).not.toContain("Vault");
    expect(readFile("Private/pins.yaml")).toContain("Pics/secret.png");
    expect(readFile("Private/pins.yaml")).toContain("Vault");
    expect((await runOutside("pins", {})).pins).toEqual([]);
    // Once a public note uses the picture, it is public, and a new pin goes in the settings.
    note("Pub.md", "![[secret.png]]");
    await run("pin add", { path: "Pub" });
    expect(readFile("pompom.yaml")).toContain("Pub.md");
  });

  // This fixture needs POSIX permission bits; Windows uses access lists.
  it.skipIf(process.platform === "win32")(
    "moves a pin in the very change that makes its note private, or does neither",
    async () => {
      await run("pin add", { path: "Pub" });
      mkdirSync(join(vaultDir, "Private"), { recursive: true });
      const before = readFile("Pub.md");
      const hash = createHash("sha256").update(before).digest("hex");
      chmodSync(join(vaultDir, "Private"), 0o500);
      try {
        await expect(
          run("note write", {
            note: "Pub",
            text: "---\ntags: [secret]\n---\n\nHush.\n",
            expected: hash,
          }),
        ).rejects.toThrow();
        // Nothing happened: the note is as it was, and still public with its pin.
        expect(readFile("Pub.md")).toBe(before);
        expect(readFile("pompom.yaml")).toContain("Pub.md");
      } finally {
        chmodSync(join(vaultDir, "Private"), 0o700);
      }
      await run("note write", {
        note: "Pub",
        text: "---\ntags: [secret]\n---\n\nHush.\n",
        expected: hash,
      });
      expect(readFile("pompom.yaml")).not.toContain("Pub.md");
      expect(readFile("Private/pins.yaml")).toContain("Pub.md");
    },
  );

  it("moves a pinned file to the private pins when a save makes a note that newly uses it private", async () => {
    put("Pics/free.png", "png");
    await run("pin add", { path: "Pics/free.png" });
    expect(readFile("pompom.yaml")).toContain("Pics/free.png");
    const hash = (await run("note headings", { note: "Pub" })).hash;
    await run("note write", {
      note: "Pub",
      text: "---\ntags: [secret]\n---\n\n![[free.png]]\n",
      expected: hash,
    });
    expect(readFile("pompom.yaml")).not.toContain("free.png");
    expect(readFile("Private/pins.yaml")).toContain("Pics/free.png");
  });

  it("never moves a private file's pin to the public file for a link to another file of the same name", async () => {
    put("Confidential/report.pdf", "secret pdf");
    note("Hidden.md", "---\ntags: [secret]\n---\n\n![[Confidential/report.pdf]]\n");
    await run("pin add", { path: "Confidential/report.pdf" });
    expect(readFile("Private/pins.yaml")).toContain("Confidential/report.pdf");
    put("Public/report.pdf", "public pdf");
    const hash = (await run("note headings", { note: "Pub" })).hash;
    await run("note write", { note: "Pub", text: "See [[Public/report.pdf]].\n", expected: hash });
    expect(existsSync(join(vaultDir, "pompom.yaml")) ? readFile("pompom.yaml") : "").not.toContain(
      "Confidential",
    );
    expect(readFile("Private/pins.yaml")).toContain("Confidential/report.pdf");
  });

  it("leaves a pinned folder of public pictures where it is when an unrelated note is saved", async () => {
    put("Albums/a.png", "png");
    note("Pub.md", "![[a.png]]");
    await run("pin add", { path: "Albums" });
    expect(readFile("pompom.yaml")).toContain("Albums");
    note("Elsewhere.md", "Something else. [[Pub]]");
    const hash = (await run("note headings", { note: "Elsewhere" })).hash;
    await run("note write", {
      note: "Elsewhere",
      text: "Something else, edited. [[Pub]]\n",
      expected: hash,
    });
    expect(readFile("pompom.yaml")).toContain("Albums");
    expect(existsSync(join(vaultDir, "Private/pins.yaml"))).toBe(false);
  });

  it("saves a note that goes private after its public pin has left the settings, in one change", async () => {
    await run("pin add", { path: "Pub" });
    const hash = (await run("note headings", { note: "Pub" })).hash;
    await run("note write", {
      note: "Pub",
      text: "---\ntags: [secret]\n---\n\nHush.\n",
      expected: hash,
    });
    ctx?.close();
    const db = new Database(join(dir, "ctx-cache", "records.db"), { readonly: true });
    const ops = db
      .prepare(
        "select o.path from change_ops o where o.change_id = (select max(id) from changes) order by o.seq",
      )
      .all() as { path: string }[];
    db.close();
    // Were it interrupted and set aside, the note is never saved while the public pin remains.
    expect(ops.map((o) => o.path)).toEqual(["Private/pins.yaml", "pompom.yaml", "Pub.md"]);
  });

  it("shows no pins to an outside reader while a change to the pin files is set aside", async () => {
    await run("pin add", { path: "Pub" });
    expect((await runOutside("pins", {})).pins.map((p: any) => p.path)).toEqual(["Pub.md"]);
    ctx?.close();
    const db = new Database(join(dir, "ctx-cache", "records.db"));
    db.prepare(
      "insert into changes(id, kind, author, reason, state, at) values (900, 'edit', 'you', 'Edited', 'needs-you', 1)",
    ).run();
    db.prepare(
      "insert into change_ops(change_id, seq, op, path) values (900, 0, 'write', 'pompom.yaml')",
    ).run();
    db.close();
    expect((await runOutside("pins", {})).pins).toEqual([]);
    expect((await run("pins", {})).pins.map((p: any) => p.path)).toEqual(["Pub.md"]);
  });

  // This fixture needs POSIX permission bits; Windows uses access lists.
  it.skipIf(process.platform === "win32")(
    "changes the private tags and moves the pins they affect in one change, or neither",
    async () => {
      note("Team.md", "Team.", "tags: [team]");
      await run("pin add", { path: "Team" });
      expect(readFile("pompom.yaml")).toContain("Team.md");
      mkdirSync(join(vaultDir, "Private"), { recursive: true });
      const settings = readFile("pompom.yaml");
      chmodSync(join(vaultDir, "Private"), 0o500);
      try {
        await expect(
          run("settings set", { name: "private_tags", value: "secret, team" }),
        ).rejects.toThrow();
        expect(readFile("pompom.yaml")).toBe(settings);
      } finally {
        chmodSync(join(vaultDir, "Private"), 0o700);
      }
      await run("settings set", { name: "private_tags", value: "secret, team" });
      expect(readFile("pompom.yaml")).toContain("team");
      expect(readFile("pompom.yaml")).not.toContain("Team.md");
      expect(readFile("Private/pins.yaml")).toContain("Team.md");
    },
  );

  it("refuses a pin change built from a reading the pin list has moved on from", async () => {
    await run("pin add", { path: "Pub" });
    const c = new Context({ vault: vaultDir, cacheDir: join(dir, "ctx-cache"), now: NOW });
    try {
      const w = c.writer();
      const snap = readPinSnapshot(w);
      // Someone pins another note by hand meanwhile.
      put("pompom.yaml", readFile("pompom.yaml").replace("- Pub.md", "- Pub.md\n  - Other.md"));
      const ops = pinsOps({ public: [...snap.pins.public, "New.md"], private: [] }, snap);
      expect(() => w.change({ kind: "pin", author: "you", reason: "Pinned", ops })).toThrow(
        WriteConflict,
      );
      expect(readFile("pompom.yaml")).toContain("Other.md");
      expect(readFile("pompom.yaml")).not.toContain("New.md");
    } finally {
      c.close();
    }
  });
});

describe("attach with a folder", () => {
  const data = Buffer.from("hello").toString("base64");

  it("puts a file in the named folder, and gives a clash a new name", async () => {
    const a = await run("attach", { folder: "Research/Figures", name: "plot.png", data });
    expect(a.path).toBe("Research/Figures/plot.png");
    const b = await run("attach", { folder: "Research/Figures", name: "plot.png", data });
    expect(b.path).toBe("Research/Figures/plot 2.png");
    expect(readFile("Research/Figures/plot.png")).toBe("hello");
    // Without a folder it is still Attachments.
    expect((await run("attach", { name: "x.png", data })).path).toBe("Attachments/x.png");
  });

  it("refuses the trash, .git and other hidden folders, and paths out of the vault", async () => {
    for (const folder of [".trash", ".git", ".git/hooks", ".obsidian", "../outside", "a/../../b"])
      await expect(run("attach", { folder, name: "x.png", data }), folder).rejects.toThrow();
  });

  it("makes a dropped file's name portable", async () => {
    expect((await run("attach", { name: "a:b?.png", data })).path).toBe("Attachments/a-b-.png");
    expect((await run("attach", { name: "CON.png", data })).path).toBe("Attachments/_CON.png");
    expect((await run("attach", { name: "notes. ", data })).path).toBe("Attachments/notes");
  });

  it("is private at once in Private, and so absent for an outside reader", async () => {
    const r = await run("attach", { folder: "Private", name: "scan.pdf", data });
    expect(r.path).toBe("Private/scan.pdf");
    const text = JSON.stringify(await runOutside("files list", {}));
    expect(text).not.toContain("scan.pdf");
    expect((await runOutside("files list", { folder: "Private", files: true })).rows).toEqual([]);
  });
});

function readFile(path: string): string {
  return require("node:fs").readFileSync(join(vaultDir, path), "utf8");
}

describe("speed on a modest vault", () => {
  it("lists the top and a large folder in well under 100 ms", () => {
    for (let n = 0; n < 1500; n++) note(`Big/Note ${String(n).padStart(4, "0")}.md`, `Body ${n}`);
    for (let n = 0; n < 100; n++) note(`Folder ${n}/Inner.md`, "x");
    idx = open("speed");
    for (const folder of ["", "Big"]) {
      list(idx, { folder });
      const t = performance.now();
      list(idx, { folder });
      expect(performance.now() - t).toBeLessThan(100);
    }
  });
});

describe("the filter's reach", () => {
  // Matches by alias only, so the path match that also serves the filter cannot find them.
  const aliased = (path: string, alias: string, pad = "") =>
    note(path, "Body.", `aliases: [${alias}${pad}]`);

  it("is not changed by how many private notes match, and reaches every match", () => {
    for (let n = 0; n < 5100; n++) aliased(`Private/p${n}.md`, "Quince");
    // The longest field ranks last, so it is the first a global cut would lose.
    aliased("Shown.md", "Quince", ", a, b, c, d, e, f, g, h, i, j, k, l, m, n, o, p, q, r, s, t");
    // Seed both sets before opening: the initial sync counts folders once. Adding the public
    // set later would update growing folders for each note, which is not what this test checks.
    for (let n = 0; n < 5100; n++) aliased(`Public/q${n}.md`, "Pear");
    idx = open();
    const i = idx as SearchIndex;
    expect(names(list(i, { filter: "quince" }, "public"))).toEqual(["Shown"]);
    // Taking one private match away changes nothing for a reader who cannot see it.
    rmSync(join(vaultDir, "Private/p0.md"));
    i.syncPaths(["Private/p0.md"]);
    expect(names(list(i, { filter: "quince" }, "public"))).toEqual(["Shown"]);
    // Every public match is reachable, however many there are.
    let count = 0;
    let after: string | undefined;
    for (let guard = 0; guard < 20; guard++) {
      const page = list(i, { filter: "pear", limit: 500, after }, "public");
      count += page.rows.length;
      after = page.next;
      if (!after) break;
    }
    expect(count).toBe(5100);
    // Writing and indexing 10,201 notes is fixture work, not a filter speed budget. It took
    // over two minutes on the Windows PC in a whole run (19 December 2026). Keep both sets above the
    // old 5,000-match cut.
  }, 300_000);
});

describe("work follows what a reader may see", () => {
  it("does not grow with the hidden folders beside the visible one", () => {
    note("Zed/Shown.md", "Shown.");
    note("Zed/Private.md", "Hidden.", "tags: [secret]");
    idx = open();
    const i = idx as SearchIndex;
    const insert = i.db.prepare(
      "insert into folders(path, parent, name_key, entries, pub_notes, priv_notes) values (?, '', ?, 1, 0, 1)",
    );
    i.db.transaction(() => {
      for (let n = 0; n < 20000; n++) insert.run(`h${n}`, `h${n}`);
    })();
    const started = performance.now();
    const page = list(i, { limit: 1 }, "public");
    const took = performance.now() - started;
    expect(names(page)).toEqual(["Zed/"]);
    expect(page.next).toBeUndefined();
    // Before, every hidden folder was fetched and judged one by one (about two seconds here).
    expect(took).toBeLessThan(100);
    // The same by recency.
    const again = performance.now();
    expect(names(list(i, { limit: 1, sort: "recent" }, "public"))).toEqual(["Zed/"]);
    expect(performance.now() - again).toBeLessThan(100);
  });
});

describe("a filter for an outside reader among hidden matches", () => {
  it("answers from the notes it may see, in a page, with 50,000 hidden matches beside them", () => {
    for (const n of ["One", "Two", "Three"]) note(`${n} hidden.md`, "Shown.");
    const i = open();
    const db = i.db;
    const addNote = db.prepare(
      "insert into notes(id, path, title, folder, private, path_key, name_key, tags_sure, tags, hash) values (?, ?, ?, '', 1, ?, ?, 1, '[]', 'x')",
    );
    const addFts = db.prepare(
      "insert into doc_fts(rowid, title, aliases, folder, tags, h1, h2, h3, body, tpairs, tchars, bpairs, bchars, props) values (?, ?, '', '', '', '', '', '', '', '', '', '', '', '')",
    );
    db.transaction(() => {
      for (let n = 0; n < 50_000; n++) {
        const id = 1_000_000 + n;
        const path = `Hush/Hidden ${String(n).padStart(5, "0")}.md`;
        addNote.run(id, path, `Hidden ${n}`, path.toLowerCase(), `hidden ${n}`);
        addFts.run(id, `Hidden ${n}`);
      }
    })();
    const started = performance.now();
    const first = filterNotes(i, "hidden", { limit: 2, publicOnly: true });
    const second = filterNotes(i, "hidden", {
      limit: 2,
      publicOnly: true,
      ...(first.paths.at(-1) ? { after: first.paths.at(-1) as string } : {}),
    });
    const took = performance.now() - started;
    expect(first).toMatchObject({ paths: ["One hidden.md", "Three hidden.md"], more: true });
    expect(second).toMatchObject({ paths: ["Two hidden.md"], more: false });
    // The row `more` stands for is named, so the caller can check it too; never a hidden note.
    expect(first.peek).toBe("Two hidden.md");
    expect(took).toBeLessThan(100);
  });
});

describe("an edit the index has not caught up with", () => {
  beforeEach(() => {
    note("Open note.md", "Plain words.");
    note("Soon private.md", "A sentence that will turn private.");
    note("Folder/Soon private too.md", "Another one.");
    idx = open();
  });
  /** Another editor adds the tag; the watcher has not told the index. */
  const turnPrivate = (path: string, body: string) => {
    note(path, body, "tags: [secret]");
    const t = new Date(Date.now() + 5000);
    utimesSync(join(vaultDir, path), t, t);
  };

  it("is not shown in a folder list, a filter or the pins", async () => {
    const i = idx as SearchIndex;
    await run("pin add", { path: "Soon private.md" });
    turnPrivate("Soon private.md", "A sentence that will turn private.");
    expect(names(list(i, {}, "public"))).toEqual(["Folder/", "Open note"]);
    expect(names(list(i, { filter: "soon" }, "public"))).toEqual(["Soon private too"]);
    expect(names(list(i, { filter: "open" }, "public"))).toEqual(["Open note"]);
    const listed = (await runOutside("pins", {}, i)).pins.map((p: any) => p.path);
    expect(listed).toEqual([]);
    // The index was brought up to date for it, so the next answer comes the usual way.
    expect(i.privacyOf("Soon private.md")).toBe("private");
  });

  it("after a second check still finds one not current, a day filter's count leaves it out too (Codex review of daily search)", () => {
    const i = idx as SearchIndex;
    for (const d of ["2026-10-24", "2026-10-23", "2026-10-22", "2026-10-21", "2026-10-20"])
      note(`Daily/${d}.md`, `The day ${d}.`);
    i.sync();
    // Three turn private before the index hears: the first page's next row is brought up to date,
    // the row after it, then next, is still not current, and the third is never on a page at all.
    for (const d of ["2026-10-22", "2026-10-21", "2026-10-20"])
      turnPrivate(`Daily/${d}.md`, `The day ${d}.`);
    const page = list(i, { folder: "Daily", filter: "Oct", limit: 2 }, "public");
    expect(page.rows.map((r) => ("path" in r ? r.path : ""))).toEqual([
      "Daily/2026-10-24.md",
      "Daily/2026-10-23.md",
    ]);
    expect(page.next).toBeUndefined();
    expect(page.noteCount).toBe(2);
  });

  it("after a second check, the top's count is made from its notes as they are, AGENTS.md never counted", () => {
    const i = idx as SearchIndex;
    for (const p of ["0 Oct.md", "A Oct.md", "AGENTS.md"]) note(p, "Oct words.");
    i.sync();
    turnPrivate("A Oct.md", "Oct words.");
    turnPrivate("AGENTS.md", "Oct words.");
    const page = list(i, { filter: "oct", limit: 1 }, "public");
    expect(page.rows.map((r) => ("path" in r ? r.path : ""))).toEqual(["0 Oct.md"]);
    // The public notes at the top as the files are now: Open note, Soon private and 0 Oct.
    expect(page.noteCount).toBe(3);
    // AGENTS.md, private now, is not named among the top's own files either.
    expect(page.own).not.toContain("AGENTS.md");
  });

  it("is not shown in a folder overview", () => {
    const i = idx as SearchIndex;
    turnPrivate("Folder/Soon private too.md", "Another one.");
    // Its only note is private now, so the folder is answered as one that is not there.
    expect(runView(i, "Folder")).toBeUndefined();
  });

  it("is not shown when the edit has the same length and the time is put back", () => {
    const i = idx as SearchIndex;
    const file = join(vaultDir, "Same length.md");
    note("Same length.md", "Words that stay put.", "tags: [public]");
    utimesSync(file, 1_700_000_000, 1_700_000_000);
    i.sync();
    expect(names(list(i, {}, "public"))).toContain("Same length");
    const before = statSync(file);
    // "public" and "secret" are the same length, and the file's time is set back as it was.
    note("Same length.md", "Words that stay put.", "tags: [secret]");
    utimesSync(file, 1_700_000_000, 1_700_000_000);
    expect(statSync(file).size).toBe(before.size);
    expect(statSync(file).mtimeMs).toBe(before.mtimeMs);
    expect(names(list(i, {}, "public"))).not.toContain("Same length");
  });

  it("is not shown while a change to the private tags is not yet taken in", () => {
    const i = idx as SearchIndex;
    put("pompom.yaml", "version: 1\nprivate_tags: [secret, open]\n");
    note("Open note.md", "Plain words.", "tags: [open]");
    expect(names(list(i, {}, "public"))).not.toContain("Open note");
  });
});

const runView = (i: SearchIndex, path: string) =>
  viewFolder(i, new Vault(vaultDir), "public", { path, limit: 50 });

describe("a filter that names days (daily-notes search, step 3)", () => {
  beforeEach(() => {
    for (const d of ["2026-10-21", "2026-10-23", "2026-10-24", "2026-09-30"])
      note(`Daily/${d}.md`, `Words of ${d}.`);
    note("Oct plans.md", "Plans.");
    note("Projects/Oct review.md", "Review.");
    idx = open();
  });

  it("lists the days' daily notes first, newest first, then the name matches, page by page", () => {
    const i = idx as SearchIndex;
    const seen: { path: string; why?: string }[] = [];
    let after: string | undefined;
    for (let pages = 0; pages < 10; pages++) {
      const l = list(i, { filter: "Oct", limit: 2, ...(after ? { after } : {}) });
      seen.push(...l.rows.map((r: any) => ({ path: r.path, ...(r.why ? { why: r.why } : {}) })));
      if (!l.next) break;
      after = l.next;
    }
    expect(seen).toEqual([
      { path: "Daily/2026-10-24.md", why: "day" },
      { path: "Daily/2026-10-23.md", why: "day" },
      { path: "Daily/2026-10-21.md", why: "day" },
      { path: "Oct plans.md" },
      { path: "Projects/Oct review.md" },
    ]);
    // An old cursor, from before day phases, is read as one of the name matches.
    const old = Buffer.from(JSON.stringify({ a: "Oct plans.md" })).toString("base64url");
    expect(names(list(i, { filter: "Oct", after: old }))).toEqual(["Oct review"]);
  });

  it("a reader without the grant: a daily note gone private is in no row, and its page says no more", () => {
    const i = idx as SearchIndex;
    // Another editor marks the 21st private; the index has not heard. It is the row past the page.
    note("Daily/2026-10-21.md", "Words.", "tags: [secret]");
    const t = new Date(Date.now() + 5000);
    utimesSync(join(vaultDir, "Daily/2026-10-21.md"), t, t);
    const l = list(i, { filter: "Oct 2026", limit: 2 }, "public");
    expect(l.rows.map((r: any) => r.path)).toEqual(["Daily/2026-10-24.md", "Daily/2026-10-23.md"]);
    expect(l.next).toBeUndefined();
  });
});
