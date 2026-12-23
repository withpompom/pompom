// Trash plan step 3: putting back, every case (new names, another folder, chosen files, several
// deletions in one change) and removing from the trash for good (`trash remove`, `trash empty`).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { readPins } from "../files/pins.ts";
import { GROUP_VERSION, readDeletion, trashReader } from "../files/trash.ts";
import { Vault } from "../vault/vault.ts";
import { VaultWriter } from "../write/writer.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

let dir: string;
let vault: string;
let cache: string;
const NOW = Date.UTC(2026, 10, 2, 9, 0);
const CHILD = join(import.meta.dirname, "../write/write-child.ts");

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const read = (path: string) => readFileSync(join(vault, path), "utf8");
const has = (path: string) => existsSync(join(vault, path));
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** Run a command as the CLI (or Pompom's page) does without a server, then let history catch up. */
async function run(
  name: string,
  input: Record<string, unknown>,
  client: "cli" | "browser" = "cli",
): Promise<Record<string, any>> {
  const ctx = new Context({ vault, cacheDir: cache, now: NOW, client });
  try {
    const c = COMMANDS.find((x) => x.name === name);
    if (!c) throw new Error(`no command ${name}`);
    const out = (await c.run(ctx, c.input.parse(input))) as Record<string, any>;
    await ctx.finish();
    return out;
  } finally {
    ctx.close();
  }
}

/** The error a command refuses with, so its code and data can be read. */
async function refusal(p: Promise<unknown>): Promise<any> {
  try {
    await p;
  } catch (error) {
    return error;
  }
  throw new Error("it did not refuse");
}

const ids = async () =>
  ((await run("trash list", {})).deletions as Array<{ id: string; files: number }>).map(
    (d) => d.id,
  );

/** A command run in a child whose writer is killed at a step, as a crash would stop it. */
const crash = (stop: string, command: string, input: Record<string, unknown>) =>
  spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--conditions=source",
      CHILD,
      "command",
      vault,
      cache,
      stop,
      command,
      JSON.stringify(input),
    ],
    { encoding: "utf8", env: { ...process.env, POMPOM_HOME: join(dir, "home") } },
  );

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-putback-"));
  vault = join(dir, "vault");
  cache = join(dir, "cache");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
  await run("history checkpoint", {});
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("a clash when putting back", { timeout: 30000 }, () => {
  it("never replaces the note there now, and offers the next free name", async () => {
    put("Projects/Gripper.md", "# Gripper\n\nthe old one\n");
    const t = await run("note trash", { note: "Projects/Gripper.md" });
    put("Projects/Gripper.md", "# Gripper\n\nthe new one\n");
    const e = await refusal(run("trash restore", { id: t.id }));
    expect(e.code).toBe("refused");
    expect(e.message).toMatch(/exists again/);
    expect(e.data).toEqual({ path: "Projects/Gripper.md", name: "Projects/Gripper 2.md" });
    expect(read("Projects/Gripper.md")).toContain("the new one");
    expect(await ids()).toEqual([t.id]);
  });

  it("puts it back under the next free name, changing the file name only", async () => {
    const old = "# Gripper\n\nthe old one\n";
    put("Projects/Gripper.md", old);
    put("Journal.md", "See [[Projects/Gripper]].\n");
    const t = await run("note trash", { note: "Projects/Gripper.md" });
    put("Projects/Gripper.md", "# Gripper\n\nthe new one\n");
    put("Projects/Gripper 2.md", "taken too\n");
    const r = await run("trash restore", { id: t.id, renameClashes: true });
    expect(r.placed).toEqual([
      { id: t.id, from: "Projects/Gripper.md", to: "Projects/Gripper 3.md" },
    ]);
    // Its words, and so its saved hash, are untouched.
    expect(sha(read("Projects/Gripper 3.md"))).toBe(sha(old));
    expect(read("Projects/Gripper.md")).toContain("the new one");
    // A link by path still goes to the note that took the path: nothing in other notes was rewritten.
    expect(read("Journal.md")).toBe("See [[Projects/Gripper]].\n");
    const links = await run("links", { note: "Projects/Gripper.md", mentions: false });
    expect(links.backlinks.map((b: { from: string }) => b.from)).toEqual(["Journal.md"]);
    expect(await ids()).toEqual([]);
  });

  it("takes a name given for one file, and asks before a daily note leaves its day", async () => {
    put("Plan.md", "plan\n");
    const t = await run("note trash", { note: "Plan.md" });
    put("Plan.md", "new\n");
    const r = await run("trash restore", { id: t.id, as: "Old plan" });
    expect(r.placed[0].to).toBe("Old plan.md");
    expect(read("Old plan.md")).toBe("plan\n");

    put("Daily/2026-11-01.md", "the day\n");
    const d = await run("note trash", { note: "Daily/2026-11-01.md" });
    const e = await refusal(run("trash restore", { id: d.id, as: "Sunday" }));
    expect(e.code).toBe("daily_change");
    expect(has("Daily/Sunday.md")).toBe(false);
    await run("trash restore", { id: d.id, as: "Sunday", daily: "accept" });
    expect(read("Daily/Sunday.md")).toBe("the day\n");
  });

  it("never renames a daily note in a clash, and puts it back in another folder", async () => {
    put("Daily/2026-11-01.md", "the day\n");
    const t = await run("note trash", { note: "Daily/2026-11-01.md" });
    put("Daily/2026-11-01.md", "a new day\n");
    const e = await refusal(run("trash restore", { id: t.id, renameClashes: true }));
    expect(e.code).toBe("refused");
    expect(e.message).toMatch(/day's note/);
    expect(has("Daily/2026-11-01 2.md")).toBe(false);
    await run("trash restore", { id: t.id, to: "Archive", daily: "accept" });
    expect(read("Archive/2026-11-01.md")).toBe("the day\n");
  });

  it("refuses a new name for more than one file", async () => {
    put("A.md", "a\n");
    put("B.md", "b\n");
    const t = await run("note trash", { note: "A.md", also: ["B.md"] });
    const e = await refusal(run("trash restore", { id: t.id, as: "C" }));
    expect(e.code).toBe("usage");
  });
});

describe("names in another spelling", { timeout: 30000 }, () => {
  it("never lets two deletions differing only in letter case take one path", async () => {
    put("Plan.md", "first\n");
    const a = await run("note trash", { note: "Plan.md" });
    put("plan.md", "second\n");
    const b = await run("note trash", { note: "plan.md" });
    expect((await refusal(run("trash restore", { id: a.id, also: [b.id] }))).code).toBe("refused");
    const r = await run("trash restore", { id: a.id, also: [b.id], renameClashes: true });
    expect(r.placed.map((p: { to: string }) => p.to)).toEqual(["Plan.md", "plan 2.md"]);
    expect(read("Plan.md")).toBe("first\n");
    expect(read("plan 2.md")).toBe("second\n");
  });

  it("counts a file there in another Unicode form as taken", async () => {
    put("Café.md".normalize("NFC"), "old\n");
    const t = await run("note trash", { note: "Café.md".normalize("NFC") });
    put("Café.md".normalize("NFD"), "new\n");
    expect((await refusal(run("trash restore", { id: t.id }))).code).toBe("refused");
    expect(readFileSync(join(vault, "Café.md".normalize("NFD")), "utf8")).toBe("new\n");
  });

  it("never names a file that is not a note as one", async () => {
    put("diagram.png", "PNG");
    const t = await run("note trash", { note: "diagram.png" });
    expect((await refusal(run("trash restore", { id: t.id, as: "diagram.md" }))).code).toBe(
      "usage",
    );
    await run("trash restore", { id: t.id, as: "drawing.png" });
    expect(read("drawing.png")).toBe("PNG");
  });
});

describe("a folder's trash and history", { timeout: 30000 }, () => {
  it("checkpoints the folder first, and a preview checkpoints nothing", async () => {
    const commits = () =>
      spawnSync("git", ["rev-list", "--all", "--count"], {
        cwd: vault,
        encoding: "utf8",
      }).stdout.trim();
    put("Folder/B.md", "b\n");
    const before = commits();
    const c = new Context({ vault, cacheDir: cache, now: NOW });
    try {
      const cmd = COMMANDS.find((x) => x.name === "folder trash");
      await cmd?.run(c, cmd.input.parse({ folder: "Folder", preview: true }));
    } finally {
      c.close();
    }
    expect(commits()).toBe(before);
    const f = await run("folder trash", { folder: "Folder" });
    // History held the file just written, so removing it names nothing that cannot come back.
    expect((await run("trash remove", { id: f.id, preview: true })).notHeld).toEqual([]);
  });
});

/** A folder deletion written straight into the trash, as one too large to make quickly would be. */
function bigDeletion(id: string, folder: string, files: Record<string, string>, priv = false) {
  const entries = Object.entries(files).map(([name, text]) => {
    put(`.trash/${id}/files/${folder}/${name}`, text);
    return { path: `${folder}/${name}`, hash: sha(text), private: priv };
  });
  put(
    `.trash/${id}/manifest.yaml`,
    stringify({
      version: GROUP_VERSION,
      path: folder,
      deletedAt: NOW - 864e5,
      private: priv,
      author: "you",
      attachments: "judged",
      entries,
    }),
  );
}

const notes = (n: number, prefix = "N") =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`${prefix}${i}.md`, `${i}\n`]));

/** A command run without letting history catch up after: these tests are about the trash alone. */
async function quick(
  name: string,
  input: Record<string, unknown>,
  client: "cli" | "browser" = "cli",
): Promise<Record<string, any>> {
  const ctx = new Context({ vault, cacheDir: cache, now: NOW, client });
  try {
    const c = COMMANDS.find((x) => x.name === name);
    if (!c) throw new Error(`no command ${name}`);
    return (await c.run(ctx, c.input.parse(input))) as Record<string, any>;
  } finally {
    ctx.close();
  }
}

const quickIds = async () =>
  ((await quick("trash list", {})).deletions as Array<{ id: string }>).map((d) => d.id);

// Thousands of files: slow when the whole suite shares the Mac.
describe("the limits of one change", { timeout: 180000 }, () => {
  it("puts back whole a folder of 2,000 notes and a picture, as folder trash allows", async () => {
    bigDeletion("20261101-090000-aaaa", "Private/Big", { ...notes(2000), "pic.png": "png" }, true);
    // Within one change: it goes on to the next question (putting 2,001 files back takes long, so
    // the test stops at the question about taking them out of Private; going in asks nothing).
    const e = await refusal(
      quick("trash restore", { id: "20261101-090000-aaaa", to: "Elsewhere" }, "browser"),
    );
    expect(e.code).toBe("privacy_change");
  });

  it("always puts back one deletion, even a single file over 500 MB", async () => {
    const id = "20261101-090000-cccc";
    const size = 501 * 1024 * 1024;
    mkdirSync(join(vault, ".trash", id, "files", "Private"), { recursive: true });
    // A sparse file: 501 MB long, nothing written.
    const at = join(vault, ".trash", id, "files", "Private", "Video.mp4");
    writeFileSync(at, "");
    truncateSync(at, size);
    const hash = createHash("sha256").update(Buffer.alloc(size)).digest("hex");
    put(
      `.trash/${id}/manifest.yaml`,
      `path: Private/Video.mp4\nhash: ${hash}\ndeletedAt: ${NOW - 864e5}\nprivate: true\nauthor: you\n`,
    );
    // Within what may come back: it goes on to the next question (out of Private).
    const e = await refusal(quick("trash restore", { id, to: "Elsewhere" }, "browser"));
    expect(e.code).toBe("privacy_change");
  });

  it("still refuses to put back more than 2,000 notes of several deletions at once", async () => {
    bigDeletion("20261101-090000-aaaa", "Big", notes(2000));
    bigDeletion("20261101-090000-bbbb", "More", notes(1));
    const e = await refusal(
      quick("trash restore", { id: "20261101-090000-aaaa", also: ["20261101-090000-bbbb"] }),
    );
    expect(e.code).toBe("refused");
    expect(e.message).toContain("2,001 notes");
    expect(has("Big")).toBe(false);
  });

  it("refuses to empty more than one change may hold, removing nothing, never in parts", async () => {
    bigDeletion("20261101-090000-aaaa", "One", notes(1));
    bigDeletion("20261101-090000-bbbb", "Two", notes(2000));
    const e = await refusal(quick("trash empty", { preview: true }));
    expect(e.code).toBe("refused");
    expect(e.message).toContain("nothing is removed");
    expect(await quickIds()).toHaveLength(2);
    // One deletion always goes whole, as it came.
    const one = await quick("trash remove", { id: "20261101-090000-aaaa", preview: true });
    const r = await quick("trash remove", { id: "20261101-090000-aaaa", confirm: one.token });
    expect(r.changes).toHaveLength(1);
    expect(await quickIds()).toEqual(["20261101-090000-bbbb"]);
  });
});

describe("what a removal was asked about", { timeout: 30000 }, () => {
  it("never removes a saved copy that changed while history was asked", async () => {
    put("A.md", "a\n");
    const a = await run("note trash", { note: "A.md" });
    const look = await run("trash remove", { id: a.id, preview: true }, "browser");
    const ctx = new Context({ vault, cacheDir: cache, now: NOW, client: "browser" });
    try {
      const h = ctx.history();
      const ask = h.trashHeld.bind(h);
      // A sync replaces the saved copy while history is being asked.
      h.trashHeld = async (...args: Parameters<typeof ask>) => {
        put(`.trash/${a.id}/files/A.md`, "theirs\n");
        return ask(...args);
      };
      const c = COMMANDS.find((x) => x.name === "trash remove");
      const e = await refusal(
        (async () => c?.run(ctx, c.input.parse({ id: a.id, confirm: look.token })))(),
      );
      expect(e.code).toBe("conflict");
    } finally {
      ctx.close();
    }
    expect(readFileSync(join(vault, ".trash", a.id, "files", "A.md"), "utf8")).toBe("theirs\n");
    expect(await ids()).toEqual([a.id]);
  });
});

describe("the private tags changing while putting back", { timeout: 30000 }, () => {
  it("stops the change and undoes what it did, so no private note comes back public", async () => {
    put("One.md", "---\ntags: [health]\n---\n\none\n");
    put("Two.md", "---\ntags: [health]\n---\n\ntwo\n");
    const a = await run("note trash", { note: "One.md" });
    const b = await run("note trash", { note: "Two.md" });
    const writer = new VaultWriter(new Vault(vault), cache, {
      at: (step) => {
        // A sync takes the private tag away after the first note is back.
        if (step === "op-0-done") put("pompom.yaml", "version: 1\n");
      },
    });
    const ctx = new Context({ vault, cacheDir: cache, now: NOW, client: "browser", writer });
    try {
      const c = COMMANDS.find((x) => x.name === "trash restore");
      const e = await refusal(
        (async () => c?.run(ctx, c.input.parse({ id: a.id, also: [b.id] })))(),
      );
      expect(e.code).toBe("conflict");
    } finally {
      ctx.close();
      writer.close();
    }
    expect(has("One.md")).toBe(false);
    expect(has("Two.md")).toBe(false);
    expect((await ids()).sort()).toEqual([a.id, b.id].sort());
  });
});

describe("a folder's pin when its files come back renamed", { timeout: 30000 }, () => {
  it("goes back with the folder, though every file in it took a new name", async () => {
    put("Projects/Plan.md", "plan\n");
    await run("pin add", { path: "Projects" });
    const t = await run("folder trash", { folder: "Projects" });
    put("Projects/Plan.md", "new\n");
    const r = await run("trash restore", { id: t.id, renameClashes: true });
    expect(r.placed.map((p: { to: string }) => p.to)).toEqual(["Projects/Plan 2.md"]);
    expect(readPins(new Vault(vault)).public).toEqual(["Projects"]);
  });

  it("goes with the folder to another place, renamed files and all", async () => {
    put("Projects/Plan.md", "plan\n");
    await run("pin add", { path: "Projects" });
    const t = await run("folder trash", { folder: "Projects" });
    put("Archive/Projects/Plan.md", "new\n");
    await run("trash restore", { id: t.id, to: "Archive", renameClashes: true });
    expect(readPins(new Vault(vault)).public).toEqual(["Archive/Projects"]);
  });
});

describe("putting back in another folder", { timeout: 30000 }, () => {
  it("keeps a folder's name and shape, makes the folder, and moves its pin along", async () => {
    put("Projects/Robot.md", "robot\n");
    put("Projects/Sub/Deep.md", "deep\n");
    await run("pin add", { path: "Projects" });
    const t = await run("folder trash", { folder: "Projects" });
    const r = await run("trash restore", { id: t.id, to: "Archive/Old" });
    expect(r.placed.map((p: { to: string }) => p.to).sort()).toEqual([
      "Archive/Old/Projects/Robot.md",
      "Archive/Old/Projects/Sub/Deep.md",
    ]);
    expect(r.made).toEqual(["Archive/Old/Projects/Sub"]);
    expect(has("Projects")).toBe(false);
    expect(readPins(new Vault(vault)).public).toEqual(["Archive/Old/Projects"]);
  });

  it("puts a public note back into Private at once, saying it is private there (23 November 2026)", async () => {
    put("Open.md", "open\n");
    const t = await run("note trash", { note: "Open.md" });
    const r = await run("trash restore", { id: t.id, to: "Private" }, "browser");
    expect(r.madePrivate).toBe(1);
    expect(r.privateThere).toBe(1);
    expect(read("Private/Open.md")).toBe("open\n");
  });

  it("says how many notes put back are private there, apart from how many it made private (Codex, 4 December 2026)", async () => {
    put("Private/Plan.md", "plan\n");
    put("Notes/Health.md", "---\ntags: [health]\n---\nwell\n");
    put("Notes/Open.md", "open\n");
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    for (const [note, there] of [
      ["Private/Plan.md", 1],
      ["Notes/Health.md", 1],
      ["Notes/Open.md", 0],
    ] as const) {
      const t = await run("note trash", { note });
      const r = await run("trash restore", { id: t.id }, "browser");
      expect(r.madePrivate, note).toBeUndefined();
      expect(r.privateThere ?? 0, note).toBe(there);
    }
  });

  it("asks before a private note leaves Private, and not when put back where it was", async () => {
    put("Private/Diary.md", "dear diary\n");
    const t = await run("note trash", { note: "Private/Diary.md" });
    const e = await refusal(run("trash restore", { id: t.id, to: "Notes" }, "browser"));
    expect(e.code).toBe("privacy_change");
    expect(e.data.becomes).toBe("public");
    // The token is bound to where it goes: it does not open another folder.
    const other = await refusal(
      run(
        "trash restore",
        { id: t.id, to: "Elsewhere", privacy: "accept", confirm: e.data.token },
        "browser",
      ),
    );
    expect(other.code).toBe("privacy_change");
    await run("trash restore", { id: t.id }, "browser");
    expect(read("Private/Diary.md")).toBe("dear diary\n");
  });

  it("refuses the trash and hidden folders as places to put back in", async () => {
    put("A.md", "a\n");
    const t = await run("note trash", { note: "A.md" });
    for (const to of [".trash", ".git/x", "../out"])
      await expect(run("trash restore", { id: t.id, to })).rejects.toThrow();
    expect(await ids()).toEqual([t.id]);
  });
});

describe("chosen files and several deletions", { timeout: 30000 }, () => {
  it("puts back chosen files of a folder, leaving the record right for the rest", async () => {
    put("Projects/A.md", "a\n");
    put("Projects/B.md", "b\n");
    put("Projects/C.md", "c\n");
    const t = await run("folder trash", { folder: "Projects" });
    await run("trash restore", { id: t.id, paths: ["Projects/A.md", "projects/b.md"] });
    expect(read("Projects/A.md")).toBe("a\n");
    expect(read("Projects/B.md")).toBe("b\n");
    const left = readDeletion(trashReader(vault), t.id);
    expect(left?.entries?.map((e) => e.path)).toEqual(["Projects/C.md"]);
    await run("trash restore", { id: t.id });
    expect(read("Projects/C.md")).toBe("c\n");
    expect(await ids()).toEqual([]);
  });

  it("puts several deletions back in one change, undone by one undo", async () => {
    put("A.md", "a\n");
    put("B.md", "b\n");
    put("Folder/C.md", "c\n");
    const a = await run("note trash", { note: "A.md" });
    const b = await run("note trash", { note: "B.md" });
    const c = await run("folder trash", { folder: "Folder" });
    const r = await run("trash restore", { id: a.id, also: [b.id, c.id] });
    expect(r.placed).toHaveLength(3);
    expect(["A.md", "B.md", "Folder/C.md"].every(has)).toBe(true);
    expect(await ids()).toEqual([]);
    await run("change undo", { id: r.change });
    expect(["A.md", "B.md", "Folder/C.md"].some(has)).toBe(false);
    expect((await ids()).sort()).toEqual([a.id, b.id, c.id].sort());
  });

  it("gives two deletions of one path different names, never one over the other", async () => {
    put("Plan.md", "first\n");
    const a = await run("note trash", { note: "Plan.md" });
    put("Plan.md", "second\n");
    const b = await run("note trash", { note: "Plan.md" });
    const e = await refusal(run("trash restore", { id: a.id, also: [b.id] }));
    expect(e.code).toBe("refused");
    expect(has("Plan.md")).toBe(false);
    const r = await run("trash restore", { id: a.id, also: [b.id], renameClashes: true });
    expect(r.placed.map((p: { to: string }) => p.to)).toEqual(["Plan.md", "Plan 2.md"]);
    expect(read("Plan.md")).toBe("first\n");
    expect(read("Plan 2.md")).toBe("second\n");
  });

  it("asks about privacy once for several deletions, and refuses after the tags change", async () => {
    put("One.md", "---\ntags: [health]\n---\n\none\n");
    put("Two.md", "---\ntags: [health]\n---\n\ntwo\n");
    const a = await run("note trash", { note: "One.md" });
    const b = await run("note trash", { note: "Two.md" });
    put("pompom.yaml", "version: 1\n");
    const e = await refusal(run("trash restore", { id: a.id, also: [b.id] }, "browser"));
    expect(e.code).toBe("privacy_change");
    expect(e.message).toMatch(/2 private notes/);
    // The tags change between the question and the answer: the answer no longer holds.
    put("pompom.yaml", "version: 1\nprivate_tags: [other]\n");
    const late = await refusal(
      run(
        "trash restore",
        { id: a.id, also: [b.id], privacy: "accept", confirm: e.data.token },
        "browser",
      ),
    );
    expect(late.code).toBe("privacy_change");
    expect(has("One.md")).toBe(false);
    const again = await refusal(run("trash restore", { id: a.id, also: [b.id] }, "browser"));
    await run(
      "trash restore",
      { id: a.id, also: [b.id], privacy: "accept", confirm: again.data.token },
      "browser",
    );
    expect(has("One.md") && has("Two.md")).toBe(true);
  });

  it("refuses an id named twice, or a file named with several deletions", async () => {
    put("A.md", "a\n");
    const a = await run("note trash", { note: "A.md" });
    expect((await refusal(run("trash restore", { id: a.id, also: [a.id] }))).code).toBe("usage");
    expect(
      (await refusal(run("trash restore", { id: a.id, also: ["x"], path: "A.md" }))).code,
    ).toBe("usage");
  });
});

describe("a crash while putting back", { timeout: 60000 }, () => {
  it("is finished whole at the next start", async () => {
    put("A.md", "a\n");
    put("B.md", "b\n");
    const a = await run("note trash", { note: "A.md" });
    put("B.md", "b\n");
    const b = await run("note trash", { note: "B.md" });
    put("A.md", "taken\n");
    const r = crash("op-1-done", "trash restore", {
      id: a.id,
      also: [b.id],
      renameClashes: true,
    });
    expect(r.stdout).not.toContain("done");
    expect(r.status).not.toBe(0);
    const w = new VaultWriter(new Vault(vault), cache, { hold: true });
    expect(w.needsYou()).toEqual([]);
    w.close();
    expect(read("A 2.md")).toBe("a\n");
    expect(read("B.md")).toBe("b\n");
    expect(read("A.md")).toBe("taken\n");
    expect(await ids()).toEqual([]);
  });

  it("is set aside when the private tags changed between the question and the moves", async () => {
    put("One.md", "---\ntags: [health]\n---\n\none\n");
    put("Two.md", "two\n");
    const a = await run("note trash", { note: "One.md" });
    const b = await run("note trash", { note: "Two.md" });
    put("pompom.yaml", "version: 1\n");
    const e = await refusal(run("trash restore", { id: a.id, also: [b.id] }, "browser"));
    crash("op-0-done", "trash restore", {
      id: a.id,
      also: [b.id],
      privacy: "accept",
      confirm: e.data.token,
    });
    put("pompom.yaml", "version: 1\nprivate_tags: [other]\n");
    const w = new VaultWriter(new Vault(vault), cache, { hold: true });
    expect(w.needsYou()).toHaveLength(1);
    w.close();
  });
});

describe("removing from the trash for good", { timeout: 30000 }, () => {
  it("says what it removes, then removes it with the token, undone by one undo", async () => {
    put("A.md", "a\n");
    put("Folder/B.md", "b\n");
    put("Folder/C.md", "c\n");
    const a = await run("note trash", { note: "A.md" });
    const f = await run("folder trash", { folder: "Folder" });
    const look = await run("trash remove", { id: a.id, also: [f.id], preview: true }, "browser");
    expect(look).toMatchObject({ preview: true, deletions: 2, files: 3, notes: 3, notHeld: [] });
    expect(await ids()).toHaveLength(2);
    // Pompom's page always asks first.
    const e = await refusal(run("trash remove", { id: a.id, also: [f.id] }, "browser"));
    expect(e.code).toBe("refused");
    expect(e.data.token).toBe(look.token);
    const r = await run("trash remove", { id: a.id, also: [f.id], confirm: look.token }, "browser");
    expect(r.changes).toHaveLength(1);
    expect(await ids()).toEqual([]);
    expect(existsSync(join(vault, ".trash", a.id))).toBe(false);
    await run("change undo", { id: r.changes[0] });
    expect((await ids()).sort()).toEqual([a.id, f.id].sort());
    await run("trash restore", { id: f.id });
    expect(read("Folder/C.md")).toBe("c\n");
  });

  it("removes one file of a folder, the record listing the rest", async () => {
    put("Folder/B.md", "b\n");
    put("Folder/C.md", "c\n");
    const f = await run("folder trash", { folder: "Folder" });
    const look = await run("trash remove", { id: f.id, path: "Folder/B.md", preview: true });
    await run("trash remove", { id: f.id, path: "Folder/B.md", confirm: look.token });
    expect(readDeletion(trashReader(vault), f.id)?.entries?.map((e) => e.path)).toEqual([
      "Folder/C.md",
    ]);
    expect(existsSync(join(vault, ".trash", f.id, "files", "Folder", "B.md"))).toBe(false);
  });

  it("names what history does not hold, and the terminal asks first too", async () => {
    // A deletion from before Pompom marked its trash commits: history cannot be relied on for it.
    const id = "20261001-090000-abcd";
    put(`.trash/${id}/files/Old.md`, "old\n");
    put(
      `.trash/${id}/manifest.yaml`,
      `path: Old.md\nhash: ${sha("old\n")}\ndeletedAt: ${NOW - 30 * 864e5}\nprivate: false\nauthor: you\n`,
    );
    const look = await run("trash remove", { id, preview: true });
    expect(look.notHeld).toEqual([{ id, path: "Old.md" }]);
    const e = await refusal(run("trash remove", { id }));
    expect(e.code).toBe("refused");
    expect(e.message).not.toContain("Old");
    expect(await ids()).toEqual([id]);
    await run("trash remove", { id, confirm: e.data.token });
    expect(await ids()).toEqual([]);
  });

  it("refuses a token once the trash changed", async () => {
    put("A.md", "a\n");
    put("B.md", "b\n");
    const look0 = await run("trash empty", { preview: true });
    expect(look0.deletions).toBe(0);
    await run("note trash", { note: "A.md" });
    const look = await run("trash empty", { preview: true }, "browser");
    await run("note trash", { note: "B.md" });
    const e = await refusal(run("trash empty", { confirm: look.token }, "browser"));
    expect(e.code).toBe("conflict");
    expect(await ids()).toHaveLength(2);
  });

  it("empties the whole trash in one change, undone by one undo", async () => {
    put("A.md", "a\n");
    put("Folder/B.md", "b\n");
    await run("note trash", { note: "A.md" });
    await run("folder trash", { folder: "Folder" });
    // The terminal is asked first too, even when history holds everything.
    const e = await refusal(run("trash empty", {}));
    expect(e.code).toBe("refused");
    expect(await ids()).toHaveLength(2);
    const r = await run("trash empty", { confirm: e.data.token });
    expect(r).toMatchObject({ deletions: 2, files: 2, changes: [expect.any(Number)] });
    expect(await ids()).toEqual([]);
    expect(readdirSync(join(vault, ".trash")).filter((n) => !n.startsWith("."))).toEqual([]);
    await run("change undo", { id: r.changes[0] });
    expect(await ids()).toHaveLength(2);
  });
});
