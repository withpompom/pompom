// The trash keeps its promise (docs/trash-plan.md, step 1): emptied after 30 days of only what
// history holds byte for byte, several notes trashed as one grouped deletion (version 3), a marker
// naming the deletion on Pompom's trash commits, a single note's pin recorded, older manifests read
// as before, and `trash list` for the terminal without the Private grant.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  dueDeletions,
  forgetEntryOps,
  purgeDeletionOps,
  readDeletion,
  trashOps,
} from "../files/trash.ts";
import { VaultHistory } from "../history/history.ts";
import { Scope } from "../privacy/scope.ts";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import { VaultWriter } from "../write/writer.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

let dir: string;
let vault: string;
let cache: string;
const NOW = Date.UTC(2026, 10, 1, 9, 0);
const DAY = 24 * 60 * 60 * 1000;

const put = (path: string, text: string | Buffer) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const read = (path: string) => readFileSync(join(vault, path), "utf8");
const has = (path: string) => existsSync(join(vault, path));
const git = (...args: string[]) =>
  spawnSync("git", args, { cwd: vault, encoding: "utf8" }).stdout.trim();

type Row = {
  id: string;
  path: string;
  private: boolean;
  folder: boolean;
  picked: boolean;
  files: number;
  notes: number;
  leaves: number;
  kept: number;
};

const command = (name: string) => {
  const c = COMMANDS.find((x) => x.name === name);
  if (!c) throw new Error(`no command ${name}`);
  return c;
};

/** Run a command as the CLI does without a server: a fresh context, then history checkpointed. */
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

const list = async (now = NOW) => (await run("trash list", {}, now)).deletions as Row[];

/** The commit marked as removing this deletion's files, if any. */
const marked = (id: string) =>
  git("log", "main", "--format=%H", "--fixed-strings", `--grep=Pompom-Trash: ${id}`);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-trash-"));
  vault = join(dir, "vault");
  cache = join(dir, "cache");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
  await run("history checkpoint", {}); // history starts with the vault as it is
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the trash's commit", { timeout: 30000 }, () => {
  it("removes the note's last version, with what was typed just before the bin", async () => {
    put("Gripper.md", "# Gripper\n\nFirst draft.\n");
    await run("history checkpoint", {});
    // As the server runs: the editor's save is in its editing session, not yet a checkpoint.
    const writer = new VaultWriter(new Vault(vault), cache, { now: () => NOW });
    const history = new VaultHistory(vault, cache, writer.records, { now: () => NOW });
    try {
      expect((await history.open()).state).toBe("ready");
      await history.catchUp();
      const typed = "# Gripper\n\nFirst draft, and the words typed a moment ago.\n";
      writer.write({
        path: "Gripper.md",
        content: typed,
        expected: sha256(Buffer.from("# Gripper\n\nFirst draft.\n")),
        author: "you",
        reason: "Edited",
      });
      const ctx = new Context({ vault, cacheDir: cache, writer, history, now: NOW });
      const t = await command("note trash").run(ctx, { note: "Gripper" });
      await history.flushChanges();
      ctx.close();
      const commit = marked(t.id as string);
      expect(commit).toMatch(/^[0-9a-f]{40}$/);
      // The commit removed the note, and what it removed is exactly what went to the trash.
      expect(git("show", `${commit}^:Gripper.md`)).toBe(typed.trimEnd());
      expect(read(`.trash/${t.id}/files/Gripper.md`)).toBe(typed);
      expect(git("ls-tree", "--name-only", commit, "--", "Gripper.md")).toBe("");
    } finally {
      writer.close();
    }
  });

  it("names the deletion on a private note's commit, and nothing private", async () => {
    put("Private/Diary.md", "Dear diary, the clinic called.\n");
    await run("history checkpoint", {});
    const t = await run("note trash", { note: "Private/Diary" });
    const commit = marked(t.id as string);
    expect(git("log", "-1", "--format=%s", commit)).toBe("A private note changed");
    expect(git("log", "-1", "--format=%B", commit)).toBe(
      `A private note changed\n\nPompom-Trash: ${t.id}`,
    );
  });
});

describe("a private note trashed while the settings cannot be read (Stream D, 13 November 2026)", {
  timeout: 30000,
}, () => {
  it("is recorded as private, failing closed, alone or picked with others", async () => {
    put("Clinic.md", "---\ntags: [health]\n---\nThe clinic called.\n");
    put("Dentist.md", "---\ntags: [health]\n---\nThe dentist called.\n");
    put("Plain.md", "Nothing tagged here.\n");
    await run("history checkpoint", {});
    // A key twice is enough to make pompom.yaml unreadable; its private tags are then unknown.
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\nprivate_tags: [health]\n");
    const t = await run("note trash", { note: "Clinic" });
    expect(t).toMatchObject({ private: true });
    expect(read(`.trash/${t.id}/manifest.yaml`)).toMatch(/^private: true$/m);
    const u = await run("note trash", { note: "Plain" });
    expect(u).toMatchObject({ private: false });
    const v = await run("note trash", { note: "Dentist", also: [] });
    expect(v).toMatchObject({ private: true });
    // Picked together: the tagged one private, the untagged one public, as before the fix.
    put("Clinic 2.md", "---\ntags: [health]\n---\nAgain.\n");
    put("Plain 2.md", "Nothing here either.\n");
    // A file that is not a note stays public outside the Private folder: only notes carry tags.
    put("chart.csv", "a,b\n1,2\n");
    await run("history checkpoint", {});
    const w = await run("note trash", { note: "Clinic 2", also: ["Plain 2"] });
    const manifest = read(`.trash/${w.id}/manifest.yaml`);
    expect(manifest).toMatch(/path: Clinic 2\.md\n\s+hash: [0-9a-f]+\n\s+private: true/);
    expect(manifest).toMatch(/path: Plain 2\.md\n\s+hash: [0-9a-f]+\n\s+private: false/);
    expect(await run("note trash", { note: "chart.csv" })).toMatchObject({ private: false });
  });
});

describe("a note trashed alone is moved only as it was judged (Codex, 13 November 2026)", () => {
  it("expects the judged bytes, so a file changed in between is refused, not trashed", () => {
    put("Synced.md", "Nothing tagged here.\n");
    const writer = new VaultWriter(new Vault(vault), cache, { now: () => NOW });
    try {
      // As if a sync wrote a tagged note after the untagged one was judged public.
      const judged = Buffer.from("Nothing tagged here.\n");
      put("Synced.md", "---\ntags: [health]\n---\nThe clinic called.\n");
      const { ops } = trashOps(writer, "Synced.md", {
        author: "you",
        now: NOW,
        private: false,
        judged,
      });
      expect(ops[0]).toMatchObject({ op: "move", expected: sha256(judged) });
      expect(() =>
        writer.change({ kind: "trash", author: "you", reason: "Trashed", ops }),
      ).toThrow();
      expect(read("Synced.md")).toContain("tags: [health]");
    } finally {
      writer.close();
    }
  });
});

describe("emptying after 30 days", { timeout: 30000 }, () => {
  it("empties a deletion of 31 days and not one of 29", async () => {
    put("Old.md", "old\n");
    put("New.md", "new\n");
    await run("history checkpoint", {});
    const old = await run("note trash", { note: "Old" });
    const young = await run("note trash", { note: "New" }, NOW + 2 * DAY);
    const r = await run("trash purge", {}, NOW + 31 * DAY);
    expect(r).toEqual({ removed: 1, kept: [], failed: 0 });
    expect(has(`.trash/${old.id}`)).toBe(false);
    expect(has(`.trash/${young.id}/files/New.md`)).toBe(true);
    expect((await list(NOW + 31 * DAY)).map((d) => d.id)).toEqual([young.id]);
  });

  it("stops when the clock has gone back past the newest deletion", async () => {
    put("Old.md", "old\n");
    put("Later.md", "later\n");
    await run("history checkpoint", {});
    const old = await run("note trash", { note: "Old" });
    await run("note trash", { note: "Later" }, NOW + 36 * DAY);
    // Old is 35 days old by this clock, but the clock is hours behind a deletion it saw made.
    const r = await run("trash purge", {}, NOW + 35.5 * DAY);
    expect(r).toEqual({ removed: 0, kept: [], failed: 0, stopped: "clock" });
    expect(has(`.trash/${old.id}/files/Old.md`)).toBe(true);
  });

  it("takes a deletion dated more than a day ahead for a wrong date: it stops nothing, and says so", async () => {
    put("Old.md", "old\n");
    put("Odd.md", "odd\n");
    await run("history checkpoint", {});
    const old = await run("note trash", { note: "Old" });
    const odd = await run("note trash", { note: "Odd" }, NOW + 40 * DAY);
    const r = await run("trash purge", {}, NOW + 33 * DAY);
    expect(r).toEqual({ removed: 1, kept: [], failed: 0 });
    expect(has(`.trash/${old.id}`)).toBe(false);
    expect((await list(NOW + 33 * DAY)).map((d) => [d.id, d.future])).toEqual([[odd.id, true]]);
    expect(command("trash list").format(await run("trash list", {}, NOW + 33 * DAY))).toMatch(
      /Odd\.md {2}\(dated in the future\)/,
    );
  });

  it("never reads a file too big for history: it is kept without a look", async () => {
    put("Held.md", "held\n");
    put("film.mov", Buffer.alloc(21 * 1024 * 1024, 7));
    await run("history checkpoint", {});
    const held = await run("note trash", { note: "Held" });
    const film = await run("note trash", { note: "film.mov" });
    // A file that cannot even be read: had emptying read it, the deletion would fail.
    chmodSync(join(vault, ".trash", film.id as string, "files", "film.mov"), 0o000);
    try {
      const r = await run("trash purge", {}, NOW + 31 * DAY);
      expect(r).toEqual({
        removed: 1,
        kept: [{ id: film.id, path: "film.mov", why: "not in history" }],
        failed: 0,
      });
      expect(has(`.trash/${held.id}`)).toBe(false);
    } finally {
      chmodSync(join(vault, ".trash", film.id as string, "files", "film.mov"), 0o644);
    }
  });

  it("does not count a file as held when history names its blob but cannot give its bytes back", async () => {
    put("Held.md", "held, until history lost its copy\n");
    await run("history checkpoint", {});
    const t = await run("note trash", { note: "Held" });
    const blob = git("hash-object", `.trash/${t.id}/files/Held.md`);
    const loose = join(vault, ".git", "objects", blob.slice(0, 2), blob.slice(2));
    expect(existsSync(loose)).toBe(true);
    rmSync(loose);
    const r = await run("trash purge", {}, NOW + 31 * DAY);
    expect(r).toEqual({
      removed: 0,
      kept: [{ id: t.id, path: "Held.md", why: "not in history" }],
      failed: 0,
    });
    expect(has(`.trash/${t.id}/files/Held.md`)).toBe(true);
  });

  it("with the clock a year ahead, empties only what history holds; the rest is kept and marked", async () => {
    put("Held.md", "held\n");
    put("Unmarked.md", "removed by a commit without the marker\n");
    await run("history checkpoint", {});
    const held = await run("note trash", { note: "Held" });
    // Moved into the trash by hand: the next checkpoint removes it with no Pompom-Trash line.
    const unmarked = "20261101-090000-kkkk";
    mkdirSync(join(vault, ".trash", unmarked, "files"), { recursive: true });
    renameSync(join(vault, "Unmarked.md"), join(vault, ".trash", unmarked, "files", "Unmarked.md"));
    writeFileSync(
      join(vault, ".trash", unmarked, "manifest.yaml"),
      `path: Unmarked.md\nhash: ${sha256(Buffer.from("removed by a commit without the marker\n"))}\ndeletedAt: ${NOW}\nprivate: false\nauthor: you\n`,
    );
    await run("history checkpoint", {});
    // Arrived by sync: its file was never in this vault's history.
    const synced = "20261101-090000-llll";
    mkdirSync(join(vault, ".trash", synced, "files"), { recursive: true });
    writeFileSync(join(vault, ".trash", synced, "files", "Synced.md"), "from another Mac\n");
    writeFileSync(
      join(vault, ".trash", synced, "manifest.yaml"),
      `path: Synced.md\nhash: ${sha256(Buffer.from("from another Mac\n"))}\ndeletedAt: ${NOW}\nprivate: false\nauthor: you\n`,
    );
    const later = NOW + 365 * DAY;
    const r = (await run("trash purge", {}, later)) as {
      removed: number;
      kept: Array<{ id: string; path: string; why: string }>;
      failed: number;
    };
    expect(r.removed).toBe(1);
    expect(r.failed).toBe(0);
    expect([...r.kept].sort((a, b) => (a.id < b.id ? -1 : 1))).toEqual([
      { id: unmarked, path: "Unmarked.md", why: "not in history" },
      { id: synced, path: "Synced.md", why: "not in history" },
    ]);
    expect(has(`.trash/${held.id}`)).toBe(false);
    expect(read(`.trash/${unmarked}/files/Unmarked.md`)).toBe(
      "removed by a commit without the marker\n",
    );
    expect(read(`.trash/${synced}/files/Synced.md`)).toBe("from another Mac\n");
    expect((await list(later)).map((d) => [d.id, d.kept]).sort()).toEqual(
      [
        [unmarked, 1],
        [synced, 1],
      ].sort(),
    );
  });

  it("refuses to empty a deletion whose record changed after it was read", async () => {
    put("A.md", "a\n");
    put("B.md", "b\n");
    await run("history checkpoint", {});
    const t = await run("note trash", { note: "A", also: ["B"] });
    const w = new VaultWriter(new Vault(vault), cache, { now: () => NOW + 31 * DAY });
    try {
      const found = dueDeletions(w, NOW + 31 * DAY);
      if (found === "clock") throw new Error("clock");
      const due = found.due[0];
      if (!due) throw new Error("nothing due");
      const held = new Set([`${t.id}\0A.md`, `${t.id}\0B.md`]);
      // A sync replaces the record meanwhile with a longer list, naming a file this run never saw.
      const at = join(vault, ".trash", t.id as string);
      writeFileSync(join(at, "files", "C.md"), "c\n");
      const text = readFileSync(join(at, "manifest.yaml"), "utf8").replace(
        "pins: []",
        `  - path: C.md\n    hash: ${sha256(Buffer.from("c\n"))}\n    private: false\npins: []`,
      );
      expect(text).toMatch(/- path: C\.md/);
      writeFileSync(join(at, "manifest.yaml"), text);
      expect(() => purgeDeletionOps(w, due, held)).toThrow(/changed while it was emptied/);
      expect(readFileSync(join(at, "manifest.yaml"), "utf8")).toBe(text);
    } finally {
      w.close();
    }
  });

  it("one deletion that cannot be read or emptied leaves the rest to go", async () => {
    put("Good.md", "good\n");
    await run("history checkpoint", {});
    const good = await run("note trash", { note: "Good" });
    // A manifest whose path leaves its deletion, one naming a file twice in two spellings: each is a
    // damaged record, not listed and never emptied.
    for (const [id, entries] of [
      ["20261020-090000-eeee", "  - path: ../outside.md\n    hash: abc\n    private: false\n"],
      [
        "20261020-090000-ffff",
        "  - path: Twice.md\n    hash: abc\n    private: false\n  - path: twice.md\n    hash: abc\n    private: false\n",
      ],
    ]) {
      mkdirSync(join(vault, ".trash", id, "files"), { recursive: true });
      writeFileSync(
        join(vault, ".trash", id, "manifest.yaml"),
        `version: 3\npicked: true\npath: ""\ndeletedAt: ${NOW - DAY}\nprivate: false\nauthor: you\nentries:\n${entries}pins: []\n`,
      );
    }
    // And one whose saved files cannot be reached safely: its files folder is a link elsewhere.
    const linked = "20261020-090000-gggg";
    mkdirSync(join(vault, ".trash", linked), { recursive: true });
    mkdirSync(join(dir, "elsewhere"));
    writeFileSync(join(dir, "elsewhere", "Linked.md"), "linked\n");
    symlinkSync(join(dir, "elsewhere"), join(vault, ".trash", linked, "files"));
    writeFileSync(
      join(vault, ".trash", linked, "manifest.yaml"),
      `path: Linked.md\nhash: ${sha256(Buffer.from("linked\n"))}\ndeletedAt: ${NOW - DAY}\nprivate: false\nauthor: you\n`,
    );
    expect((await list()).map((d) => d.id).sort()).toEqual([good.id, linked].sort());
    const r = await run("trash purge", {}, NOW + 31 * DAY);
    expect(r).toMatchObject({ removed: 1, failed: 1 });
    expect(has(`.trash/${good.id}`)).toBe(false);
    expect(readFileSync(join(dir, "elsewhere", "Linked.md"), "utf8")).toBe("linked\n");
  });

  it("keeps a file missing from the trash for now listed, and never deletes its manifest", async () => {
    put("Here.md", "here\n");
    put("Away.md", "away\n");
    await run("history checkpoint", {});
    const t = await run("note trash", { note: "Here", also: ["Away"] });
    // A sync part way: one saved file not there yet.
    rmSync(join(vault, ".trash", t.id as string, "files", "Away.md"));
    const r = await run("trash purge", {}, NOW + 31 * DAY);
    expect(r).toEqual({
      removed: 0,
      kept: [{ id: t.id, path: "Away.md", why: "missing" }],
      failed: 0,
    });
    expect(has(`.trash/${t.id}/files/Here.md`)).toBe(false);
    const manifest = read(`.trash/${t.id}/manifest.yaml`);
    expect(manifest).toMatch(/path: Away\.md/);
    expect(manifest).not.toMatch(/path: Here\.md/);
    expect(await list(NOW + 31 * DAY)).toMatchObject([{ id: t.id, files: 1, missing: 1 }]);
  });

  it("leaves everything, and what it noted as kept, when history cannot be read", async () => {
    put("Old.md", "old\n");
    put("Later.md", "later\n");
    put("big.bin", Buffer.alloc(21 * 1024 * 1024, 7));
    await run("history checkpoint", {});
    const big = await run("note trash", { note: "big.bin" });
    const later = await run("note trash", { note: "Later" }, NOW + 5 * DAY);
    expect(await run("trash purge", {}, NOW + 31 * DAY)).toMatchObject({
      kept: [{ id: big.id, path: "big.bin" }],
    });
    // Then history goes away before Later's day comes.
    rmSync(join(vault, ".git"), { recursive: true, force: true });
    const r = await run("trash purge", {}, NOW + 40 * DAY);
    expect(r).toEqual({ removed: 0, kept: [], failed: 0, stopped: "history" });
    expect(has(`.trash/${later.id}/files/Later.md`)).toBe(true);
    // What the last run noted stands: big.bin kept, Later not marked as not in history.
    expect((await list(NOW + 40 * DAY)).map((d) => [d.id, d.kept]).sort()).toEqual(
      [
        [big.id, 1],
        [later.id, 0],
      ].sort(),
    );
  });
});

describe("older manifests", { timeout: 30000 }, () => {
  it("still list and restore: a single note without a version, and a folder of version 2", async () => {
    const one = "20261015-090000-cccc";
    mkdirSync(join(vault, ".trash", one, "files"), { recursive: true });
    writeFileSync(join(vault, ".trash", one, "files", "Lone.md"), "lone\n");
    writeFileSync(
      join(vault, ".trash", one, "manifest.yaml"),
      `# A file moved to Pompom's trash. pompom trash restore ${one} puts it back.\npath: Lone.md\nhash: ${sha256(Buffer.from("lone\n"))}\ndeletedAt: ${NOW}\nprivate: false\nauthor: you\n`,
    );
    const folder = "20261015-090001-dddd";
    mkdirSync(join(vault, ".trash", folder, "files", "Projects"), { recursive: true });
    writeFileSync(join(vault, ".trash", folder, "files", "Projects", "A.md"), "a\n");
    writeFileSync(join(vault, ".trash", folder, "files", "Projects", "b.png"), "png");
    writeFileSync(
      join(vault, ".trash", folder, "manifest.yaml"),
      [
        "version: 2",
        "path: Projects",
        `deletedAt: ${NOW + 1000}`,
        "private: false",
        "author: you",
        "entries:",
        "  - path: Projects/A.md",
        `    hash: ${sha256(Buffer.from("a\n"))}`,
        "    private: false",
        "  - path: Projects/b.png",
        `    hash: ${sha256(Buffer.from("png"))}`,
        "    private: false",
        "",
      ].join("\n"),
    );
    const rows = await list();
    expect(rows.map((d) => [d.id, d.path, d.folder, d.picked, d.files, d.notes])).toEqual([
      [folder, "Projects", true, false, 2, 1],
      [one, "Lone.md", false, false, 1, 1],
    ]);
    await run("trash restore", { id: one });
    await run("trash restore", { id: folder });
    expect(read("Lone.md")).toBe("lone\n");
    expect(read("Projects/A.md")).toBe("a\n");
    expect(await list()).toEqual([]);
  });
});

describe("several notes trashed together", { timeout: 30000 }, () => {
  beforeEach(async () => {
    put("A.md", "a\n");
    put("Work/B.md", "b\n");
    put("Work/C.md", "---\ntags: [health]\n---\nc\n");
    await run("history checkpoint", {});
  });

  it("are one deletion (version 3), listed as one, each put back alone", async () => {
    const t = await run("note trash", { note: "Work/B", also: ["Work/C", "A"] });
    expect(t).toMatchObject({ picked: true, folder: false, path: "", files: 3, notes: 3 });
    expect(has("A.md") || has("Work/B.md") || has("Work/C.md")).toBe(false);
    const manifest = read(`.trash/${t.id}/manifest.yaml`);
    expect(manifest).toMatch(/^version: 3$/m);
    expect(manifest).toMatch(/^picked: true$/m);
    expect(manifest).toMatch(/^path: ""$/m);
    expect(manifest).toMatch(/path: Work\/C\.md\n\s+hash: [0-9a-f]+\n\s+private: true/);
    // One change, one commit, naming the deletion.
    expect(marked(t.id as string).split("\n")).toHaveLength(1);
    const rows = await list();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: t.id, picked: true, files: 3, private: true });

    await run("trash restore", { id: t.id, path: "Work/B.md" });
    expect(read("Work/B.md")).toBe("b\n");
    expect(await list()).toMatchObject([{ id: t.id, picked: true, files: 2 }]);
    expect(read(`.trash/${t.id}/manifest.yaml`)).toMatch(/^version: 3$/m);
    await run("trash restore", { id: t.id });
    expect(read("A.md")).toBe("a\n");
    expect(read("Work/C.md")).toMatch(/c\n$/);
    expect(await list()).toEqual([]);
  });

  it("are left alone by a build that does not know their version", async () => {
    const t = await run("note trash", { note: "A", also: ["Work/B"] });
    const at = `.trash/${t.id}/manifest.yaml`;
    // A version-2 build refuses any version but 2, as this build refuses one it does not know.
    expect(read(at)).not.toMatch(/^version: 2$/m);
    writeFileSync(join(vault, at), read(at).replace(/^version: 3$/m, "version: 4"));
    expect(await list()).toEqual([]);
    expect(has(`.trash/${t.id}/files/A.md`)).toBe(true);
  });

  it("keep their version and flag when one file is forgotten", async () => {
    const t = await run("note trash", { note: "A", also: ["Work/B", "Work/C"] });
    const w = new VaultWriter(new Vault(vault), cache, { now: () => NOW });
    try {
      const d = readDeletion(w, t.id as string);
      if (!d) throw new Error("no deletion");
      w.change({
        kind: "forget",
        author: "you",
        reason: "Forgot",
        ops: forgetEntryOps(w, d, "A.md"),
      });
      const after = readDeletion(w, t.id as string);
      expect(after).toMatchObject({ picked: true, path: "" });
      expect(after?.entries?.map((e) => e.path)).toEqual(["Work/B.md", "Work/C.md"]);
      expect(read(`.trash/${t.id}/manifest.yaml`)).toMatch(/^version: 3$/m);
    } finally {
      w.close();
    }
  });
});

describe("a single note's pin", { timeout: 30000 }, () => {
  it("is recorded when it goes, and comes back with it", async () => {
    put("Pinned.md", "pinned\n");
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\npins:\n  - Pinned.md\n");
    await run("history checkpoint", {});
    const t = await run("note trash", { note: "Pinned" });
    expect(read("pompom.yaml")).not.toMatch(/Pinned\.md/);
    expect(read(`.trash/${t.id}/manifest.yaml`)).toMatch(
      /pins:\n\s+- path: Pinned\.md\n\s+private: false/,
    );
    await run("trash restore", { id: t.id });
    expect(read("pompom.yaml")).toMatch(/pins:\n\s+- Pinned\.md/);
  });
});

describe("pins and spellings", { timeout: 30000 }, () => {
  it("a pin goes from the record with the file it belonged to, when that file is forgotten", async () => {
    put("A.md", "a\n");
    put("B.md", "b\n");
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\npins:\n  - A.md\n  - B.md\n");
    await run("history checkpoint", {});
    const t = await run("note trash", { note: "A", also: ["B"] });
    const w = new VaultWriter(new Vault(vault), cache, { now: () => NOW });
    try {
      const d = readDeletion(w, t.id as string);
      if (!d) throw new Error("no deletion");
      w.change({
        kind: "forget",
        author: "you",
        reason: "Forgot",
        ops: forgetEntryOps(w, d, "A.md"),
      });
      expect(readDeletion(w, t.id as string)?.pins).toEqual([{ path: "B.md", private: false }]);
    } finally {
      w.close();
    }
  });

  it("a pin spelt in another letter case goes and comes back with its note", async () => {
    put("Pinned.md", "pinned\n");
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\npins:\n  - pinned.md\n");
    await run("history checkpoint", {});
    const t = await run("note trash", { note: "Pinned" });
    expect(read("pompom.yaml")).not.toMatch(/pinned\.md/i);
    expect(read(`.trash/${t.id}/manifest.yaml`)).toMatch(/- path: Pinned\.md/);
    await run("trash restore", { id: t.id });
    expect(read("pompom.yaml")).toMatch(/- Pinned\.md/);
  });

  it("one file of a group is named for putting back in any letter case", async () => {
    put("Work/B.md", "b\n");
    put("Work/C.md", "c\n");
    await run("history checkpoint", {});
    const t = await run("note trash", { note: "Work/B", also: ["Work/C"] });
    await run("trash restore", { id: t.id, path: "work/b.md" });
    expect(read("Work/B.md")).toBe("b\n");
    expect(await list()).toMatchObject([{ id: t.id, files: 1 }]);
  });
});

describe("a trashed note drawn as HTML", { timeout: 30000 }, () => {
  it("marks a private note shown in a public one, so a copy carries its link only (rule 8)", async () => {
    put("Private/Health.md", "# Health\n\nThe account number is 4471.\n");
    put("Open.md", "# Open\n\nPublic words.\n");
    put("Host.md", "# Host\n\n![[Private/Health]]\n\n![[Open]]\n");
    put("Private/Diary.md", "# Diary\n\n![[Private/Health]]\n");
    await run("history checkpoint", {});
    const shown = async (note: string) => {
      const { id } = await run("note trash", { note });
      return (await run("trash show", { id, html: true })).html as string;
    };
    const host = await shown("Host");
    expect(host).toContain("4471");
    expect(host.match(/data-private/g)).toHaveLength(1);
    // A private note was chosen: its own page marks nothing either.
    expect(await shown("Private/Diary")).not.toContain("data-private");
  });
});

describe("the terminal without the Private grant", { timeout: 30000 }, () => {
  /** `trash list` as a reader without the grant gets it: the scoped command only. */
  async function scoped(): Promise<Row[]> {
    const ctx = new Context({ vault, cacheDir: cache, now: NOW });
    try {
      const c = command("trash list");
      if (!c.scoped) throw new Error("trash list has no scoped form");
      const scope = new Scope(ctx.index(), new Vault(vault));
      return ((await c.scoped({ scope, now: NOW }, {})) as { deletions: Row[] }).deletions;
    } finally {
      ctx.close();
    }
  }

  it("sees only entries public when deleted and public now, counts too", async () => {
    put("Open.md", "open, tagged #later\n");
    put("Work/Shown.md", "shown\n");
    // In another folder, so the group's folder for the user is the top, for the terminal Work alone.
    put("Clinic/Health.md", "---\ntags: [health]\n---\nthe clinic\n");
    put("Private/Diary.md", "dear diary\n");
    put("Private/Folder/One.md", "one\n");
    await run("history checkpoint", {});
    const group = await run("note trash", { note: "Work/Shown", also: ["Clinic/Health"] });
    const diary = await run("note trash", { note: "Private/Diary" });
    const open = await run("note trash", { note: "Open" });
    const folder = await run("folder trash", { folder: "Private/Folder" });

    // The user sees everything.
    expect((await list()).map((d) => d.id).sort()).toEqual(
      [group.id, diary.id, open.id, folder.id].sort(),
    );
    expect((await list()).find((d) => d.id === group.id)?.path).toBe("");
    const rows = await scoped();
    expect(rows.map((d) => d.id).sort()).toEqual([group.id, open.id].sort());
    // The group shows its public note only, its count and its folder from that note alone.
    expect(rows.find((d) => d.id === group.id)).toMatchObject({
      picked: true,
      path: "Work",
      files: 1,
      notes: 1,
      private: false,
    });
    expect(JSON.stringify(rows)).not.toMatch(/Health|Clinic|Diary|Folder/);

    // A tag made private while the server runs hides the row at once, with no index brought up to
    // date: judged under the policy of this moment, not the flag the manifest saved.
    put("pompom.yaml", "version: 1\nprivate_tags: [health, later]\n");
    expect((await scoped()).map((d) => d.id)).toEqual([group.id]);
  });

  it("never shows a saved answer: no index vouches for its sources in the trash (docs/answer-privacy-plan.md)", async () => {
    put("Source.md", "source words\n");
    put(
      "Answers/A.md",
      '---\nkind: answer\ncites_version: 2\ncites:\n  - "[[Source]]"\n---\nanswer words\n',
    );
    put("Plain.md", "plain words\n");
    await run("history checkpoint", {});
    const answer = await run("note trash", { note: "Answers/A" });
    const plain = await run("note trash", { note: "Plain" });
    expect((await list()).map((d) => d.id).sort()).toEqual([answer.id, plain.id].sort());
    expect((await scoped()).map((d) => d.id)).toEqual([plain.id]);
  });

  it("counts a record that does not say public as private: an old file's name stays out", async () => {
    const id = "20261015-090000-hhhh";
    mkdirSync(join(vault, ".trash", id, "files"), { recursive: true });
    writeFileSync(join(vault, ".trash", id, "files", "scan.pdf"), "pdf");
    writeFileSync(
      join(vault, ".trash", id, "manifest.yaml"),
      `path: scan.pdf\nhash: ${sha256(Buffer.from("pdf"))}\ndeletedAt: ${NOW}\nauthor: you\n`,
    );
    expect((await list()).map((d) => [d.id, d.private])).toEqual([[id, true]]);
    expect(await scoped()).toEqual([]);
  });

  it("keeps a file only private notes embed out, when trashed and when an old record says public", async () => {
    put("Private/Diary.md", "The results came back. ![[Clinic-results.txt]]\n");
    put("Attachments/Clinic-results.txt", "cholesterol 6.1\n");
    put("Attachments/Old-scan.txt", "an old scan\n");
    put("Private/Older.md", "See ![[Old-scan.txt]]\n");
    await run("history checkpoint", {});
    const t = await run("note trash", { note: "Attachments/Clinic-results.txt" });
    expect(read(`.trash/${t.id}/manifest.yaml`)).toMatch(/^private: true$/m);
    // A record written before the attachment rules were applied, calling such a file public.
    const old = "20261015-090000-jjjj";
    mkdirSync(join(vault, ".trash", old, "files", "Attachments"), { recursive: true });
    renameSync(
      join(vault, "Attachments/Old-scan.txt"),
      join(vault, ".trash", old, "files", "Attachments/Old-scan.txt"),
    );
    writeFileSync(
      join(vault, ".trash", old, "manifest.yaml"),
      `path: Attachments/Old-scan.txt\nhash: ${sha256(Buffer.from("an old scan\n"))}\ndeletedAt: ${NOW}\nprivate: false\nauthor: you\n`,
    );
    expect((await list()).map((d) => d.id).sort()).toEqual([t.id, old].sort());
    expect(await scoped()).toEqual([]);
  });

  it("a group written before attachments were judged never claims they were, when rewritten", async () => {
    // Codex recheck 6: putting one note back rewrites the record; the attachment it holds, whose
    // private note is in the trash too, must stay out of the scoped list.
    put("Shown.md", "shown\n");
    await run("history checkpoint", {});
    const id = "20261015-090000-mmmm";
    const files = {
      "Shown.md": "shown\n",
      "Private/Diary.md": "![[Clinic.txt]]\n",
      "Attachments/Clinic.txt": "results\n",
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(vault, ".trash", id, "files", path)), { recursive: true });
      writeFileSync(join(vault, ".trash", id, "files", path), text);
    }
    rmSync(join(vault, "Shown.md"));
    const entries = Object.entries(files)
      .map(
        ([path, text]) =>
          `  - path: ${path}\n    hash: ${sha256(Buffer.from(text))}\n    private: ${path.startsWith("Private/")}\n`,
      )
      .join("");
    writeFileSync(
      join(vault, ".trash", id, "manifest.yaml"),
      `version: 3\npicked: true\npath: ""\ndeletedAt: ${NOW}\nprivate: true\nauthor: you\nentries:\n${entries}pins: []\n`,
    );
    await run("trash restore", { id, path: "Shown.md" });
    expect(read(`.trash/${id}/manifest.yaml`)).not.toMatch(/^attachments:/m);
    expect(JSON.stringify(await scoped())).not.toMatch(/Clinic/);
  });
});
