import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { takeLock } from "../related/lock.ts";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import { SERVER_PURPOSE, VaultWriter } from "../write/writer.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import { changeBetween, forget, replaceLines } from "./history-commands.ts";

let dir: string;
let vault: string;
const NOW = Date.UTC(2026, 9, 6, 9, 0);

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const read = (path: string) => readFileSync(join(vault, path), "utf8");
const h = (s: string) => sha256(Buffer.from(s));
const subjects = () =>
  spawnSync("git", ["log", "--format=%an|%s", "main"], { cwd: vault, encoding: "utf8" })
    .stdout.trim()
    .split("\n");

/** Run a command as the CLI does without a server: then checkpoint what it wrote. */
async function run(name: string, input: Record<string, unknown>) {
  const ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
  try {
    const command = COMMANDS.find((c) => c.name === name);
    if (!command) throw new Error(`no command ${name}`);
    const out = (await command.run(ctx, command.input.parse(input))) as Record<string, unknown>;
    await ctx.finish();
    return out;
  } finally {
    ctx.close();
  }
}

/** A restore as the terminal makes it: once to see the base, nothing written, then with it. */
async function approve(name: string, input: Record<string, unknown>) {
  const seen = (await run(name, input)) as { written: boolean; base: string };
  expect(seen.written).toBe(false);
  return run(name, { ...input, base: seen.base });
}

/** Write a note through Pompom, as the browser would. */
async function write(path: string, from: string, to: string) {
  await run("note write", { note: path, text: to, expected: h(from) });
}

type Listed = {
  versions: { id: number }[];
  checkpoints: { commit: string; author: string; message: string }[];
};

const V1 = "# Gripper\n\nFirst, the price.\n\nSecond, the supplier.\n\nThird, the weight.\n";

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-history-commands-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\n");
  put("Gripper.md", V1);
  await run("history checkpoint", {}); // starts history with the vault as it is
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("history commands", { timeout: 30000 }, () => {
  it("lists checkpoints with recent saves, and shows a note at a checkpoint", async () => {
    await write("Gripper.md", V1, V1.replace("the price", "the price: 40 pounds"));
    const list = (await run("history list", { note: "Gripper" })) as Listed;
    expect(list.checkpoints.map((c) => c.message)).toEqual(["Edited Gripper", "Started history"]);
    expect(list.versions).toHaveLength(1);
    const first = list.checkpoints[1]?.commit as string;
    const shown = await run("history show", { commit: first.slice(0, 8), note: "Gripper" });
    expect(shown.text).toBe(V1);
  });

  it("compares the newest checkpoint with now, by words and by moved blocks", async () => {
    await write(
      "Gripper.md",
      V1,
      "# Gripper\n\nThird, the weight.\n\nFirst, the price.\n\nSecond, the supplier, in Leeds.\n",
    );
    const list = (await run("history list", { note: "Gripper" })) as Listed;
    const first = list.checkpoints[1]?.commit as string;
    const d = (await run("history diff", { note: "Gripper", from: first })) as {
      diff: { blocks: Array<{ type: string; parts?: Array<{ op: string; text: string }> }> };
    };
    expect(d.diff.blocks.some((b) => b.type === "moved")).toBe(true);
    // The supplier's paragraph was edited as well as moved: the new words show.
    const added = d.diff.blocks.flatMap((b) => b.parts ?? []).filter((p) => p.op === "added");
    expect(added.map((p) => p.text).join("")).toContain("Leeds");
  });

  it("puts back one changed paragraph, and that is a checkpoint of its own", async () => {
    const V2 = V1.replace("Second, the supplier.", "Second, someone else.");
    await write("Gripper.md", V1, V2);
    const first = ((await run("history list", { note: "Gripper" })) as Listed).checkpoints[1]
      ?.commit as string;
    await approve("history restore", { note: "Gripper", from: first, part: 1 });
    expect(read("Gripper.md")).toBe(V1);
    expect(subjects()[0]).toMatch(/^You\|Put back part of Gripper from the checkpoint of /);
  });

  it("puts a removed paragraph back where it was, and takes an added one out", async () => {
    const V2 = V1.replace("\nSecond, the supplier.\n", "").concat("\nFourth, colour.\n");
    await write("Gripper.md", V1, V2);
    const first = ((await run("history list", { note: "Gripper" })) as Listed).checkpoints[1]
      ?.commit as string;
    const d = (await run("history diff", { note: "Gripper", from: first })) as {
      diff: { blocks: Array<{ type: string }> };
    };
    const removed = d.diff.blocks.findIndex((b) => b.type === "removed") + 1;
    await approve("history restore", { note: "Gripper", from: first, part: removed });
    expect(read("Gripper.md")).toBe(`${V1}\nFourth, colour.\n`);
    const again = (await run("history diff", { note: "Gripper", from: first })) as {
      diff: { blocks: Array<{ type: string }> };
    };
    const added = again.diff.blocks.findIndex((b) => b.type === "added") + 1;
    await approve("history restore", { note: "Gripper", from: first, part: added });
    expect(read("Gripper.md")).toBe(V1);
  });

  it("refuses to put back a part written under a private tag since retired (audit, Codex)", async () => {
    const H1 = "# Health\n\n#health\n\nThe test result came back high.\n";
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    put("Health.md", H1);
    await run("history checkpoint", {});
    const then = ((await run("history list", { note: "Health" })) as Listed).checkpoints[0]
      ?.commit as string;
    // The tag stops being private, and the paragraph goes.
    put("pompom.yaml", "version: 1\n");
    await write("Health.md", H1, "# Health\n\n#health\n");
    const d = (await run("history diff", { note: "Health", from: then })) as {
      diff: { blocks: Array<{ type: string }> };
      base: string;
    };
    const removed = d.diff.blocks.findIndex((b) => b.type === "removed") + 1;
    await expect(
      run("history restore", { note: "Health", from: then, part: removed, base: d.base }),
    ).rejects.toThrow(/written while the note was private/);
  });

  it("puts a whole note back from a checkpoint", async () => {
    await write("Gripper.md", V1, "Rewritten.\n");
    const first = ((await run("history list", { note: "Gripper" })) as Listed).checkpoints[1]
      ?.commit as string;
    await approve("history revert", { note: "Gripper", commit: first });
    expect(read("Gripper.md")).toBe(V1);
    expect(subjects()[0]).toMatch(/^You\|Put back Gripper as it was on /);
  });

  it("puts a note back over one another app saved in UTF-16: as bytes, never as an edit the editor could not save", async () => {
    await write("Gripper.md", V1, "Rewritten.\n");
    const first = ((await run("history list", { note: "Gripper" })) as Listed).checkpoints[1]
      ?.commit as string;
    writeFileSync(join(vault, "Gripper.md"), Buffer.from("# Gripper\n", "utf16le"));
    const seen = (await run("history revert", {
      note: "Gripper.md",
      commit: first,
      preview: true,
    })) as { base: string; edits?: unknown };
    expect(seen.edits).toBeUndefined();
    await run("history revert", { note: "Gripper.md", commit: first, base: seen.base });
    expect(read("Gripper.md")).toBe(V1);
  });

  it("keeps a trashed note's checkpoints readable by its old path", async () => {
    await run("note trash", { note: "Gripper" });
    const list = (await run("history list", { note: "Gripper.md" })) as Listed;
    expect(list.checkpoints[0]?.message).toBe("Moved Gripper.md to the trash");
  });

  it("lists what changed across the vault since a time", async () => {
    await write("Gripper.md", V1, "x\n");
    put("Other.md", "made elsewhere\n");
    await run("history checkpoint", {});
    const c = (await run("changes", { since: "today" })) as {
      changes: Array<{ author: string; message: string; files: string[] }>;
    };
    expect(c.changes.map((x) => `${x.author}|${x.message}|${x.files.join(",")}`)).toEqual([
      "Another app|Added Other|Other.md",
      "You|Edited Gripper|Gripper.md",
      "Pompom|Started history|Gripper.md,pompom.yaml",
    ]);
  });
});

describe("findings from review", { timeout: 30000 }, () => {
  const firstCheckpoint = async (note: string) =>
    ((await run("history list", { note })) as Listed).checkpoints.at(-1)?.commit as string;

  it("refuses a restore from a comparison the note has moved on from", async () => {
    await write("Gripper.md", V1, V1.replace("the supplier", "someone else"));
    const first = await firstCheckpoint("Gripper");
    const d = (await run("history diff", { note: "Gripper", from: first })) as { base: string };
    const V3 = V1.replace("the supplier", "someone else").replace("the price", "the cost");
    await write("Gripper.md", V1.replace("the supplier", "someone else"), V3);
    await expect(
      run("history restore", { note: "Gripper", from: first, part: 1, base: d.base }),
    ).rejects.toThrow(/changed since that comparison/);
    expect(read("Gripper.md")).toBe(V3);
  });

  it("keeps a restored last paragraph apart from what now follows it", async () => {
    put("End.md", "# A\n\nOld last paragraph.");
    await run("history checkpoint", {});
    await write("End.md", "# A\n\nOld last paragraph.", "# A\n\nNew last paragraph.\n# B\n");
    const first = await firstCheckpoint("End");
    const d = (await run("history diff", { note: "End", from: first })) as {
      diff: { blocks: Array<{ type: string }> };
    };
    const part = d.diff.blocks.findIndex((b) => b.type === "changed") + 1;
    await approve("history restore", { note: "End", from: first, part });
    expect(read("End.md")).toBe("# A\n\nOld last paragraph.\n# B\n");
  });

  it("puts a removed first paragraph after the properties, not before them", async () => {
    put("Props.md", "---\ntitle: New\n---\nOnly paragraph.\n");
    await run("history checkpoint", {});
    await write("Props.md", "---\ntitle: New\n---\nOnly paragraph.\n", "---\ntitle: New\n---\n");
    const first = await firstCheckpoint("Props");
    await approve("history restore", { note: "Props", from: first, part: 1 });
    expect(read("Props.md")).toBe("---\ntitle: New\n---\nOnly paragraph.\n");
  });

  it("reads checkpoints only on the vault's own history, never a branch named like one", async () => {
    const first = await firstCheckpoint("Gripper");
    spawnSync("git", ["branch", "deadbeef"], { cwd: vault });
    await expect(run("history show", { commit: "deadbeef", note: "Gripper" })).rejects.toThrow(
      /No checkpoint/,
    );
    expect((await run("history show", { commit: first.slice(0, 7), note: "Gripper" })).text).toBe(
      V1,
    );
  });

  it("lists changes whatever the names and messages hold", async () => {
    // Windows forbids control characters in filenames; commit fields still exercise delimiters.
    const name = process.platform === "win32" ? "odd name.md" : "odd\x1e name.md";
    put(name, "x\n");
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: "Me\x1fH",
      GIT_AUTHOR_EMAIL: "h@example.invalid",
      GIT_COMMITTER_NAME: "Me",
      GIT_COMMITTER_EMAIL: "h@example.invalid",
    };
    spawnSync("git", ["add", name], { cwd: vault, env });
    spawnSync("git", ["commit", "-q", "-m", "tricky \x1e\x1f subject"], { cwd: vault, env });
    const c = (await run("changes", { since: "today" })) as {
      changes: Array<{ author: string; message: string; files: string[] }>;
    };
    expect(c.changes[0]).toMatchObject({
      author: "Me\x1fH",
      message: "tricky \x1e\x1f subject",
      files: [name],
    });
  });
});

describe("save points", { timeout: 30000 }, () => {
  it("marks the vault, puts it back as one change, and that change can be undone", async () => {
    put("Projects/Plan.md", "the plan\n");
    const sp = (await run("savepoint create", { name: "before reorganising" })) as { id: string };
    // Then the vault changes: edited, added, removed.
    await write("Gripper.md", V1, "rewritten\n");
    put("New.md", "made later\n");
    rmSync(join(vault, "Projects/Plan.md"));
    const preview = (await run("savepoint restore", {
      savepoint: "before reorganising",
      preview: true,
    })) as { changed: string[]; added: string[]; removed: string[]; change?: number };
    expect(preview).toMatchObject({
      changed: ["Gripper.md"],
      added: ["Projects/Plan.md"],
      removed: ["New.md"],
    });
    expect(preview.change).toBeUndefined();
    expect(read("Gripper.md")).toBe("rewritten\n"); // a preview changes nothing

    const done = (await run("savepoint restore", { savepoint: sp.id })) as { change: number };
    expect(read("Gripper.md")).toBe(V1);
    expect(read("Projects/Plan.md")).toBe("the plan\n");
    expect(spawnSync("test", ["-e", join(vault, "New.md")]).status).toBe(1);
    expect(subjects()[0]).toBe('You|Restored the save point "before reorganising"');
    const points = (await run("savepoint list", {})) as { savepoints: Array<{ name: string }> };
    expect(points.savepoints.map((p) => p.name)).toEqual([
      'Before restoring "before reorganising"',
      "before reorganising",
    ]);

    await run("change undo", { id: done.change });
    expect(read("Gripper.md")).toBe("rewritten\n");
    expect(read("New.md")).toBe("made later\n");
  });

  it("refuses a save point that does not exist", async () => {
    await expect(run("savepoint restore", { savepoint: "nothing like it" })).rejects.toThrow(
      /No save point/,
    );
  });
});

describe("save points, findings from review", { timeout: 30000 }, () => {
  it("leaves files history does not keep alone", async () => {
    put("Clip.mov", "small at first\n");
    await run("savepoint create", { name: "with a small clip" });
    put("Clip.mov", "changed, still small\n");
    await run("history checkpoint", {});
    // Then the clip grows past what history keeps.
    writeFileSync(join(vault, "Clip.mov"), Buffer.alloc(21 * 1024 * 1024, 1));
    const r = (await run("savepoint restore", { savepoint: "with a small clip" })) as {
      untouched: string[];
    };
    expect(r.untouched).toContain("Clip.mov");
    expect(readFileSync(join(vault, "Clip.mov")).length).toBe(21 * 1024 * 1024);
  });

  it("renames a file back when only the case of its name changed", async () => {
    await run("savepoint create", { name: "cased" });
    spawnSync("mv", [join(vault, "Gripper.md"), join(vault, "gripper.md")]);
    await run("savepoint restore", { savepoint: "cased" });
    expect(readdirSync(vault)).toContain("Gripper.md");
    expect(readdirSync(vault)).not.toContain("gripper.md");
  });

  it("keeps one form of a name, the one it shows", async () => {
    const made = (await run("savepoint create", { name: "  before\nthe   move  " })) as {
      name: string;
    };
    expect(made.name).toBe("before the move");
    const list = (await run("savepoint list", {})) as { savepoints: Array<{ name: string }> };
    expect(list.savepoints[0]?.name).toBe("before the move");
    await expect(run("savepoint create", { name: " \n " })).rejects.toThrow(/needs a name/);
  });
});

describe("forget", { timeout: 60000 }, () => {
  const git = (args: string[]) =>
    spawnSync("git", args, { cwd: vault, encoding: "utf8" }).stdout.trim();
  /** Every object in the repository, reachable or not, that holds these bytes. */
  const holding = (text: string) => {
    const all = git(["cat-file", "--batch-all-objects", "--batch-check=%(objectname)"]).split("\n");
    return all.filter((id) => {
      const r = spawnSync("git", ["cat-file", "-p", id], { cwd: vault });
      return r.stdout.includes(Buffer.from(text));
    });
  };

  it("removes a trashed note from every checkpoint, save point, recent save and the trash", async () => {
    put("Diary.md", "Secret plans for the surprise party.\n");
    await run("history checkpoint", {});
    await write("Diary.md", "Secret plans for the surprise party.\n", "Second thoughts.\n");
    await run("savepoint create", { name: "with the diary" });
    await run("note trash", { note: "Diary" });
    const preview = (await run("forget", { path: "Diary.md", preview: true })) as {
      checkpoints: number;
      trash: number;
    };
    expect(preview.checkpoints).toBeGreaterThan(1);
    expect(preview.trash).toBe(1);
    expect(preview).not.toHaveProperty("recentSaves"); // not counted, so no number is claimed
    expect(holding("surprise party")).not.toEqual([]); // nothing changed by a preview

    const done = (await run("forget", { path: "Diary.md" })) as { left: number };
    expect(done.left).toBe(0);
    expect(git(["log", "--all", "--format=%H", "--", "Diary.md"])).toBe("");
    expect(holding("surprise party")).toEqual([]);
    expect(holding("Second thoughts")).toEqual([]);
    expect(git(["log", "--all", "--format=%s"])).not.toMatch(/Diary/);
    expect(readdirSync(join(vault, ".trash"))).toEqual([]);
    // Other notes and the save point are still there, and git agrees the repository is sound.
    expect(read("Gripper.md")).toBe(V1);
    const points = (await run("savepoint list", {})) as { savepoints: Array<{ name: string }> };
    expect(points.savepoints.map((p) => p.name)).toContain("with the diary");
    expect(spawnSync("git", ["fsck", "--strict"], { cwd: vault }).status).toBe(0);
    expect(git(["status", "--porcelain"])).toBe("");
  });

  it("removes a pasted secret from every version, keeping the rest", async () => {
    const secret = ["sk-live", "0123456789abcdef"].join("-");
    await write("Gripper.md", V1, `${V1}\nkey: ${secret}\n`);
    await write("Gripper.md", `${V1}\nkey: ${secret}\n`, `${V1}\nkey: (in the Keychain)\n`);
    expect(holding(secret)).not.toEqual([]);
    // The Graph's reading of history holds note text too: forget removes it, to be read again.
    await run("graph at", { date: "now" });
    const past = join(dir, "cache", "graph-past.sqlite");
    expect(existsSync(past)).toBe(true);
    // So may copies of pictures (previews, iPhone pictures as JPEG): forget removes them too.
    const copies = join(dir, "cache", "pictures");
    mkdirSync(copies, { recursive: true });
    writeFileSync(join(copies, `${"a".repeat(32)}.jpg`), "a copy");
    const done = (await run("forget", { text: secret })) as { left: number; recentSaves: number };
    expect(existsSync(past)).toBe(false);
    expect(existsSync(copies)).toBe(false);
    expect(done.left).toBe(0);
    expect(done.recentSaves).toBeGreaterThan(0);
    expect(holding(secret)).toEqual([]);
    expect(read("Gripper.md")).toBe(`${V1}\nkey: (in the Keychain)\n`);
    // The versions are still there, with the secret replaced.
    const list = (await run("history list", { note: "Gripper" })) as Listed;
    const withKey = list.checkpoints.find((c) => c.message === "Edited Gripper");
    expect(withKey).toBeDefined();
    expect(spawnSync("git", ["fsck", "--strict"], { cwd: vault }).status).toBe(0);
  });

  // It said 0 recent saves whatever would go (Dot, 15 December 2026).
  it("a preview of a text counts no recent saves and changes nothing, and other notes keep their Undo", async () => {
    const secret = ["sk", "live-0123456789abcdef"].join("-");
    await write("Gripper.md", V1, `${V1}\nkey: ${secret}\n`);
    await write("Gripper.md", `${V1}\nkey: ${secret}\n`, `${V1}\nkey: (in the Keychain)\n`);
    put("Other.md", "Words.\n");
    await run("note rename", { note: "Other", name: "Renamed" });
    const live = read("Gripper.md");
    const objects = holding(secret);
    expect(objects).not.toEqual([]);

    const preview = await run("forget", { text: secret, preview: true });
    expect(preview).not.toHaveProperty("recentSaves");
    const said = forget.format?.(preview as never) ?? "";
    expect(said).toContain(
      "Recent saves that hold it would be removed too; this preview does not count them.",
    );
    expect(said).not.toMatch(/\d+ recent save|undefined/);
    expect(holding(secret)).toEqual(objects);
    expect(read("Gripper.md")).toBe(live);

    const done = (await run("forget", { text: secret })) as { recentSaves: number };
    expect(done.recentSaves).toBeGreaterThan(0);
    expect(read("Gripper.md")).toBe(live);
    const { changes } = (await run("change list", {})) as {
      changes: { id: number; paths: string[] }[];
    };
    const renamed = changes.find((c) => c.paths.includes("Other.md"));
    await run("change undo", { id: renamed?.id });
    expect(read("Other.md")).toBe("Words.\n");
  });

  it("refuses while the note or the text is still in the vault, and short text", async () => {
    await expect(run("forget", { path: "Gripper.md" })).rejects.toThrow(/still in the vault/);
    await expect(run("forget", { text: "the price" })).rejects.toThrow(/still in Gripper.md/);
    await expect(run("forget", { text: "abc" })).rejects.toThrow();
  });
});

describe("forget, what it says and what it clears (docs/forget-beside-server-plan.md)", {
  timeout: 60000,
}, () => {
  const cache = () => join(dir, "cache");
  const secret = ["sk-test", "gone-from-the-caches"].join("-");
  const putSecret = async () => {
    put("Keys.md", `# Keys\n\n${secret}\n`);
    await run("history checkpoint", {});
    await write("Keys.md", `# Keys\n\n${secret}\n`, "# Keys\n\nIn the Keychain.\n");
  };
  const held = (bytes: string) => {
    const all = spawnSync(
      "git",
      ["cat-file", "--batch-all-objects", "--batch-check=%(objectname)"],
      {
        cwd: vault,
        encoding: "utf8",
      },
    ).stdout.trim();
    return all
      .split("\n")
      .some((id) =>
        spawnSync("git", ["cat-file", "-p", id], { cwd: vault }).stdout.includes(
          Buffer.from(bytes),
        ),
      );
  };

  it("refuses beside the server in words that say what to do, and changes nothing", async () => {
    await putSecret();
    const server = new VaultWriter(new Vault(vault), cache(), {
      hold: true,
      purpose: SERVER_PURPOSE,
    });
    try {
      await expect(run("forget", { text: secret })).rejects.toThrow(
        /Pompom is running.*pompom stop.*Ctrl-C/,
      );
    } finally {
      server.close();
    }
    expect(held(secret)).toBe(true);
  });

  it("keeps the plain words when something else holds the vault", async () => {
    await putSecret();
    const other = new VaultWriter(new Vault(vault), cache(), {
      hold: true,
      purpose: "another job",
    });
    try {
      await expect(run("forget", { text: secret })).rejects.toThrow(/being written by another job/);
    } finally {
      other.close();
    }
  });

  it("refuses with nothing changed while Related or search by meaning is reading in another terminal", async () => {
    await putSecret();
    mkdirSync(cache(), { recursive: true });
    for (const lock of ["vectors-lock.db", "meaning-lock.db"]) {
      const release = takeLock(join(cache(), lock));
      try {
        await expect(run("forget", { text: secret })).rejects.toThrow(
          /reading your notes in another terminal/,
        );
      } finally {
        release();
      }
      expect(held(secret), lock).toBe(true);
    }
    // Neither lock is left held by the refusal: each can be taken again.
    for (const lock of ["vectors-lock.db", "meaning-lock.db"]) takeLock(join(cache(), lock))();
  });

  it("never deletes through a link at the cache's updates folder, and only the copies' own names", async () => {
    await putSecret();
    const c = cache();
    mkdirSync(c, { recursive: true });
    // A folder elsewhere (the vault, say) linked in as updates/: nothing in it may go.
    const elsewhere = join(c, "..", "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(join(elsewhere, "records-1-abc.db"), "x");
    writeFileSync(join(elsewhere, "records-example.db.md"), "my words");
    symlinkSync(elsewhere, join(c, "updates"), "junction");
    await expect(run("forget", { text: secret })).rejects.toThrow(/not a plain folder/);
    expect(existsSync(join(elsewhere, "records-1-abc.db"))).toBe(true);
    expect(existsSync(join(elsewhere, "records-example.db.md"))).toBe(true);
    expect(held(secret)).toBe(true);
    rmSync(join(c, "updates"));
    // A plain folder: a copy goes, a file merely starting like one stays.
    mkdirSync(join(c, "updates"));
    writeFileSync(join(c, "updates", "records-2-v0.1.0.db-wal"), "x");
    writeFileSync(join(c, "updates", "records-example.db.md"), "my words");
    await run("forget", { text: secret });
    expect(existsSync(join(c, "updates", "records-2-v0.1.0.db-wal"))).toBe(false);
    expect(readFileSync(join(c, "updates", "records-example.db.md"), "utf8")).toBe("my words");
  });

  it("clears every rebuilt copy that can hold the words, and leaves other files", async () => {
    await putSecret();
    const c = cache();
    mkdirSync(join(c, "updates"), { recursive: true });
    mkdirSync(join(c, "backup-work"), { recursive: true });
    const copies = [
      "vectors.db",
      "vectors.db-wal",
      "meaning.db",
      "meaning.db-wal",
      "meaning.db-shm",
      "graph.sqlite",
      "graph.sqlite-shm",
    ];
    for (const f of copies) writeFileSync(join(c, f), "x");
    writeFileSync(join(c, "updates", "records-1-abc.db"), "x");
    writeFileSync(join(c, "updates", "pompom-1.0.zip"), "keep");
    writeFileSync(join(c, "backup-work", "records.db"), "x");
    const done = (await run("forget", { text: secret })) as { cannotReach: string[] };
    for (const f of copies) expect(existsSync(join(c, f)), f).toBe(false);
    expect(existsSync(join(c, "updates", "records-1-abc.db"))).toBe(false);
    expect(existsSync(join(c, "updates", "pompom-1.0.zip"))).toBe(true);
    expect(existsSync(join(c, "backup-work"))).toBe(false);
    expect(done.cannotReach.join(" ")).toMatch(/capture queue/);
    expect(done.cannotReach.join(" ")).toMatch(/read from a picture/);
    expect(done.cannotReach.join(" ")).toMatch(/service log/);
    expect(done.cannotReach.join(" ")).toMatch(/browser/);
    expect((done as { relatedReadsAgain?: boolean }).relatedReadsAgain).toBe(true);
    // Its store was here but not its model (after Remove, say): nothing will read again.
    expect((done as { meaningReadsAgain?: boolean }).meaningReadsAgain).toBeUndefined();
  });

  it("says Related reads again only when it had read", async () => {
    await putSecret();
    const done = (await run("forget", { text: secret })) as {
      relatedReadsAgain?: boolean;
      meaningReadsAgain?: boolean;
    };
    expect(done.relatedReadsAgain).toBeUndefined();
    expect(done.meaningReadsAgain).toBeUndefined();
  });

  it("a copy that cannot be removed stops it before any record is cleared; a second run finishes", async () => {
    await putSecret();
    mkdirSync(join(cache(), "vectors.db", "held"), { recursive: true });
    const before = (await run("forget", { text: secret, preview: true })) as { left: number };
    const saved = async () => {
      const ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
      try {
        return ctx.writer().records.versions("Keys.md").length;
      } finally {
        ctx.close();
      }
    };
    const savedBefore = await saved();
    expect(savedBefore).toBeGreaterThan(0);
    await expect(run("forget", { text: secret })).rejects.toThrow(
      /in use, so nothing has been forgotten/,
    );
    expect(held(secret)).toBe(true);
    expect(await saved()).toBe(savedBefore);
    expect(before.left).toBeGreaterThan(0);
    rmSync(join(cache(), "vectors.db"), { recursive: true });
    const done = (await run("forget", { text: secret })) as { left: number };
    expect(done.left).toBe(0);
    expect(held(secret)).toBe(false);
  });
});

describe("forget --path, the title in messages (12 December 2026)", { timeout: 60000 }, () => {
  const git = (...args: string[]) =>
    spawnSync("git", args, { cwd: vault, encoding: "utf8" }).stdout.trim();
  const points = async () =>
    ((await run("savepoint list", {})) as { savepoints: Array<{ name: string }> }).savepoints.map(
      (p) => p.name,
    );

  it("goes as a whole word only: other notes and save points keep their names", async () => {
    put("art.md", "a\n");
    await run("history checkpoint", {});
    put("Party.md", "p\n");
    await run("history checkpoint", {});
    await run("savepoint create", { name: "Restart after lunch" });
    await run("savepoint create", { name: "Before art, the last (art)" });
    const records = () => git("grep", "-h", "Party.md", "refs/notes/pompom-private");
    expect(records()).toContain("Party.md");
    await run("note trash", { note: "art.md" });
    const done = (await run("forget", { path: "art.md" })) as { left: number };
    expect(done.left).toBe(0);
    expect((await points()).sort()).toEqual([
      "Before a forgotten note, the last (a forgotten note)",
      "Restart after lunch",
    ]);
    const messages = git("log", "--format=%s", "main").split("\n");
    expect(messages).toContain("Added Party");
    expect(messages.join("\n")).not.toMatch(/\bart\b/);
    // The other note's privacy record stays too, so its past does not turn unknown.
    expect(records()).toContain("Party.md");
    expect(git("fsck", "--strict")).toBe("");
  });

  it("a Chinese title goes wherever it stands, and a Latin one beside Chinese is a word", async () => {
    put("机器人.md", "a\n");
    put("CAD.md", "b\n");
    await run("history checkpoint", {});
    await run("savepoint create", { name: "新机器人计划" });
    await run("savepoint create", { name: "看CAD图, not CADENCE" });
    for (const note of ["机器人.md", "CAD.md"]) {
      await run("note trash", { note });
      await run("forget", { path: note });
    }
    expect((await points()).sort()).toEqual(
      ["新a forgotten note计划", "看a forgotten note图, not CADENCE"].sort(),
    );
  });

  it("never touches dates, Pompom's author names or its trash markers", async () => {
    // Each title stands in the dates, in an author's name, or in a marker's line.
    await run("history checkpoint", {});
    const digits = git("log", "-1", "--format=%at", "main").slice(0, 5);
    expect(digits).toMatch(/^\d{5}$/);
    const titles = [digits, "You", "Pompom", "Trash"];
    for (const t of titles) put(`${t}.md`, "a\n");
    await run("history checkpoint", {});
    await write("Gripper.md", V1, `${V1}more\n`);
    await run("savepoint create", { name: "before" });
    for (const t of titles) await run("note trash", { note: `${t}.md` });
    const facts = () => git("log", "--format=%an <%ae> %at %cn <%ce> %ct", "main");
    const markers = () => git("log", "--format=%b", "main").match(/^Pompom-Trash: \S+$/gm);
    const tagger = () =>
      git("for-each-ref", "--format=%(taggername) %(taggerdate:raw)", "refs/tags");
    const was = [facts(), markers(), tagger()];
    expect(markers()).toHaveLength(titles.length);
    for (const t of titles)
      expect(((await run("forget", { path: `${t}.md` })) as { left: number }).left).toBe(0);
    expect([facts(), markers(), tagger()]).toEqual(was);
    expect(git("log", "--format=%s", "main")).not.toMatch(new RegExp(`\\b${digits}\\b`));
  });
});

describe("forget --path, what it says of earlier names (25 December 2026)", {
  timeout: 60000,
}, () => {
  it("promises only the name it was given, and says how to reach the others", async () => {
    put("Old name.md", "words only this note has\n");
    await run("history checkpoint", {});
    await run("note rename", { note: "Old name", name: "New name" });
    await run("note trash", { note: "New name" });
    const held = () =>
      spawnSync("git", ["log", "--all", "--format=%h", "-S", "words only this note has"], {
        cwd: vault,
        encoding: "utf8",
      }).stdout.trim();
    const seen = await run("forget", { path: "New name.md", preview: true });
    expect(forget.format?.(seen as never)).toContain("under an earlier name");
    const said = forget.format?.((await run("forget", { path: "New name.md" })) as never) ?? "";
    // Known, and mended next: history keeps the words where the note was before.
    expect(held()).not.toBe("");
    expect(said).toContain("History no longer holds it under this name.");
    expect(said).toContain("under an earlier name");
    // The way it names clears them, and promises the whole of history.
    const all = await run("forget", { text: "words only this note has" });
    expect(held()).toBe("");
    const words = forget.format?.(all as never) ?? "";
    expect(words).toContain("History no longer holds it.");
    expect(words).not.toContain("under an earlier name");
  });
});

describe("forget, after Codex's review (12 December 2026)", { timeout: 60000 }, () => {
  const git = (args: string[], input?: string | Buffer) =>
    spawnSync("git", args, { cwd: vault, encoding: "utf8", input }).stdout.trim();
  const rows = (sql: string, ...args: unknown[]) => {
    const db = new Database(join(dir, "cache", "records.db"));
    try {
      return db.prepare(sql).all(...args) as Record<string, unknown>[];
    } finally {
      db.close();
    }
  };

  it("a save point's own name is cleaned though it reads like a trash marker", async () => {
    put("Secret.md", "a\n");
    put("ab12.md", "b\n");
    await run("history checkpoint", {});
    await run("savepoint create", { name: "Pompom-Trash: Secret" });
    await run("savepoint create", { name: "Pompom-Trash: 20261006-090000-ab12" });
    for (const note of ["Secret.md", "ab12.md"]) {
      await run("note trash", { note });
      await run("forget", { path: note });
    }
    const { savepoints } = (await run("savepoint list", {})) as { savepoints: { name: string }[] };
    expect(savepoints.map((p) => p.name).sort()).toEqual([
      "Pompom-Trash: 20261006-090000-a forgotten note",
      "Pompom-Trash: a forgotten note",
    ]);
  });

  it("the path goes from an author's address and from other headers, Pompom's own names kept", async () => {
    put("Secret.md", "a\n");
    await run("history checkpoint", {});
    const tree = git(["rev-parse", "main^{tree}"]);
    const commit = git(
      ["hash-object", "-t", "commit", "-w", "--stdin"],
      [
        `tree ${tree}`,
        `parent ${git(["rev-parse", "main"])}`,
        "author You <draft-Secret.md@example.invalid> 1760000000 +0000",
        "committer Pompom <recorded@pompom.invalid> 1760000000 +0000",
        "x-source Secret.md, about Secret",
        " and Notes/../Secret.md",
        "",
        "By hand",
        "",
      ].join("\n"),
    );
    git(["update-ref", "refs/heads/main", commit]);
    await run("note trash", { note: "Secret.md" });
    const done = (await run("forget", { path: "Secret.md" })) as { left: number };
    expect(done.left).toBe(0);
    const kept = git(["log", "--format=%H", "--grep=By hand", "main"]);
    const head = git(["cat-file", "commit", kept]).split("\n");
    expect(head).toContain("author You <draft-a forgotten note@example.invalid> 1760000000 +0000");
    expect(head).toContain("committer Pompom <recorded@pompom.invalid> 1760000000 +0000");
    expect(head).toContain("x-source a forgotten note, about a forgotten note");
    expect(head).toContain(" and Notes/../a forgotten note");
  });

  it("another note whose path ends the same keeps its recent saves and its Undo", async () => {
    put("art.md", "a\n");
    put("Start.md", "one\n");
    await run("history checkpoint", {});
    await write("Start.md", "one\n", "two\n");
    await write("art.md", "a\n", "b\n");
    // Its own words name it, in a sentence the forgotten path stands inside of.
    await run("note trash", { note: "Start.md" });
    const first = (await run("trash list", {})) as { deletions: { id: string }[] };
    await run("trash restore", { id: first.deletions[0]?.id });
    // Put in the trash and emptied from it before it is forgotten: that place names it too.
    await run("note trash", { note: "art.md" });
    const { deletions } = (await run("trash list", {})) as { deletions: { id: string }[] };
    const { token } = (await run("trash empty", { preview: true })) as { token: string };
    await run("trash empty", { confirm: token });
    expect(((await run("trash list", {})) as { deletions: unknown[] }).deletions).toEqual([]);
    // Every stored byte, the list each deletion keeps of what it holds included.
    const stored = () => {
      const db = new Database(join(dir, "cache", "records.db"));
      const all = db.prepare("select data from blobs").pluck().all() as Buffer[];
      db.close();
      return all.map((b) => zstdDecompressSync(b).toString("utf8")).join("\n");
    };
    expect(stored()).toMatch(/\bart\.md/);
    const trashed = `.trash/${deletions[0]?.id}/files/art.md`;
    const ops = "select path from change_ops where path = ? or to_path = ?";
    expect(rows(ops, trashed, trashed)).not.toEqual([]);
    const saves = () => rows("select path, hash from versions where path = 'Start.md'");
    const startOps = () => rows(ops, "Start.md", "Start.md");
    const said = () =>
      rows("select id, reason from changes where reason like '%Start.md%' order by id");
    const messages = () => git(["log", "--format=%s", "main"]).split("\n");
    expect(said()).not.toEqual([]);
    const was = [saves(), startOps(), said()];
    expect(saves().length).toBeGreaterThan(0);
    const aboutStart = messages().filter((m) => m.includes("Start.md"));
    const done = (await run("forget", { path: "art.md" })) as { left: number };
    expect(done.left).toBe(0);
    expect([saves(), startOps(), said()]).toEqual(was);
    expect(aboutStart).not.toEqual([]);
    expect(messages()).toEqual(expect.arrayContaining(aboutStart));
    expect(messages().join("\n")).not.toContain("Sta forgotten");
    expect(stored()).not.toMatch(/\bart\.md/);
    expect(rows("select path from versions where path = 'art.md'")).toEqual([]);
    expect(rows(ops, trashed, trashed)).toEqual([]);
  });

  it("another note's save whose own words name the path keeps its place and loses only the words (Gemini, 12 December 2026)", async () => {
    put("art.md", "a\n");
    put("Start.md", "one\n");
    await run("history checkpoint", {});
    await run("note write", {
      note: "Start.md",
      text: "two\n",
      expected: h("one\n"),
    });
    const db = new Database(join(dir, "cache", "records.db"));
    db.exec(
      "update changes set reason = 'After art.md' where id in (select change_id from change_ops where path = 'Start.md')",
    );
    db.exec("update versions set reason = 'After art.md' where path = 'Start.md'");
    db.close();
    const count = () => rows("select count(*) as n from versions where path = 'Start.md'");
    const was = count();
    await run("note trash", { note: "art.md" });
    expect(((await run("forget", { path: "art.md" })) as { left: number }).left).toBe(0);
    expect(count()).toEqual(was);
    expect(rows("select reason from versions where path = 'Start.md'")).toContainEqual({
      reason: "After a forgotten note",
    });
  });

  it("a deletion's kept list loses only the forgotten note, however its path is written, and another note's restore stays (Codex, 12 December 2026)", async () => {
    // Windows allows no double quote in a file name; the rest of the check runs there too.
    const quoted = process.platform === "win32" ? "quoted" : '"quoted"';
    const long = `Work/A very long name with 中文 and 100% ${quoted} words that goes on for far more than one line of it.md`;
    put(long, "a\n");
    put("Work/B.md", "b\n");
    await run("history checkpoint", {});
    await run("note trash", { note: long, also: ["Work/B.md"] });
    const { deletions } = (await run("trash list", {})) as { deletions: { id: string }[] };
    await run("trash restore", { id: deletions[0]?.id, paths: ["Work/B.md"] });
    const { token } = (await run("trash empty", { preview: true })) as { token: string };
    await run("trash empty", { confirm: token });
    const restores = () =>
      rows(
        "select change_id from change_ops where to_path = 'Work/B.md' or (path = 'Work/B.md' and op = 'create')",
      );
    const lists = () => {
      const db = new Database(join(dir, "cache", "records.db"));
      const all = db.prepare("select data from blobs").pluck().all() as Buffer[];
      db.close();
      return all.map((b) => zstdDecompressSync(b).toString("utf8")).join("\n");
    };
    const was = restores();
    expect(was).not.toEqual([]);
    expect(lists()).toContain("A very long name");
    expect(((await run("forget", { path: long })) as { left: number }).left).toBe(0);
    expect(restores()).toEqual(was);
    expect(lists()).not.toContain("A very long name");
    // Undone, the restore puts the other one back in the trash, listed there.
    const change = (was[0] as { change_id: number }).change_id;
    await run("change undo", { id: change });
    const after = (await run("trash list", {})) as { deletions: { id: string; files: number }[] };
    expect(after.deletions).toMatchObject([{ files: 1 }]);
    await run("trash restore", { id: after.deletions[0]?.id });
    expect(read("Work/B.md")).toBe("b\n");
  });

  it("a person's own file named manifest.yaml is not a deletion's list (Codex, 12 December 2026)", async () => {
    put("art.md", "a\n");
    const own = "path: art.md\nhash: abc\ndeletedAt: 1\n";
    put("Exports/manifest.yaml", own);
    await run("history checkpoint", {});
    await run("note trash", { note: "Exports/manifest.yaml" });
    const { deletions } = (await run("trash list", {})) as { deletions: { id: string }[] };
    await run("trash restore", { id: deletions[0]?.id });
    const db = new Database(join(dir, "cache", "records.db"));
    // Its bytes are kept, as they are once Pompom has saved over it.
    db.prepare("insert or ignore into blobs (hash, size, data) values (?, ?, ?)").run(
      h(own),
      own.length,
      zstdCompressSync(Buffer.from(own)),
    );
    db.close();
    const ops = () => rows("select * from change_ops where path like '%Exports/manifest.yaml'");
    const was = ops();
    expect(was).not.toEqual([]);
    await run("note trash", { note: "art.md" });
    await run("forget", { path: "art.md" });
    expect(ops()).toEqual(was);
  });

  it("what the trash kept back, and where an answer was kept, go with the path; a longer name does not (Codex, 12 December 2026)", async () => {
    put("art.md", "a\n");
    await run("history checkpoint", {});
    const db = new Database(join(dir, "cache", "records.db"));
    const turn = (path: string) => JSON.stringify([{ question: "q", sources: [{ path }] }]);
    const add = db.prepare(
      "insert into ask_threads (id, vault, client, revision, created_at, updated_at, kept, turns) values (?, 'v', 'c', 0, 1, 1, ?, ?)",
    );
    add.run("kept", "art.md", "[]");
    add.run("source", null, turn("art.md"));
    add.run("longer", null, turn("Draft art.md"));
    add.run("older", null, turn("art.md.old.md"));
    const kept = (path: string) => ({ id: "20261006-090000-abcd", path, why: "missing" });
    db.prepare("insert or replace into meta (key, value) values ('trash-kept', ?)").run(
      JSON.stringify([kept("art.md"), kept("Start.md")]),
    );
    db.close();
    await run("note trash", { note: "art.md" });
    expect(((await run("forget", { path: "art.md" })) as { left: number }).left).toBe(0);
    expect(rows("select id from ask_threads order by id")).toEqual([
      { id: "longer" },
      { id: "older" },
    ]);
    expect(rows("select value from meta where key = 'trash-kept'")).toEqual([
      { value: JSON.stringify([kept("Start.md")]) },
    ]);
  });

  it("a note named like what stands in a forgotten one's place is taken out too (Codex, 12 December 2026)", async () => {
    put("a forgotten note.md", "a\n");
    put("B.md", "one\n");
    await run("history checkpoint", {});
    await write("B.md", "one\n", "two\n");
    const db = new Database(join(dir, "cache", "records.db"));
    db.exec("update versions set reason = 'After a forgotten note.md' where path = 'B.md'");
    db.close();
    await run("note trash", { note: "a forgotten note.md" });
    expect(((await run("forget", { path: "a forgotten note.md" })) as { left: number }).left).toBe(
      0,
    );
    expect(rows("select reason from versions where path = 'B.md'")).toContainEqual({
      reason: "After a forgotten note",
    });
    expect(rows("select id from versions where reason like '%note.md%'")).toEqual([]);
    // The other way round: the name ends in what stands there.
    const { withoutWord, wholeWord } = await import("../history/forgotten.ts");
    const said = withoutWord("Review a forgotten note.md", wholeWord("note.md"));
    expect(said.found).toBe(true);
    expect(said.text).not.toContain("note.md");
    expect(withoutWord(said.text, wholeWord("note.md")).found).toBe(false);
    expect(withoutWord("a forgotten note", wholeWord("note")).found).toBe(false);
  });

  it("another note's durable id stays in its privacy record, though it holds the title", async () => {
    put("art.md", "a\n");
    put("Client.md", "---\nid: client-art-42\n---\n\nWords.\n");
    await run("history checkpoint", {});
    const records = () => git(["grep", "-h", "Client.md", "refs/notes/pompom-private"]);
    expect(records()).toContain("client-art-42");
    await run("note trash", { note: "art.md" });
    await run("forget", { path: "art.md" });
    expect(records()).toContain("client-art-42");
  });
});

describe("forget, findings from review", { timeout: 60000 }, () => {
  const git = (args: string[], o: { input?: string; env?: NodeJS.ProcessEnv } = {}) =>
    spawnSync("git", args, {
      cwd: vault,
      encoding: "utf8",
      input: o.input,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Me",
        GIT_AUTHOR_EMAIL: "me@example.invalid",
        GIT_COMMITTER_NAME: "Me",
        GIT_COMMITTER_EMAIL: "me@example.invalid",
        ...o.env,
      },
    }).stdout.trim();
  const holding = (text: string) =>
    git(["cat-file", "--batch-all-objects", "--batch-check=%(objectname)"])
      .split("\n")
      .filter((id) =>
        spawnSync("git", ["cat-file", "-p", id], { cwd: vault }).stdout.includes(Buffer.from(text)),
      );
  const secret = ["sk-test", "forget-me-please"].join("-");

  async function pasteAndRemove(text = secret) {
    await write("Gripper.md", V1, `${V1}${text}\n`);
    await write("Gripper.md", `${V1}${text}\n`, V1);
  }

  it("keeps work the user has staged, and cleans a staged copy that holds the text", async () => {
    await pasteAndRemove();
    put("Other.md", "staged, not committed\n");
    git(["add", "Other.md"]);
    put("Staged secret.md", `holds ${secret}\n`);
    git(["add", "Staged secret.md"]);
    rmSync(join(vault, "Staged secret.md"));
    put("Other.md", "edited again after staging\n");
    await run("forget", { text: secret });
    expect(git(["show", ":Other.md"])).toBe("staged, not committed");
    expect(git(["show", ":Staged secret.md"])).toBe("holds [forgotten]");
    expect(holding(secret)).toEqual([]);
  });

  it("keeps a commit in another encoding byte for byte", async () => {
    await write("Gripper.md", V1, `${V1}${secret}\n`);
    // A person's own commit, in Latin-1, after the secret.
    put("Note.md", "x\n");
    git(["add", "Note.md"]);
    const tree = git(["write-tree"]);
    const parent = git(["rev-parse", "main"]);
    const raw = Buffer.concat([
      Buffer.from(`tree ${tree}\nparent ${parent}\nauthor Jos`),
      Buffer.from([0xe9]),
      Buffer.from(
        " <j@example.invalid> 1760000000 +0000\ncommitter Me <me@example.invalid> 1760000000 +0000\nencoding ISO-8859-1\n\nCaf",
      ),
      Buffer.from([0xe9, 0x0a]),
    ]);
    const id = spawnSync("git", ["hash-object", "-t", "commit", "-w", "--stdin"], {
      cwd: vault,
      input: raw,
    })
      .stdout.toString()
      .trim();
    git(["update-ref", "refs/heads/main", id]);
    await write("Gripper.md", `${V1}${secret}\n`, V1);
    await run("forget", { text: secret });
    const latin = git(["log", "--format=%H", "--author=Jos", "main"]);
    const body = spawnSync("git", ["cat-file", "commit", latin], { cwd: vault }).stdout;
    expect(body.includes(Buffer.from([0x4a, 0x6f, 0x73, 0xe9]))).toBe(true); // "José" in Latin-1
    expect(body.includes(Buffer.from([0x43, 0x61, 0x66, 0xe9]))).toBe(true); // "Café"
  });

  it("cleans a tag of a tag", async () => {
    await write("Gripper.md", V1, `${V1}${secret}\n`);
    git(["tag", "-a", "inner", "-m", "inner tag"]);
    git(["tag", "-a", "outer", "inner", "-m", "outer tag"]);
    await write("Gripper.md", `${V1}${secret}\n`, V1);
    await run("forget", { text: secret });
    expect(holding(secret)).toEqual([]);
    expect(git(["cat-file", "-t", "outer"])).toBe("tag");
  });

  it("finds text pasted with Windows line endings", async () => {
    const two = "first-secret-line\nsecond-secret-line";
    await pasteAndRemove(two.replace("\n", "\r\n"));
    await run("forget", { text: two });
    expect(holding("first-secret-line")).toEqual([]);
  });

  it("refuses when part of history is marked to be kept as it is", async () => {
    await pasteAndRemove();
    git(["repack", "-a", "-d", "-q"]);
    const pack = readdirSync(join(vault, ".git/objects/pack")).find((f) => f.endsWith(".pack"));
    writeFileSync(join(vault, ".git/objects/pack", `${pack?.replace(/\.pack$/, "")}.keep`), "");
    await expect(run("forget", { text: secret })).rejects.toThrow(/kept as it is/);
  });

  it("leaves no file in .git naming a forgotten note", async () => {
    put("Hidden plan.md", "a plan\n");
    await run("history checkpoint", {});
    await run("note trash", { note: "Hidden plan" });
    await run("forget", { path: "Hidden plan.md" });
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory()
          ? e.name === "objects"
            ? []
            : walk(join(dir, e.name))
          : readFileSync(join(dir, e.name)).includes("Hidden plan")
            ? [join(dir, e.name)]
            : [],
      );
    expect(walk(join(vault, ".git"))).toEqual([]);
  });
});

describe("forget, second review", { timeout: 60000 }, () => {
  const git = (args: string[]) => spawnSync("git", args, { cwd: vault, encoding: "utf8" });
  const secret = "sk-second-review-secret";

  it("keeps a person's split index working", async () => {
    await write("Gripper.md", V1, `${V1}${secret}\n`);
    await write("Gripper.md", `${V1}${secret}\n`, V1);
    expect(git(["update-index", "--split-index"]).status).toBe(0);
    await run("forget", { text: secret });
    expect(git(["status", "--porcelain"]).stdout.trim()).toBe("");
    expect(git(["fsck", "--strict"]).status).toBe(0);
  });

  it("refuses text that is part of a file's name, before deleting anything", async () => {
    put(`${secret}.md`, "named after it\n");
    await run("history checkpoint", {});
    await run("note trash", { note: secret });
    // The name is in the trash and in history: refused, and the trash is left as it was.
    await expect(run("forget", { text: secret })).rejects.toThrow(/trash|file's name/);
    expect(readdirSync(join(vault, ".trash")).length).toBe(1);
  });

  it("clears recent saves whose author or file name holds the text", async () => {
    await write("Gripper.md", V1, `${V1}${secret}\n`);
    await write("Gripper.md", `${V1}${secret}\n`, V1);
    const done = (await run("forget", { text: secret })) as { left: number };
    expect(done.left).toBe(0);
  });
});

describe("recent saves say what each changed (agent users, K0004)", { timeout: 30000 }, () => {
  it("each save, newest first, with the words it added or took out", async () => {
    const V2 = V1.replace("the price.", "the price, about forty pounds.");
    const V3 = V2.replace("Third, the weight.\n", "");
    await write("Gripper.md", V1, V2);
    await write("Gripper.md", V2, V3);
    const list = (await run("history list", { note: "Gripper" })) as {
      versions: { change?: string }[];
    };
    expect(list.versions.map((v) => v.change)).toEqual(["Took out 3 words", "Added 3 words"]);
  });

  it("counts Chinese by its characters, and names a change of marks", () => {
    expect(changeBetween("机器人很好", "机器人非常好")).toBe("Added 2 words, took out 1 word");
    expect(changeBetween("A *bold* word", "A **bold** word")).toBe("Changed spacing or marks");
    expect(changeBetween("one two three", "one too three")).toBe("Changed 1 word");
    expect(changeBetween(null, "x")).toBe("Made the note");
  });
});

describe("replaceLines", () => {
  it("counts the lines as the comparison does, and writes the note's own line ends", () => {
    expect(replaceLines("New\r\rKeep", 1, 1, "")).toBe("\rKeep");
    expect(replaceLines("New\rKeep\r", 1, 1, "Old\nOlder")).toBe("Old\rOlder\rKeep\r");
    expect(replaceLines("A\r\nNew\r\nB", 2, 2, "Old\nOlder")).toBe("A\r\nOld\r\nOlder\r\nB");
    expect(replaceLines("A\nNew\nB", 2, 2, "Old")).toBe("A\nOld\nB");
    expect(replaceLines("A", 2, 1, "B")).toBe("A\nB");
    // A note with two kinds of line end: the words as they were.
    expect(replaceLines("A\r\n\nNew\n\nB\n", 3, 3, "Old\nOlder\n")).toBe(
      "A\r\n\nOld\nOlder\n\nB\n",
    );
  });
});
