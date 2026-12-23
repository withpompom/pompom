// The bin at once (docs/trash-plan.md 4.12, step 1b): `note trash` moves the note without waiting
// for history; history then commits the version that went, under its own author and privacy, and
// then the removal, from what the trash change recorded, never from the disk.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { VaultHistory } from "../history/history.ts";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import { VaultWriter } from "../write/writer.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

let dir: string;
let vault: string;
let cache: string;
const NOW = Date.UTC(2026, 10, 3, 9, 0);

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const git = (...args: string[]) =>
  spawnSync("git", args, { cwd: vault, encoding: "utf8" }).stdout.trim();
const h = (text: string) => sha256(Buffer.from(text));
const command = (name: string) => {
  const c = COMMANDS.find((x) => x.name === name);
  if (!c) throw new Error(`no command ${name}`);
  return c;
};

/** Commits touching `path`, newest first: author, subject and what the commit left at the path. */
function lineOf(path: string) {
  return git("log", "main", "--format=%H%x09%an%x09%s", "--", path)
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [commit, author, subject] = l.split("\t") as [string, string, string];
      const there = spawnSync("git", ["show", `${commit}:${path}`], {
        cwd: vault,
        encoding: "utf8",
      });
      return { commit, author, subject, text: there.status === 0 ? there.stdout : null };
    });
}

/** A writer and history as the server holds them. */
async function serverLike(o: { log?: (message: string) => void; now?: () => number } = {}) {
  const writer = new VaultWriter(new Vault(vault), cache, { now: () => NOW });
  const history = new VaultHistory(vault, cache, writer.records, {
    now: o.now ?? (() => NOW),
    log: o.log,
  });
  expect((await history.open()).state).toBe("ready");
  await history.catchUp();
  const contexts: Context[] = [];
  const ctx = () => {
    const c = new Context({ vault, cacheDir: cache, writer, history, now: NOW });
    contexts.push(c);
    return c;
  };
  const trash = async (note: string) =>
    (await command("note trash").run(ctx(), command("note trash").input.parse({ note }))) as {
      id: string;
    };
  const close = () => {
    for (const c of contexts) c.close();
    writer.close();
  };
  return { writer, history, ctx, trash, close };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-trash-instant-"));
  vault = join(dir, "vault");
  cache = join(dir, "cache");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the bin at once", { timeout: 30000 }, () => {
  it("answers while history is busy, and history then holds the version that went", async () => {
    put("Gripper.md", "# Gripper\n\nFirst draft.\n");
    const s = await serverLike();
    try {
      const typed = "# Gripper\n\nFirst draft, and the words typed a moment ago.\n";
      s.writer.write({
        path: "Gripper.md",
        content: typed,
        expected: h("# Gripper\n\nFirst draft.\n"),
        author: "you",
        reason: "Edited Gripper",
      });
      // History held busy: every git call waits until it is let go.
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const run = s.history.git.run.bind(s.history.git);
      s.history.git.run = (async (...a: Parameters<typeof run>) => {
        await gate;
        return run(...a);
      }) as typeof run;
      const busy = s.history.flushDue();
      const answered = await Promise.race([
        s.trash("Gripper").then(() => "answered"),
        new Promise((r) => setTimeout(() => r("waited"), 3000)),
      ]);
      expect(answered).toBe("answered");
      release();
      await busy;
      s.history.git.run = run;
      await s.history.flushChanges();
      const line = lineOf("Gripper.md");
      // Newest first: the removal, then the words typed, under their own author, then the start.
      expect(line[0]?.text).toBeNull();
      expect(line[0]?.subject).toMatch(/trash/i);
      expect(line[1]?.text).toBe(typed);
      expect(line[1]?.author).toBe("You");
    } finally {
      s.close();
    }
  });

  it("keeps Pompom's save another app overwrote, then the other app's version, then the removal", async () => {
    put("Notes.md", "one\n");
    const s = await serverLike();
    try {
      s.writer.write({
        path: "Notes.md",
        content: "two, typed in Pompom\n",
        expected: h("one\n"),
        author: "you",
        reason: "Edited Notes",
      });
      put("Notes.md", "three, from another app\n");
      await s.trash("Notes");
      await s.history.flushChanges();
      const line = lineOf("Notes.md");
      expect(line.map((l) => [l.author, l.text])).toEqual([
        ["You", null],
        ["Another app", "three, from another app\n"],
        ["You", "two, typed in Pompom\n"],
        ["Pompom", "one\n"],
      ]);
    } finally {
      s.close();
    }
  });

  it("resumes after a stop part way, committing nothing twice", async () => {
    put("Notes.md", "one\n");
    const s = await serverLike();
    try {
      s.writer.write({
        path: "Notes.md",
        content: "two, typed in Pompom\n",
        expected: h("one\n"),
        author: "you",
        reason: "Edited Notes",
      });
      put("Notes.md", "three, from another app\n");
      await s.trash("Notes");
      // The third move of the branch (the removal) fails, as a crash there would leave it.
      const run = s.history.git.run.bind(s.history.git);
      let moves = 0;
      s.history.git.run = (async (...a: Parameters<typeof run>) => {
        if (a[0][0] === "update-ref" && a[0].includes("refs/heads/main") && ++moves === 3)
          throw new Error("stopped here");
        return run(...a);
      }) as typeof run;
      await s.history.flushChanges();
      s.history.git.run = run;
      expect(lineOf("Notes.md").map((l) => l.author)).toEqual(["Another app", "You", "Pompom"]);
      await s.history.flushChanges();
      expect(lineOf("Notes.md").map((l) => [l.author, l.text])).toEqual([
        ["You", null],
        ["Another app", "three, from another app\n"],
        ["You", "two, typed in Pompom\n"],
        ["Pompom", "one\n"],
      ]);
    } finally {
      s.close();
    }
  });

  it("gives a note made at the path afterwards its own session, after the removal in history", async () => {
    put("Clinic.md", "# Clinic\n\n#health the results came back.\n");
    const s = await serverLike();
    try {
      s.writer.write({
        path: "Clinic.md",
        content: "# Clinic\n\n#health the results came back, all clear.\n",
        expected: h("# Clinic\n\n#health the results came back.\n"),
        author: "you",
        reason: "Edited Clinic",
      });
      await s.trash("Clinic");
      // Another note at the same path before history ran: its session is its own, not private.
      s.writer.write({
        path: "Clinic.md",
        content: "# Clinic\n\nOpening hours.\n",
        expected: null,
        author: "you",
        reason: "Made Clinic",
      });
      const due = s.writer.records.due().find((d) => d.path === "Clinic.md");
      expect(due?.privacy ?? "public").toBe("public");
      expect(due?.reason).toBe("Made Clinic");
      await s.history.flushDue();
      const line = lineOf("Clinic.md");
      expect(line.map((l) => l.text)).toEqual([
        "# Clinic\n\nOpening hours.\n",
        null,
        "# Clinic\n\n#health the results came back, all clear.\n",
        "# Clinic\n\n#health the results came back.\n",
      ]);
      // The version that went is recorded private, as it was when it was trashed.
      const went = await s.history.privacy.read(line[2]?.commit as string);
      expect(went?.files["Clinic.md"]?.p).toBe("private");
      const now = await s.history.privacy.read(line[0]?.commit as string);
      expect(now?.files["Clinic.md"]?.p).toBe("public");
    } finally {
      s.close();
    }
  });

  it("records the version that went as private when its tag was private at the trash and taken off after", async () => {
    put("Plan.md", "# Plan\n\nThe gripper plan.\n");
    const s = await serverLike();
    try {
      s.writer.write({
        path: "Plan.md",
        content: "# Plan\n\nThe gripper plan, and #health the clinic.\n",
        expected: h("# Plan\n\nThe gripper plan.\n"),
        author: "you",
        reason: "Edited Plan",
      });
      await s.trash("Plan");
      // The tag is no longer private when history gets to it.
      put("pompom.yaml", "version: 1\nprivate_tags: []\n");
      await s.history.flushChanges();
      const line = lineOf("Plan.md");
      expect(line[1]?.text).toBe("# Plan\n\nThe gripper plan, and #health the clinic.\n");
      const went = await s.history.privacy.read(line[1]?.commit as string);
      expect(went?.files["Plan.md"]?.p).toBe("private");
    } finally {
      s.close();
    }
  });

  it("an Undo before history ran keeps the version under its own author", async () => {
    put("Draft.md", "one\n");
    const s = await serverLike();
    try {
      s.writer.write({
        path: "Draft.md",
        content: "two, typed\n",
        expected: h("one\n"),
        author: "you",
        reason: "Edited Draft",
      });
      put("Draft.md", "three, from another app\n");
      const t = await s.trash("Draft");
      const undo = command("change undo");
      const changes = s.writer.records.db
        .prepare("select id from changes where kind = 'trash' order by id desc limit 1")
        .get() as { id: number };
      await undo.run(s.ctx(), undo.input.parse({ id: changes.id }));
      expect(readFileSync(join(vault, "Draft.md"), "utf8")).toBe("three, from another app\n");
      await s.history.flushChanges();
      const line = lineOf("Draft.md");
      expect(line[0]?.text).toBe("three, from another app\n");
      expect(line[0]?.author).toBe("Another app");
      expect(line[1]?.author).toBe("You");
      expect(t.id).toBeTruthy();
    } finally {
      s.close();
    }
  });

  it("never commits a file another app put at the path while history was reading, ahead of the trash", async () => {
    put("Shared.md", "one\n");
    const s = await serverLike();
    try {
      const records = s.writer.records;
      const gitFiles = records.gitFiles.bind(records);
      let once = true;
      // History begins comparing the vault; meanwhile the note goes to the trash and another
      // app makes a new file at its path.
      records.gitFiles = () => {
        const out = gitFiles();
        if (once && new Error().stack?.includes("differences")) {
          once = false;
          void s.trash("Shared");
          put("Shared.md", "a new file from another app\n");
        }
        return out;
      };
      await s.history.outside("all");
      records.gitFiles = gitFiles;
      await s.history.outside("all");
      const line = lineOf("Shared.md");
      expect(line.map((l) => l.text)).toEqual(["a new file from another app\n", null, "one\n"]);
      expect(git("show", "main:Shared.md")).toBe("a new file from another app");
    } finally {
      s.close();
    }
  });

  it("without the server, the command's finish commits the version another app wrote, then the removal", async () => {
    put("Solo.md", "one\n");
    const first = new Context({ vault, cacheDir: cache, now: NOW });
    await command("history checkpoint").run(first, {});
    await first.finish();
    first.close();
    put("Solo.md", "two, from another app\n");
    const ctx = new Context({ vault, cacheDir: cache, now: NOW });
    try {
      await command("note trash").run(ctx, command("note trash").input.parse({ note: "Solo" }));
      await ctx.finish();
    } finally {
      ctx.close();
    }
    const line = lineOf("Solo.md");
    expect(line.map((l) => l.text)).toEqual([null, "two, from another app\n", "one\n"]);
  });
});

describe("what the trash keeps for history", { timeout: 30000 }, () => {
  /** Pompom saves `typed` (private), another app overwrites it, then the bin: history not yet run. */
  async function overwrittenThenTrashed() {
    put("Visit.md", "# Visit\n\nPlain.\n");
    const s = await serverLike();
    s.writer.write({
      path: "Visit.md",
      content: "# Visit\n\n#health ZQXOVER the clinic said rest.\n",
      expected: h("# Visit\n\nPlain.\n"),
      author: "you",
      reason: "Edited Visit",
    });
    put("Visit.md", "# Visit\n\nFrom another app.\n");
    await s.trash("Visit");
    return s;
  }

  it("lets the check of private passages read Pompom's overwritten save, as private", async () => {
    const s = await overwrittenThenTrashed();
    try {
      const texts = s.writer.records.storedTexts();
      const over = texts.find(
        (t) => t.hash === h("# Visit\n\n#health ZQXOVER the clinic said rest.\n"),
      );
      expect(over?.privacy).toBe("private");
    } finally {
      s.close();
    }
  });

  it("forgets words held only in the overwritten save, and leaves nothing to commit", async () => {
    const s = await overwrittenThenTrashed();
    try {
      const out = s.writer.records.forget({
        matches: (b) => b.includes("ZQXOVER"),
        words: ["ZQXOVER"],
      });
      expect(out.left).toBe(0);
      expect(
        s.writer.records
          .storedTexts()
          .some((t) => t.hash === h("# Visit\n\n#health ZQXOVER the clinic said rest.\n")),
      ).toBe(false);
      await s.history.flushChanges();
      expect(git("log", "main", "-p", "--", "Visit.md")).not.toContain("ZQXOVER");
    } finally {
      s.close();
    }
  });

  it("commits the removal alone when the version that went was not kept, never the file now at the path", async () => {
    put("Lost.md", "one\n");
    const s = await serverLike();
    try {
      put("Lost.md", "two, from another app\n");
      await s.trash("Lost");
      // The stored version is gone (a damaged cache), and a new file is at the path.
      s.writer.records.db
        .prepare("delete from blobs where hash = ?")
        .run(h("two, from another app\n"));
      put("Lost.md", "a new file\n");
      await s.history.flushChanges();
      const line = lineOf("Lost.md");
      expect(line.map((l) => l.text)).toEqual([null, "one\n"]);
    } finally {
      s.close();
    }
  });

  it("leaves a path history committed since the trash (a second Mac) as the branch has it", async () => {
    put("Both.md", "one\n");
    const s = await serverLike();
    try {
      put("Both.md", "two\n");
      await s.trash("Both");
      // Another Mac's history moved on at that path before this one caught up.
      put("Both.md", "from the other Mac\n");
      git("add", "Both.md");
      git(
        "-c",
        "user.name=Other",
        "-c",
        "user.email=o@example.com",
        "commit",
        "-q",
        "-m",
        "Other Mac",
      );
      git("rm", "-q", "--cached", "Both.md");
      await s.history.flushChanges();
      expect(git("show", "main:Both.md")).toBe("from the other Mac");
    } finally {
      s.close();
    }
  });

  it("commits each file of a folder that went, by its author, then one removal", async () => {
    for (let i = 0; i < 30; i++) put(`Box/N${i}.md`, `note ${i}\n`);
    const s = await serverLike();
    try {
      put("Box/N3.md", "changed by another app\n");
      s.writer.write({
        path: "Box/N7.md",
        content: "typed in Pompom\n",
        expected: h("note 7\n"),
        author: "you",
        reason: "Edited N7",
      });
      const t = command("folder trash");
      await t.run(s.ctx(), t.input.parse({ folder: "Box" }));
      await s.history.flushChanges();
      expect(lineOf("Box/N3.md").map((l) => [l.author, l.text])).toEqual([
        ["You", null],
        ["Another app", "changed by another app\n"],
        ["Pompom", "note 3\n"],
      ]);
      expect(lineOf("Box/N7.md").map((l) => [l.author, l.text])).toEqual([
        ["You", null],
        ["You", "typed in Pompom\n"],
        ["Pompom", "note 7\n"],
      ]);
      expect(git("ls-tree", "-r", "--name-only", "main", "--", "Box")).toBe("");
    } finally {
      s.close();
    }
  });
});

describe("the bin at once, at history's edges", { timeout: 30000 }, () => {
  it("history off when the bin was used, recent undo tidied, then history on: the version, then the removal", async () => {
    put("Quiet.md", "one\n");
    const first = new Context({ vault, cacheDir: cache, now: NOW });
    await command("history checkpoint").run(first, {});
    await first.finish();
    first.close();
    put("Quiet.md", "two, from another app\n");
    // The server running with history off: a writer and no history.
    const writer = new VaultWriter(new Vault(vault), cache, { now: () => NOW });
    const ctx = new Context({ vault, cacheDir: cache, writer, now: NOW });
    try {
      await command("note trash").run(ctx, command("note trash").input.parse({ note: "Quiet" }));
      // Nine days on, recent undo is tidied: a change history never committed must stay.
      writer.records.prune(NOW + 9 * 24 * 60 * 60 * 1000);
      const later = NOW + 9 * 24 * 60 * 60 * 1000;
      const history = new VaultHistory(vault, cache, writer.records, { now: () => later });
      expect((await history.open()).state).toBe("ready");
      await history.catchUp();
      await history.flushChanges();
    } finally {
      ctx.close();
      writer.close();
    }
    expect(lineOf("Quiet.md").map((l) => l.text)).toEqual([
      null,
      "two, from another app\n",
      "one\n",
    ]);
  });

  it("never commits a version over 20 MB that went, only the removal", async () => {
    put("clip.bin", "small\n");
    const s = await serverLike();
    try {
      put("clip.bin", Buffer.alloc(21 * 1024 * 1024, 7).toString("latin1"));
      await s.trash("clip.bin");
      await s.history.flushChanges();
      expect(lineOf("clip.bin").map((l) => l.text)).toEqual([null, "small\n"]);
      // No blob of that size anywhere in history.
      const sizes = git("rev-list", "--objects", "--all")
        .split("\n")
        .map((l) => l.split(" ")[0] as string)
        .map((id) => Number(git("cat-file", "-s", id)));
      expect(Math.max(...sizes)).toBeLessThan(20 * 1024 * 1024);
    } finally {
      s.close();
    }
  });
});

describe("after Codex's review of the code", { timeout: 30000 }, () => {
  it("a stop after the removal went in, before it was marked, never brings back a version history held", async () => {
    put("Held.md", "one\n");
    const s = await serverLike();
    try {
      await s.trash("Held");
      // The removal is in the branch, then the process stops before the change is marked.
      const mark = s.writer.records.markChangeCheckpointed.bind(s.writer.records);
      s.writer.records.markChangeCheckpointed = () => {
        throw new Error("stopped here");
      };
      await s.history.flushChanges().catch(() => {});
      s.writer.records.markChangeCheckpointed = mark;
      await s.history.flushChanges();
      expect(lineOf("Held.md").map((l) => l.text)).toEqual([null, "one\n"]);
    } finally {
      s.close();
    }
  });

  it("a note trashed, put back, edited and trashed again before history ran: each in order, then the removal", async () => {
    put("Twice.md", "one\n");
    const s = await serverLike();
    try {
      s.writer.write({
        path: "Twice.md",
        content: "two\n",
        expected: h("one\n"),
        author: "you",
        reason: "Edited Twice",
      });
      const first = await s.trash("Twice");
      const restore = command("trash restore");
      await restore.run(s.ctx(), restore.input.parse({ id: first.id }));
      s.writer.write({
        path: "Twice.md",
        content: "three\n",
        expected: h("two\n"),
        author: "you",
        reason: "Edited Twice",
      });
      await s.trash("Twice");
      await s.history.flushDue();
      const line = lineOf("Twice.md");
      expect(line[0]?.text).toBeNull();
      expect(line[1]?.text).toBe("three\n");
      expect(line.map((l) => l.text)).toContain("two\n");
      expect(git("ls-tree", "--name-only", "main", "--", "Twice.md")).toBe("");
    } finally {
      s.close();
    }
  });

  it("leaves a version committed elsewhere between the version that went and the removal", async () => {
    put("Race.md", "one\n");
    const s = await serverLike();
    try {
      put("Race.md", "two, from another app\n");
      await s.trash("Race");
      const run = s.history.git.run.bind(s.history.git);
      let moves = 0;
      s.history.git.run = (async (...a: Parameters<typeof run>) => {
        const out = await run(...a);
        // Right after the version that went is in, another git commits the path.
        if (a[0][0] === "update-ref" && a[0].includes("refs/heads/main") && ++moves === 1) {
          put("Race.md", "from elsewhere\n");
          git("add", "Race.md");
          git(
            "-c",
            "user.name=Other",
            "-c",
            "user.email=o@example.com",
            "commit",
            "-q",
            "-m",
            "Elsewhere",
          );
          git("rm", "-q", "--cached", "Race.md");
          rmSync(join(vault, "Race.md"));
        }
        return out;
      }) as typeof run;
      await s.history.flushChanges();
      s.history.git.run = run;
      expect(git("show", "main:Race.md")).toBe("from elsewhere");
    } finally {
      s.close();
    }
  });

  it("a checkpoint asked for before the trash never brings the note back after the removal", async () => {
    put("Asked.md", "one\n");
    const s = await serverLike();
    try {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const run = s.history.git.run.bind(s.history.git);
      s.history.git.run = (async (...a: Parameters<typeof run>) => {
        await gate;
        return run(...a);
      }) as typeof run;
      const busy = s.history.flushDue();
      s.writer.write({
        path: "Asked.md",
        content: "two\n",
        expected: h("one\n"),
        author: "you",
        reason: "Edited Asked",
      });
      const asked = s.history.checkpoint(["Asked.md"], {
        author: "you",
        contents: new Map([["Asked.md", Buffer.from("two\n")]]),
      });
      await s.trash("Asked");
      release();
      await busy;
      await asked;
      s.history.git.run = run;
      await s.history.flushChanges();
      expect(git("ls-tree", "--name-only", "main", "--", "Asked.md")).toBe("");
      expect(lineOf("Asked.md")[0]?.text).toBeNull();
    } finally {
      s.close();
    }
  });

  it("a private save history read keeps its privacy when the trash ends its session mid-commit", async () => {
    put("Med.md", "# Med\n\nPlain.\n");
    const s = await serverLike();
    try {
      s.writer.write({
        path: "Med.md",
        content: "# Med\n\n#health the dose changed.\n",
        expected: h("# Med\n\nPlain.\n"),
        author: "you",
        reason: "Edited Med",
      });
      // The tag let go after the save, and history holds that settings file: the save's own
      // session is all that still says it was private.
      put("pompom.yaml", "version: 1\nprivate_tags: []\n");
      await s.history.outside(["pompom.yaml"]);
      const run = s.history.git.run.bind(s.history.git);
      let once = true;
      s.history.git.run = (async (...a: Parameters<typeof run>) => {
        // History has read the save and is writing its commit: the bin ends the session.
        if (once && a[0][0] === "update-index") {
          once = false;
          await s.trash("Med");
        }
        return run(...a);
      }) as typeof run;
      await s.history.flushDue();
      s.history.git.run = run;
      await s.history.flushChanges();
      const line = lineOf("Med.md");
      expect(line[0]?.text).toBeNull();
      expect(line[1]?.text).toBe("# Med\n\n#health the dose changed.\n");
      const saved = await s.history.privacy.read(line[1]?.commit as string);
      expect(saved?.files["Med.md"]?.p).toBe("private");
    } finally {
      s.close();
    }
  });

  it("commits Pompom's overwritten save and the version that went when a path was committed elsewhere first, then puts that version back", async () => {
    put("Kept.md", "one\n");
    const s = await serverLike();
    try {
      s.writer.write({
        path: "Kept.md",
        content: "two, typed in Pompom\n",
        expected: h("one\n"),
        author: "you",
        reason: "Edited Kept",
      });
      put("Kept.md", "three, from another app\n");
      await s.trash("Kept");
      put("Kept.md", "from the other Mac\n");
      git("add", "Kept.md");
      git("-c", "user.name=Other", "-c", "user.email=o@example.com", "commit", "-q", "-m", "Other");
      git("rm", "-q", "--cached", "Kept.md");
      rmSync(join(vault, "Kept.md"));
      await s.history.flushChanges();
      expect(git("show", "main:Kept.md")).toBe("from the other Mac");
      // Every version is in history, and the branch ends as the other Mac's commit left it.
      expect(lineOf("Kept.md").map((l) => l.text)).toEqual([
        "from the other Mac\n",
        "three, from another app\n",
        "two, typed in Pompom\n",
        "from the other Mac\n",
        "one\n",
      ]);
    } finally {
      s.close();
    }
  });

  it("a stop before the version committed elsewhere is put back still puts it back on resume", async () => {
    put("Again.md", "one\n");
    const s = await serverLike();
    try {
      s.writer.write({
        path: "Again.md",
        content: "two, typed in Pompom\n",
        expected: h("one\n"),
        author: "you",
        reason: "Edited Again",
      });
      put("Again.md", "three, from another app\n");
      await s.trash("Again");
      put("Again.md", "from the other Mac\n");
      git("add", "Again.md");
      git("-c", "user.name=Other", "-c", "user.email=o@example.com", "commit", "-q", "-m", "Other");
      git("rm", "-q", "--cached", "Again.md");
      rmSync(join(vault, "Again.md"));
      // The overwritten save and the version that went are in; putting back stops.
      const run = s.history.git.run.bind(s.history.git);
      let moves = 0;
      s.history.git.run = (async (...a: Parameters<typeof run>) => {
        if (a[0][0] === "update-ref" && a[0].includes("refs/heads/main") && ++moves === 3)
          throw new Error("stopped here");
        return run(...a);
      }) as typeof run;
      await s.history.flushChanges().catch(() => {});
      s.history.git.run = run;
      expect(git("show", "main:Again.md")).toBe("three, from another app");
      await s.history.flushChanges();
      expect(git("show", "main:Again.md")).toBe("from the other Mac");
      expect(lineOf("Again.md").map((l) => l.text)).toEqual([
        "from the other Mac\n",
        "three, from another app\n",
        "two, typed in Pompom\n",
        "from the other Mac\n",
        "one\n",
      ]);
    } finally {
      s.close();
    }
  });

  it("a newer commit elsewhere after a stop is the one put back, never the older one found first", async () => {
    put("Newer.md", "one\n");
    const s = await serverLike();
    const other = (text: string) => {
      put("Newer.md", text);
      git("add", "Newer.md");
      git("-c", "user.name=Other", "-c", "user.email=o@example.com", "commit", "-q", "-m", "Other");
      git("rm", "-q", "--cached", "Newer.md");
      rmSync(join(vault, "Newer.md"));
    };
    try {
      put("Newer.md", "two, from another app\n");
      await s.trash("Newer");
      other("v1 from the other Mac\n");
      // The first commit fails: nothing of this change is in yet.
      const run = s.history.git.run.bind(s.history.git);
      s.history.git.run = (async (...a: Parameters<typeof run>) => {
        if (a[0][0] === "update-ref" && a[0].includes("refs/heads/main"))
          throw new Error("stopped here");
        return run(...a);
      }) as typeof run;
      await s.history.flushChanges().catch(() => {});
      s.history.git.run = run;
      other("v2 from the other Mac\n");
      await s.history.flushChanges();
      expect(git("show", "main:Newer.md")).toBe("v2 from the other Mac");
    } finally {
      s.close();
    }
  });
});

describe("recent undo for what went to the trash", { timeout: 30000 }, () => {
  // The user's records grew to 456 MB (21 November 2026): every file taken to the trash left a due entry
  // at its .trash/ path, which history never commits (hidden), so the entry never settled, its
  // versions never counted as held, and the 7-day tidy could never let their bytes go.
  it("settles the trash's own paths, so their versions expire after seven days like any other", async () => {
    put("Scan.md", "# Scan\n\nA long clipping.\n");
    const s = await serverLike();
    try {
      await s.trash("Scan");
      await s.history.flushDue();
      expect(s.writer.records.due().filter((d) => d.path.startsWith(".trash/"))).toEqual([]);
    } finally {
      s.close();
    }
    // Eight days on: the tidy lets the trash's versions go, as it does every other held version.
    const later = new VaultWriter(new Vault(vault), cache, { now: () => NOW + 8 * 86_400_000 });
    const history = new VaultHistory(vault, cache, later.records, {
      now: () => NOW + 8 * 86_400_000,
    });
    try {
      expect((await history.open()).state).toBe("ready");
      await history.flushDue();
      const left = later.records.db
        .prepare("select count(*) as n from versions where path like '.trash/%'")
        .get() as { n: number };
      expect(left.n).toBe(0);
    } finally {
      later.close();
    }
  });

  it("settles only what history never holds: a note's open editing session stays due", async () => {
    const s = await serverLike();
    try {
      s.writer.write({
        path: "Draft.md",
        content: "# Draft\n",
        expected: null,
        author: "you",
        reason: "New",
      });
      // An idle beat that the session has not reached: the note's entry waits for its own time.
      await s.history.flushDue({ idleMs: 60_000 });
      expect(s.writer.records.due().map((d) => d.path)).toEqual(["Draft.md"]);
    } finally {
      s.close();
    }
  });

  it("the records file's one rewrite waits for the idle beat with nothing being edited", async () => {
    const s = await serverLike();
    try {
      const r = s.writer.records;
      r.db.pragma("auto_vacuum = NONE");
      r.db.exec("VACUUM");
      let asked = 0;
      const compact = r.compact.bind(r);
      r.compact = (o) => {
        asked++;
        return compact(o);
      };
      s.writer.write({
        path: "Draft.md",
        content: "# Draft\n",
        expected: null,
        author: "you",
        reason: "New",
      });
      await s.history.flushDue({ idleMs: 60_000, compact: true });
      expect(asked).toBe(0);
      await s.history.flushDue();
      expect(asked).toBe(0);
      await s.history.flushDue({ compact: true });
      expect(asked).toBe(1);
      // At most hourly.
      await s.history.flushDue({ compact: true });
      expect(asked).toBe(1);
    } finally {
      s.close();
    }
  });

  it("the one rewrite says in the log what it gave back, and a file too large to rewrite says so once", async () => {
    const logged: string[] = [];
    const s = await serverLike({ log: (m) => logged.push(m) });
    try {
      const r = s.writer.records;
      r.db.pragma("auto_vacuum = NONE");
      r.db.exec("VACUUM");
      r.db.exec("create table filler (x blob)");
      r.db.prepare("insert into filler values (randomblob(4 * 1024 * 1024))").run();
      r.db.exec("drop table filler");
      const compact = r.compact.bind(r);
      r.compact = () => compact({ minFree: 1024 * 1024 });
      await s.history.flushDue({ compact: true });
      expect(
        logged.filter((m) => m.startsWith("The records file gave back its free space: ")),
      ).toHaveLength(1);
      expect(logged.join("\n")).toMatch(/gave back its free space: \d+\.\d MB to \d+\.\d MB\./);
    } finally {
      s.close();
    }
    const told: string[] = [];
    let at = NOW;
    const t = await serverLike({ log: (m) => told.push(m), now: () => at });
    try {
      let asked = 0;
      t.writer.records.compact = () => {
        asked++;
        return "too-large";
      };
      await t.history.flushDue({ compact: true });
      // An hour and more later it is tried again, and says nothing more.
      at += 61 * 60 * 1000;
      await t.history.flushDue({ compact: true });
      expect(asked).toBe(2);
      expect(told.filter((m) => m.includes("reuses that space instead of shrinking"))).toHaveLength(
        1,
      );
    } finally {
      t.close();
    }
  });

  it("a size not measured after the rewrite is left out, and a failing log never stops history (reviews)", async () => {
    const logged: string[] = [];
    const s = await serverLike({ log: (m) => logged.push(m) });
    try {
      const r = s.writer.records;
      r.compact = () => {
        r.compactSizes = { before: 456 * 1024 * 1024, after: null };
        return "done";
      };
      await s.history.flushDue({ compact: true });
      expect(logged).toContain("The records file gave back its free space.");
    } finally {
      s.close();
    }
    const t = await serverLike({
      log: () => {
        throw new Error("the log's disk is full");
      },
    });
    try {
      t.writer.records.compact = () => "done";
      await t.history.flushDue({ compact: true });
      expect(t.history.state.state).toBe("ready");
    } finally {
      t.close();
    }
  });

  it("settling clears an entry and marks its versions together, or neither", async () => {
    put("Scan.md", "# Scan\n\nA long clipping.\n");
    const s = await serverLike();
    try {
      await s.trash("Scan");
      const r = s.writer.records;
      const mark = r.markCheckpointed.bind(r);
      // The Mac stops between clearing the trash's entry and marking its versions.
      r.markCheckpointed = (paths, upto) => {
        if (paths.some((p) => p.startsWith(".trash/"))) throw new Error("the Mac stopped here");
        mark(paths, upto);
      };
      await s.history.flushDue().catch(() => {});
      // Still due, so the next run settles it: never cleared with its versions left unmarked.
      expect(r.due().some((d) => d.path.startsWith(".trash/"))).toBe(true);
      r.markCheckpointed = mark;
      await s.history.flushDue();
      expect(r.due().some((d) => d.path.startsWith(".trash/"))).toBe(false);
    } finally {
      s.close();
    }
  });
});
