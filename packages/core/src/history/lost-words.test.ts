// Hunt W, lost words (docs/hunts-plan.md): a save of Pompom's that another app wrote over, and
// that Pompom then changed again before any checkpoint was made. History's own tests end each
// such story with a checkpoint straight after the other app's change; here Pompom's next change
// comes first, as it does when a sync lands between two saves, and every version must still be
// in the note's history or its recent saves.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import { VaultWriter } from "../write/writer.ts";
import { VaultHistory } from "./history.ts";

let dir: string;
let root: string;
let cache: string;
let writer: VaultWriter;
let history: VaultHistory;
let clock: number;
const hash = (s: string) => sha256(Buffer.from(s));
const NOTE = "Note.md";
const START = "# Note\n\nStart.\n";
const MINE = "# Note\n\nStart. Words of mine, saved by Pompom.\n";
const THEIRS = "# Note\n\nThe other computer's version.\n";
const NEXT = "# Note\n\nThe other computer's version. And more of mine.\n";

/** Another app's save, as a sync tool makes it: a whole new file renamed over the old one. */
function anotherApp(path: string, text: string) {
  const tmp = join(dir, "from-sync.md");
  writeFileSync(tmp, text);
  renameSync(tmp, join(root, path));
}

/** Whether a version can be had back: in a checkpoint of history, or in the path's recent saves. */
function kept(text: string, paths: string[] = [NOTE]): { history: boolean; recent: boolean } {
  const log = spawnSync("git", ["log", "-p", "--all", "--full-history"], {
    cwd: root,
    encoding: "utf8",
  }).stdout;
  // The words that are this version's alone, on a line history's diff would show.
  const line = text.trimEnd().split("\n").at(-1) as string;
  return {
    history: log.includes(line),
    recent: paths.some((p) => writer.records.versions(p).some((v) => v.hash === hash(text))),
  };
}
const had = (text: string, paths?: string[]) => {
  const k = kept(text, paths);
  return k.history || k.recent;
};

const mine = (content: string, expected: string | null, path = NOTE) =>
  writer.write({ path, content, expected, author: "you", reason: "Edited" });

beforeEach(async () => {
  clock = Date.UTC(2026, 10, 14, 9);
  dir = mkdtempSync(join(tmpdir(), "pompom-lost-words-"));
  root = join(dir, "vault");
  cache = join(dir, "cache");
  mkdirSync(root);
  writeFileSync(join(root, "pompom.yaml"), "pompom: 1\n");
  writeFileSync(join(root, NOTE), START);
  writer = new VaultWriter(new Vault(root), cache, { now: () => clock });
  history = new VaultHistory(root, cache, writer.records, { now: () => clock });
  expect((await history.open()).state).toBe("ready");
  await history.catchUp();
});

afterEach(() => {
  writer.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("a save another app wrote over, changed again by Pompom before a checkpoint", () => {
  it("is kept when Pompom saves over the other app's version", async () => {
    mine(MINE, hash(START));
    anotherApp(NOTE, THEIRS);
    // Read again, as the editor takes the other version in when nothing is unsaved, then saved.
    mine(NEXT, hash(THEIRS));
    await history.flushDue();
    expect({ mine: had(MINE), theirs: had(THEIRS), next: had(NEXT) }).toEqual({
      mine: true,
      theirs: true,
      next: true,
    });
  });

  it("is kept when the same bytes were also an ordinary save earlier, which expires (Codex)", async () => {
    const W = "# Note\n\nWords saved twice, first and third.\n";
    const V = "# Note\n\nWords saved between.\n";
    mine(W, hash(START));
    mine(V, hash(W));
    mine(W, hash(V));
    anotherApp(NOTE, THEIRS);
    mine(NEXT, hash(THEIRS));
    await history.flushDue();
    writer.records.prune(clock + 30 * 24 * 3600 * 1000);
    expect(had(W)).toBe(true);
  });

  it("a version kept for a note that went is as private as its last record says, or unknown with none (Codex)", () => {
    const keep = (path: string) =>
      writer.records.keepVersion(path, Buffer.from("# Gone\n\nNo tag line now.\n"), {
        author: "you",
        reason: "Typed but not saved",
        at: clock,
        gone: true,
      });
    const privacyOf = (path: string, id: number) =>
      writer.records.versions(path).find((v) => v.id === id)?.privacy;
    expect(privacyOf("Never seen.md", keep("Never seen.md"))).toBe("unknown");
    // A save recorded as private (its tag line since taken out), its session's record gone with a
    // checkpoint: the newest recent save still speaks for it.
    writer.records.db
      .prepare(
        "insert into versions (path, hash, at, author, reason, privacy, checkpointed) values (?, ?, ?, ?, ?, ?, 1)",
      )
      .run(
        "Secret.md",
        writer.records.putBlob(Buffer.from("# Secret\n")),
        clock,
        "you",
        "Edited",
        "private",
      );
    expect(privacyOf("Secret.md", keep("Secret.md"))).toBe("private");
    // Made private, checkpointed (the session's record gone), then gone: the newest recent save is
    // of the public text before, so it cannot speak for it; kept as unknown, never public.
    mine("# Plan\n\nPublic words.\n", null, "Plan.md");
    mine(
      "# Plan\n\nWords made private by a tag line.\n",
      hash("# Plan\n\nPublic words.\n"),
      "Plan.md",
    );
    writer.records.db.prepare("delete from due where path = ?").run("Plan.md");
    expect(privacyOf("Plan.md", keep("Plan.md"))).not.toBe("public");
  });

  it("is kept past the seven days recent saves last, since no checkpoint holds it", async () => {
    mine(MINE, hash(START));
    anotherApp(NOTE, THEIRS);
    mine(NEXT, hash(THEIRS));
    await history.flushDue();
    writer.records.prune(clock + 30 * 24 * 3600 * 1000);
    expect(had(MINE)).toBe(true);
  });

  it("is kept when the checkpoint comes from the watcher instead of the session's end", async () => {
    mine(MINE, hash(START));
    anotherApp(NOTE, THEIRS);
    mine(NEXT, hash(THEIRS));
    await history.outside([NOTE]);
    await history.flushDue();
    expect(had(MINE)).toBe(true);
  });

  it("is kept when Pompom removes the other app's version", async () => {
    mine(MINE, hash(START));
    anotherApp(NOTE, THEIRS);
    writer.remove({ path: NOTE, expected: hash(THEIRS), author: "you", reason: "Removed" });
    await history.flushDue();
    expect({ mine: had(MINE), theirs: had(THEIRS) }).toEqual({ mine: true, theirs: true });
  });

  it("is kept when the other app took the note away and Pompom makes it anew", async () => {
    mine(MINE, hash(START));
    rmSync(join(root, NOTE));
    mine(NEXT, null);
    await history.flushDue();
    expect(had(MINE)).toBe(true);
  });

  it("is kept when Pompom moves the other app's version to a new name", async () => {
    mine(MINE, hash(START));
    anotherApp(NOTE, THEIRS);
    writer.change({
      kind: "move",
      author: "you",
      reason: "Renamed",
      ops: [{ op: "move", from: NOTE, to: "Renamed.md", expected: hash(THEIRS) }],
    });
    await history.flushChanges();
    await history.flushDue();
    expect({
      mine: had(MINE, [NOTE, "Renamed.md"]),
      theirs: had(THEIRS, [NOTE, "Renamed.md"]),
    }).toEqual({ mine: true, theirs: true });
  });

  it("is kept when the next change is one across several files", async () => {
    writeFileSync(join(root, "Other.md"), "Other.\n");
    mine(MINE, hash(START));
    anotherApp(NOTE, THEIRS);
    writer.change({
      kind: "edit",
      author: "you",
      reason: "Edited two notes",
      ops: [
        { op: "write", path: NOTE, content: NEXT, expected: hash(THEIRS) },
        { op: "write", path: "Other.md", content: "Other, changed.\n", expected: hash("Other.\n") },
      ],
    });
    await history.flushChanges();
    await history.flushDue();
    expect({ mine: had(MINE), theirs: had(THEIRS) }).toEqual({ mine: true, theirs: true });
  });

  it("is kept through several rounds of the same, each version once", async () => {
    let on = START;
    const all: string[] = [];
    for (let i = 0; i < 5; i++) {
      const m = `# Note\n\nMine, round ${i}.\n`;
      const t = `# Note\n\nTheirs, round ${i}.\n`;
      mine(m, hash(on));
      anotherApp(NOTE, t);
      all.push(m, t);
      on = t;
    }
    mine(NEXT, hash(on));
    await history.flushDue();
    expect(all.filter((t) => !had(t))).toEqual([]);
    // Nothing is kept twice: one recent save for each version there ever was.
    const rows = writer.records.versions(NOTE).map((v) => v.hash);
    expect(rows.length).toBe(new Set(rows).size);
  });
});

// With no server running, each command of the terminal ends with a checkpoint of its own, so the
// first save is in history before the other app's version arrives: sound before the fix too. The
// loss needs a session left waiting for its checkpoint, as the server leaves the editor's saves.
describe("the same, through the terminal's commands with no server running", () => {
  /** Run a command as the terminal does with no server: its own writer and history, then closed. */
  async function run(name: string, input: Record<string, unknown>) {
    const ctx = new Context({ vault: root, cacheDir: cache, now: clock });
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
  beforeEach(() => writer.close());
  afterEach(() => {
    // The suite's own writer is opened again for its clean-up.
    writer = new VaultWriter(new Vault(root), cache, { now: () => clock });
  });
  const log = () =>
    spawnSync("git", ["log", "-p", "--all", "--full-history"], { cwd: root, encoding: "utf8" })
      .stdout;
  const recentTexts = async (path: string) => {
    const list = (await run("history list", { note: path })) as { versions: { id: number }[] };
    const out: string[] = [];
    for (const v of list.versions)
      out.push(((await run("history show", { id: v.id })) as { text: string | null }).text ?? "");
    return out;
  };

  it("note write, another app, note append: the first save can be had back", async () => {
    await run("note write", { note: NOTE, text: MINE, expected: hash(START) });
    anotherApp(NOTE, THEIRS);
    await run("note append", { note: NOTE, text: "And more of mine." });
    const kept = await recentTexts(NOTE);
    expect({
      mine: kept.includes(MINE) || log().includes("Words of mine"),
      theirs: kept.includes(THEIRS),
    }).toEqual({
      mine: true,
      theirs: true,
    });
  });

  it("words a save could not write are no step of the note's history (Codex, 9 December 2026)", async () => {
    await run("note write", { note: NOTE, text: MINE, expected: hash(START) });
    // A later save the disk refused: its words are kept in recent changes, never on disk.
    const w = new VaultWriter(new Vault(root), cache, { now: () => clock });
    try {
      w.records.keepVersion(NOTE, Buffer.from(`${MINE}\nA paragraph the disk refused.\n`), {
        author: "you",
        reason: "Not saved: the disk refused the write (EIO)",
        at: clock,
      });
    } finally {
      w.close();
    }
    // Without the fix it showed as a step that deleted "a paragraph", offered to put back.
    const bursts = (await run("history bursts", { note: NOTE })) as { bursts: unknown[] };
    expect(bursts.bursts).toEqual([]);
    // Still there to put back, in recent changes.
    expect(await recentTexts(NOTE)).toContain(`${MINE}\nA paragraph the disk refused.\n`);
  });

  it("note write, another app, note trash: history holds the first save, then the other app's, and the note comes back as the other app left it", async () => {
    await run("note write", { note: NOTE, text: MINE, expected: hash(START) });
    anotherApp(NOTE, THEIRS);
    const trashed = (await run("note trash", { note: NOTE })) as { id: string };
    expect(log()).toContain("Words of mine, saved by Pompom.");
    expect(log()).toContain("The other computer's version.");
    await run("trash restore", { id: trashed.id });
    expect(readFileSync(join(root, NOTE), "utf8")).toBe(THEIRS);
  });
});

describe("what stays as it was", () => {
  it("saves in a row with no other app between them keep one recent save each, as before", async () => {
    mine(MINE, hash(START));
    mine(NEXT, hash(MINE));
    mine(THEIRS, hash(NEXT));
    expect(writer.records.versions(NOTE).map((v) => v.hash)).toEqual([
      hash(NEXT),
      hash(MINE),
      hash(START),
    ]);
    expect(writer.records.versions(NOTE).map((v) => v.author)).toEqual(["you", "you", "you"]);
  });

  it("a save already taken into history by the watcher's checkpoint is not kept again", async () => {
    mine(MINE, hash(START));
    anotherApp(NOTE, THEIRS);
    await history.outside([NOTE]);
    mine(NEXT, hash(THEIRS));
    await history.flushDue();
    expect(kept(MINE).history).toBe(true);
    expect(writer.records.versions(NOTE).filter((v) => v.hash === hash(MINE))).toEqual([]);
  });
});
