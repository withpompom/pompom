// Failure cases found in review: each test reproduces a reported input.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterAll, describe, expect, test, vi } from "vitest";
import { parseNote } from "../markdown/parse.ts";
import { PathError } from "../vault/paths.ts";
import { Vault } from "../vault/vault.ts";
import { search } from "./search.ts";
import { SearchIndex } from "./store.ts";

const temps: string[] = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "pompom-robust-"));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps) {
    try {
      chmodSync(d, 0o755);
    } catch {}
    rmSync(d, { recursive: true, force: true });
  }
});

function vaultWith(files: Record<string, string>) {
  const root = temp();
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(join(root, p, ".."), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  const index = new SearchIndex(new Vault(root), join(temp(), "cache"));
  return { root, index };
}
const linkStatus = (index: SearchIndex, raw: string) =>
  index.db.prepare("select status, dest from links where raw = ?").get(raw) as
    | { status: string; dest: string | null }
    | undefined;

describe("a deeply quoted line", () => {
  const source = `Intro\n\n${"> ".repeat(2_000)}kingfisher`;

  // A timer on the event loop cannot interrupt a synchronous parse. Before the fix this never ended,
  // so the limit is set for a busy computer.
  test("reads the quoted paragraph in time", () => {
    const read = () => parseNote("Thread.md", source);
    const note: ReturnType<typeof read> = runInNewContext("read()", { read }, { timeout: 10_000 });
    expect(note.propertyError).toBeUndefined();
    expect(note.paragraphs.at(-1)?.text).toBe("kingfisher");
  }, 30_000);

  test("indexes the quoted paragraph in time", () => {
    const { index } = vaultWith({ "Thread.md": source });
    try {
      const sync = () => index.sync();
      const result: ReturnType<typeof sync> = runInNewContext(
        "sync()",
        { sync },
        { timeout: 10_000 },
      );
      expect(result.failed).toEqual([]);
      expect(search(index, "kingfisher")[0]?.path).toBe("Thread.md");
    } finally {
      index.db.close();
    }
  }, 30_000);
});

test("a folder swapped for a link to outside the vault is refused", () => {
  const outside = temp();
  writeFileSync(join(outside, "note.md"), "secret");
  const root = temp();
  symlinkSync(outside, join(root, "safe"), "dir");
  const v = new Vault(root);
  expect(() => v.read("safe/note.md")).toThrow(PathError);
  symlinkSync(join(outside, "note.md"), join(root, "direct.md"));
  expect(() => v.read("direct.md")).toThrow(PathError);
});

test("a file named %41.md is read as itself, not as A.md", () => {
  const { index } = vaultWith({ "%41.md": "percent body", "A.md": "plain body" });
  index.sync();
  expect(search(index, "percent")[0]?.path).toBe("%41.md");
  expect(search(index, "plain")[0]?.path).toBe("A.md");
});

// This fixture needs POSIX permission bits; Windows uses access lists.
test.skipIf(process.platform === "win32")(
  "a file that cannot be read is reported and read again next time",
  () => {
    const { root, index } = vaultWith({ "X.md": "first words" });
    index.sync();
    writeFileSync(join(root, "X.md"), "second words");
    chmodSync(join(root, "X.md"), 0o000);
    const r = index.sync();
    expect(r.failed).toEqual(["X.md"]);
    chmodSync(join(root, "X.md"), 0o644);
    index.sync();
    expect(search(index, "second")[0]?.path).toBe("X.md");
  },
);

// The same: re-reading named paths says which could not be read, so the server queues them again
// (docs/save-wait-plan.md, step 1).
test.skipIf(process.platform === "win32")(
  "re-reading named paths returns those that could not be read, and knows() tells a known path",
  () => {
    const { root, index } = vaultWith({ "X.md": "first words", "Y.md": "other" });
    index.sync();
    expect(index.knows("X.md")).toBe(true);
    expect(index.knows("Nope.md")).toBe(false);
    writeFileSync(join(root, "X.md"), "second words");
    chmodSync(join(root, "X.md"), 0o000);
    writeFileSync(join(root, "Y.md"), "other again");
    expect(index.syncPaths(["X.md", "Y.md"]).failed).toEqual(["X.md"]);
    chmodSync(join(root, "X.md"), 0o644);
    expect(index.syncPaths(["X.md"]).failed).toEqual([]);
    expect(search(index, "second")[0]?.path).toBe("X.md");
  },
);

test("an interrupted sync still repairs links on the next run", () => {
  const files: Record<string, string> = { "Src.md": "Points at [[X]]." };
  for (let i = 0; i < 600; i++) files[`F/${i}.md`] = `filler ${i}`;
  const { root, index } = vaultWith(files);
  index.sync();
  expect(linkStatus(index, "X")?.status).toBe("broken");
  writeFileSync(join(root, "X.md"), "Now here.");
  for (let i = 0; i < 600; i++) writeFileSync(join(root, `F/${i}.md`), `filler changed ${i}`);
  expect(() =>
    index.sync({
      onProgress: () => {
        throw new Error("stopped");
      },
    }),
  ).toThrow("stopped");
  const again = new SearchIndex(index.vault, join(index.db.name, ".."));
  again.sync();
  expect(linkStatus(again, "X")?.status).toBe("ok");
});

test("cyclic YAML does not break the parser", () => {
  const n = parseNote("c.md", "---\na: &a\n  b: *a\n---\nBody [[Link]] #tag");
  expect(n.tags).toContain("tag");
  expect(n.links.map((l) => l.raw)).toContain("Link");
});

// This fixture needs POSIX permission bits; Windows uses access lists.
test.skipIf(process.platform === "win32")(
  "notes in a folder that cannot be read are kept, not deleted",
  () => {
    const { root, index } = vaultWith({ "Projects/A.md": "alpha note", "B.md": "beta note" });
    index.sync();
    chmodSync(join(root, "Projects"), 0o000);
    const r = index.sync();
    chmodSync(join(root, "Projects"), 0o755);
    expect(r.unreadable).toEqual(["Projects"]);
    expect(r.removed).toBe(0);
    expect(search(index, "alpha")[0]?.path).toBe("Projects/A.md");
  },
);

test("a deleted note's words stop blocking typo corrections", () => {
  const { root, index } = vaultWith({ "A.md": "the planet", "B.md": "the plamet" });
  index.sync();
  unlinkSync(join(root, "B.md"));
  index.sync();
  expect(search(index, "plamet ")[0]?.path).toBe("A.md");
});

test("a quoted Chinese phrase is found", () => {
  const { index } = vaultWith({ "Target.md": "我们研究世界模型和机器人。" });
  index.sync();
  expect(search(index, '"世界模型"')[0]?.path).toBe("Target.md");
  expect(search(index, '"模型世界"')).toEqual([]);
});

test("a markdown link with a folder path starts at the vault root", () => {
  const { index } = vaultWith({
    "Daily/A.md": "[x](Projects/X.md)",
    "Daily/Projects/X.md": "nested",
    "Projects/X.md": "root",
  });
  index.sync();
  expect(linkStatus(index, "Projects/X.md")?.dest).toBe("Projects/X.md");
});

test("a nested heading link checks every heading in the path", () => {
  const { index } = vaultWith({
    "T.md": "# Right\n\n## Child\n\ntext",
    "S.md": "[[T#Wrong#Child]] and [[T#Right#Child]]",
  });
  index.sync();
  expect(linkStatus(index, "T#Wrong#Child")?.status).toBe("broken");
  expect(linkStatus(index, "T#Right#Child")?.status).toBe("ok");
});

test("a word only in a property is found, and a title property is an alias", () => {
  const { index } = vaultWith({
    "Note.md": "---\nproject: Zephyrine\ntitle: Another Name\n---\nBody text.",
    "Ref.md": "See [[Another Name]].",
  });
  index.sync();
  expect(search(index, "zephyrine")[0]?.path).toBe("Note.md");
  expect(search(index, "Another Name")[0]?.path).toBe("Note.md");
  expect(linkStatus(index, "Another Name")?.dest).toBe("Note.md");
});

test("a note moved outside Pompom keeps its identity", () => {
  const { root, index } = vaultWith({
    "A.md": "Unique words about pelicans.",
    "B.md": "---\nid: b1\n---\nAbout herons.",
  });
  index.sync();
  const idOf = (p: string) =>
    (index.db.prepare("select id from notes where path = ?").get(p) as { id: number } | undefined)
      ?.id;
  const a = idOf("A.md");
  const b = idOf("B.md");
  mkdirSync(join(root, "Moved"));
  renameSync(join(root, "A.md"), join(root, "Moved", "A2.md"));
  // B is edited and moved: its id property still identifies it.
  writeFileSync(join(root, "Moved", "B2.md"), "---\nid: b1\n---\nAbout herons, edited.");
  unlinkSync(join(root, "B.md"));
  const r = index.sync();
  expect(r.moved).toBe(2);
  expect(idOf("Moved/A2.md")).toBe(a);
  expect(idOf("Moved/B2.md")).toBe(b);
});

test("notes with the same text are not taken for each other", () => {
  const { root, index } = vaultWith({ "X.md": "Same text.", "Y.md": "Same text." });
  index.sync();
  renameSync(join(root, "X.md"), join(root, "X2.md"));
  renameSync(join(root, "Y.md"), join(root, "Y2.md"));
  expect(index.sync().moved).toBe(0);
});

test("results do not depend on the order notes were indexed in", () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 60; i++)
    files[`N${String(i).padStart(2, "0")}.md`] = "identical words about marmots";
  const forward = vaultWith(files);
  forward.index.sync();
  const reversed = vaultWith(Object.fromEntries(Object.entries(files).reverse()));
  // Insert in the other order by indexing the files one at a time, last first.
  for (const p of Object.keys(files).reverse()) reversed.index.syncFile(p);
  const run = (i: SearchIndex) => search(i, "marmots", { limit: 60, now: 0 }).map((r) => r.path);
  expect(run(reversed.index)).toEqual(run(forward.index));
});

test("editing a note leaves its paragraphs as a fresh build would", () => {
  const { root, index } = vaultWith({ "P.md": "# T\n\nOne.\n\nTwo.\n\nThree." });
  index.sync();
  writeFileSync(join(root, "P.md"), "# T\n\nOne.\n\nTwo, changed.\n\n## New\n\nThree.\n\nFour.");
  index.sync();
  const fresh = new SearchIndex(new Vault(root), join(temp(), "cache"));
  fresh.sync();
  const rows = (i: SearchIndex) =>
    i.db.prepare("select pos, text, heading_path, line, hash from paras order by pos").all();
  expect(rows(index)).toEqual(rows(fresh));
});

test("a new note cannot take the id of a note being moved", () => {
  const { root, index } = vaultWith({ "A.md": "Unique words about ibises." });
  index.sync();
  const idOf = (p: string) =>
    (index.db.prepare("select id from notes where path = ?").get(p) as { id: number } | undefined)
      ?.id;
  const a = idOf("A.md");
  writeFileSync(join(root, "B.md"), "Something new about owls.");
  renameSync(join(root, "A.md"), join(root, "Z.md"));
  const r = index.sync();
  expect(r.failed).toEqual([]);
  expect(idOf("Z.md")).toBe(a);
  expect(idOf("B.md")).not.toBe(a);
});

test("Chinese words and quoted phrases are found in properties", () => {
  const { index } = vaultWith({
    "P.md": "---\nproject: 北京研究\nsubject: purple pelican\n---\nBody.",
  });
  index.sync();
  expect(search(index, "北京研究")[0]?.path).toBe("P.md");
  expect(search(index, '"purple pelican"')[0]?.path).toBe("P.md");
});

test("a rename reported by the watcher keeps the note's identity", () => {
  const { root, index } = vaultWith({ "Old name.md": "Words about cormorants." });
  index.sync();
  const before = (
    index.db.prepare("select id from notes where path = ?").get("Old name.md") as { id: number }
  ).id;
  renameSync(join(root, "Old name.md"), join(root, "New name.md"));
  index.syncPaths(["Old name.md", "New name.md"]);
  expect(
    (index.db.prepare("select id from notes where path = ?").get("New name.md") as { id: number })
      .id,
  ).toBe(before);
});

// A move's old path is removed only with its new path read (Codex, 15 November 2026): a failure
// between the two used to lose the note's identity for good.
function movedWithFailure() {
  const { root, index } = vaultWith({
    "A.md": "Unique words about avocets.",
    "Other.md": "Links to [[A]].",
  });
  index.sync();
  const idOf = (p: string) =>
    (index.db.prepare("select id from notes where path = ?").get(p) as { id: number } | undefined)
      ?.id;
  const failed = () =>
    (index.db.prepare("select path from failed order by path").all() as { path: string }[]).map(
      (r) => r.path,
    );
  const a = idOf("A.md");
  renameSync(join(root, "A.md"), join(root, "A2.md"));
  // The paths that cannot be read for now.
  const blocked = new Set(["A2.md"]);
  const read = index.vault.readExact.bind(index.vault);
  const spy = vi.spyOn(index.vault, "readExact").mockImplementation((p: string) => {
    if (blocked.has(p)) throw new Error("not now");
    return read(p);
  });
  return { root, index, idOf, failed, a, spy, blocked };
}

test("a whole check that cannot read a moved note's new path keeps its identity for later", () => {
  const { index, idOf, failed, a, spy } = movedWithFailure();
  const r = index.sync();
  expect(r.failed).toEqual(["A2.md"]);
  expect(r.moved).toBe(0);
  // The old row stays, marked not current, so it counts as not public meanwhile.
  expect(idOf("A.md")).toBe(a);
  expect(failed()).toEqual(["A.md", "A2.md"]);
  spy.mockRestore();
  expect(index.sync().moved).toBe(1);
  expect(idOf("A2.md")).toBe(a);
  expect(idOf("A.md")).toBeUndefined();
  expect(failed()).toEqual([]);
});

test("a watcher's move that cannot be read yet continues the note when its new path is read alone", () => {
  const { index, idOf, failed, a, spy } = movedWithFailure();
  index.syncPaths(["A.md", "A2.md"]);
  expect(idOf("A.md")).toBe(a);
  expect(failed()).toEqual(["A.md", "A2.md"]);
  spy.mockRestore();
  // A retry names only the new path: the pending move brings its old one along.
  index.syncPaths(["A2.md"]);
  expect(idOf("A2.md")).toBe(a);
  expect(idOf("A.md")).toBeUndefined();
  expect(failed()).toEqual([]);
});

test("the kept old row of a waiting move counts as not public, and the move carries its origins", () => {
  const { index, idOf, a, spy } = movedWithFailure();
  index.db.prepare("insert or replace into origins values ('A.md', 'agent', 0)").run();
  index.syncPaths(["A.md", "A2.md"]);
  const row = (p: string) =>
    index.db.prepare("select link_pub from notes where path = ?").get(p) as
      | { link_pub: number }
      | undefined;
  expect(row("A.md")?.link_pub).toBe(0);
  expect(search(index, "avocets", { publicOnly: true }).map((r) => r.path)).toEqual([]);
  spy.mockRestore();
  index.syncPaths(["A2.md"]);
  expect(idOf("A2.md")).toBe(a);
  expect(
    index.db.prepare("select creator, by_you from origins where path = 'A2.md'").get(),
  ).toEqual({
    creator: "agent",
    by_you: 0,
  });
});

test("a whole check stopped before a moved note's new path keeps the old row for the next one", () => {
  const files: Record<string, string> = { "A.md": "Unique words about avocets." };
  for (let i = 0; i < 520; i++) files[`F${i}.md`] = `Filler note ${i}.`;
  const { root, index } = vaultWith(files);
  index.sync();
  const a = (index.db.prepare("select id from notes where path = 'A.md'").get() as { id: number })
    .id;
  // Moved notes are read first, so 520 others move too, and A's new path comes after the first
  // batch of 500, where the check stops.
  for (const p of Object.keys(files))
    if (p !== "A.md") renameSync(join(root, p), join(root, `G${p.slice(1)}`));
  renameSync(join(root, "A.md"), join(root, "A2.md"));
  const scan = index.vault.scan.bind(index.vault);
  const spy = vi.spyOn(index.vault, "scan").mockImplementation(() => {
    const s = scan();
    return {
      ...s,
      files: [
        ...s.files.filter((f) => f.path !== "A2.md"),
        ...s.files.filter((f) => f.path === "A2.md"),
      ],
    };
  });
  index.sync({ shouldStop: () => true });
  const idOf = (p: string) =>
    (index.db.prepare("select id from notes where path = ?").get(p) as { id: number } | undefined)
      ?.id;
  expect(idOf("A2.md")).toBeUndefined();
  expect(idOf("A.md")).toBe(a);
  spy.mockRestore();
  index.sync();
  expect(idOf("A2.md")).toBe(a);
  expect(idOf("A.md")).toBeUndefined();
});

test("a new note made at a waiting move's old path is a note of its own", () => {
  const { root, index, idOf, a, spy } = movedWithFailure();
  index.db.prepare("insert or replace into origins values ('A.md', 'agent', 0)").run();
  index.syncPaths(["A.md", "A2.md"]);
  writeFileSync(join(root, "A.md"), "A new note about godwits.");
  index.syncPaths(["A.md"]);
  expect(idOf("A.md")).not.toBe(a);
  expect(index.db.prepare("select 1 from origins where path = 'A.md'").get()).toBeUndefined();
  spy.mockRestore();
  index.syncPaths(["A2.md"]);
  // The pair is gone with the old path's rows: the moved note is read as new, never as A's.
  expect(idOf("A2.md")).not.toBe(idOf("A.md"));
});

test("a waiting move's old path told alone, or with a new path still unreadable, is kept", () => {
  const { index, idOf, a, spy } = movedWithFailure();
  index.syncPaths(["A.md", "A2.md"]);
  // A late watcher event names the old path alone.
  index.syncPaths(["A.md"]);
  expect(idOf("A.md")).toBe(a);
  // A retry while the new path cannot even be parsed: the pair is not found again.
  const read = index.vault.read.bind(index.vault);
  const parse = vi.spyOn(index.vault, "read").mockImplementation((p: string) => {
    if (p === "A2.md") throw new Error("not now");
    return read(p);
  });
  index.syncPaths(["A2.md"]);
  expect(idOf("A.md")).toBe(a);
  index.sync();
  expect(idOf("A.md")).toBe(a);
  parse.mockRestore();
  spy.mockRestore();
  index.syncPaths(["A2.md"]);
  expect(idOf("A2.md")).toBe(a);
  expect(idOf("A.md")).toBeUndefined();
});

test("a waiting move moved on again leaves one pair, and a new note at its old path keeps its own id", () => {
  const { root, index, idOf, a, spy, blocked } = movedWithFailure();
  index.syncPaths(["A.md", "A2.md"]);
  renameSync(join(root, "A2.md"), join(root, "A3.md"));
  blocked.add("A3.md");
  index.sync();
  expect(idOf("A.md")).toBe(a);
  writeFileSync(join(root, "A.md"), "A new note about godwits.");
  index.syncPaths(["A.md"]);
  const fresh = idOf("A.md");
  expect(fresh).not.toBe(a);
  writeFileSync(join(root, "A.md"), "A new note about godwits, edited.");
  index.syncPaths(["A.md"]);
  expect(idOf("A.md")).toBe(fresh);
  spy.mockRestore();
});

test("a waiting move's new path read as a note of its own takes the kept old row with it", () => {
  const { root, index, idOf, failed, a, spy } = movedWithFailure();
  index.syncPaths(["A.md", "A2.md"]);
  // Edited meanwhile, with no id: it no longer continues A.
  writeFileSync(join(root, "A2.md"), "Other words entirely, about curlews.");
  spy.mockRestore();
  index.syncPaths(["A2.md"]);
  expect(idOf("A2.md")).not.toBe(a);
  expect(idOf("A.md")).toBeUndefined();
  expect(failed()).toEqual([]);
  index.sync();
  expect(idOf("A.md")).toBeUndefined();
  expect(index.db.prepare("select v from meta where k = 'complete'").get()).toEqual({ v: "1" });
});

// Only where the disk ignores case (a Mac's, Windows') does an old spelling still reach a file.
const ignoresCase = (() => {
  const d = temp();
  writeFileSync(join(d, "a.md"), "");
  return existsSync(join(d, "A.md"));
})();
const paths = (index: SearchIndex) =>
  (index.db.prepare("select path from files order by path").all() as { path: string }[]).map(
    (r) => r.path,
  );

test.skipIf(!ignoresCase)("a rename by case alone, then a move, leaves one note", () => {
  const { root, index } = vaultWith({ "icm breakdown.md": "Notes on the ICM breakdown." });
  index.sync();
  const id = (
    index.db.prepare("select id from notes where path = ?").get("icm breakdown.md") as {
      id: number;
    }
  ).id;
  renameSync(join(root, "icm breakdown.md"), join(root, "ICM Breakdown.md"));
  index.syncPaths(["icm breakdown.md", "ICM Breakdown.md"]);
  expect(paths(index)).toEqual(["ICM Breakdown.md"]);
  expect(
    (
      index.db.prepare("select id from notes where path = ?").get("ICM Breakdown.md") as {
        id: number;
      }
    ).id,
  ).toBe(id);
  mkdirSync(join(root, "Project"));
  renameSync(join(root, "ICM Breakdown.md"), join(root, "Project", "ICM Breakdown.md"));
  index.syncPaths(["ICM Breakdown.md", "Project/ICM Breakdown.md"]);
  expect(paths(index)).toEqual(["Project/ICM Breakdown.md"]);
  expect(search(index, "breakdown", { limit: 10, now: 0 }).map((r) => r.path)).toEqual([
    "Project/ICM Breakdown.md",
  ]);
});

test.skipIf(!ignoresCase)(
  "a rename told by its old spelling only keeps the note, as the disk spells it",
  () => {
    const { root, index } = vaultWith({ "icm breakdown.md": "Notes on the ICM breakdown." });
    index.sync();
    renameSync(join(root, "icm breakdown.md"), join(root, "ICM Breakdown.md"));
    index.syncPaths(["icm breakdown.md"]);
    expect(paths(index)).toEqual(["ICM Breakdown.md"]);
  },
);

// APFS matches Unicode forms even where it tells case apart, so this has a probe of its own.
const ignoresForm = (() => {
  const d = temp();
  writeFileSync(join(d, "caf\u00e9.md"), "");
  return existsSync(join(d, "cafe\u0301.md"));
})();

test.skipIf(!ignoresForm)("a rename by Unicode form alone leaves one note", () => {
  const nfc = "caf\u00e9.md";
  const nfd = "cafe\u0301.md";
  const { root, index } = vaultWith({ [nfc]: "Notes on the caf\u00e9." });
  index.sync();
  renameSync(join(root, nfc), join(root, nfd));
  // The disk keeps the form it was given only where it is not APFS's own rule to keep both.
  const onDisk = readdirSync(root).filter((n) => n.endsWith(".md"));
  index.syncPaths([nfc, nfd]);
  expect(paths(index)).toEqual(onDisk);
});

test.skipIf(!ignoresCase)("a folder renamed by case alone keeps one copy of its notes", () => {
  const { root, index } = vaultWith({ "notes/a.md": "Words about herons." });
  index.sync();
  renameSync(join(root, "notes"), join(root, "Notes"));
  const told = [...index.changedUnder("notes"), ...index.changedUnder("Notes")];
  index.syncPaths(told);
  expect(paths(index)).toEqual(["Notes/a.md"]);
});

test.skipIf(!ignoresCase)(
  "a folder renamed by case with a note renamed in it, told by the old folder alone, keeps the note (Codex)",
  () => {
    const { root, index } = vaultWith({ "notes/a.md": "Words about herons." });
    index.sync();
    const id = (
      index.db.prepare("select id from notes where path = ?").get("notes/a.md") as {
        id: number;
      }
    ).id;
    renameSync(join(root, "notes"), join(root, "Notes"));
    renameSync(join(root, "Notes", "a.md"), join(root, "Notes", "b.md"));
    index.syncPaths(index.changedUnder("notes"));
    expect(paths(index)).toEqual(["Notes/b.md"]);
    expect(
      (index.db.prepare("select id from notes where path = ?").get("Notes/b.md") as { id: number })
        .id,
    ).toBe(id);
  },
);

test.skipIf(!ignoresCase)(
  "a rename by a case APFS matches beyond lower case (ς to Σ) leaves one note (Codex)",
  () => {
    const { root, index } = vaultWith({ "\u03c2.md": "Words about sigma." });
    index.sync();
    renameSync(join(root, "\u03c2.md"), join(root, "\u03a3.md"));
    // Only where the disk takes them as one name: then the old one is gone.
    const onDisk = readdirSync(root).filter((n) => n.endsWith(".md"));
    index.syncPaths(["\u03c2.md", "\u03a3.md"]);
    expect(paths(index)).toEqual(onDisk);
  },
);

test("hundreds of tied notes give the same results whatever the order they were indexed in", () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 300; i++)
    files[`N${String(i).padStart(3, "0")}.md`] = "identical words about tapirs";
  const forward = vaultWith(files);
  forward.index.sync();
  const reversed = vaultWith(files);
  for (const p of Object.keys(files).reverse()) reversed.index.syncFile(p);
  const run = (i: SearchIndex) => search(i, "tapirs", { limit: 20, now: 0 }).map((r) => r.path);
  expect(run(reversed.index)).toEqual(run(forward.index));
  expect(run(forward.index)[0]).toBe("N000.md");
});

test("a relink left over from an interrupted sync changes the revision when it finishes", () => {
  const { index } = vaultWith({ "A.md": "[[B]]\n", "B.md": "b\n" });
  index.sync();
  // An interrupted sync left a link to resolve again: the next sync finishes it.
  index.db.prepare("update links set dest = null, status = 'broken' where target = 'B'").run();
  const key = (
    index.db.prepare("select key from links where target = 'B'").get() as { key: string }
  ).key;
  index.db.prepare("insert into pending_relink values (?)").run(key);
  // Note the revision as it stands the moment the link is resolved again.
  index.db.exec(`create temp table probe(v integer);
    create temp trigger probe_t after update of dest on links begin
      insert into probe select cast(v as integer) from meta where k = 'rev'; end;`);
  index.sync();
  const seen = (index.db.prepare("select v from probe").all() as { v: number }[]).map((r) => r.v);
  expect(seen.length).toBeGreaterThan(0);
  expect(index.changeCounter()).toBeGreaterThan(Math.max(...seen));
  index.close();
});

test("a folder the watcher names costs what changed in it, as the full check judges it", () => {
  const { root, index } = vaultWith({
    "Notes/same.md": "Unchanged words.",
    "Notes/edited.md": "First words.",
    "Notes/deep/gone.md": "Soon deleted.",
    "Notes/README": "a file with no extension",
    "Notesy/other.md": "A folder whose name starts the same.",
    "Away/a.md": "Moved away.",
  });
  index.sync();
  writeFileSync(join(root, "Notes", "edited.md"), "Other words, longer than before.");
  unlinkSync(join(root, "Notes", "deep", "gone.md"));
  writeFileSync(join(root, "Notes", "new.md"), "New.");
  // Unchanged files are left out; files gone are named; nothing beside the folder is.
  expect(index.changedUnder("Notes").sort()).toEqual([
    "Notes/deep/gone.md",
    "Notes/edited.md",
    "Notes/new.md",
  ]);
  // A folder gone: everything the index had under it.
  rmSync(join(root, "Away"), { recursive: true });
  expect(index.changedUnder("Away")).toEqual(["Away/a.md"]);
  // A file with no extension, gone: the path itself.
  unlinkSync(join(root, "Notes", "README"));
  expect(index.changedUnder("Notes/README")).toEqual(["Notes/README"]);
  // A folder replaced by a link is never looked through: what the index had is gone.
  const outside = temp();
  writeFileSync(join(outside, "secret.md"), "Outside the vault.");
  rmSync(join(root, "Notesy"), { recursive: true });
  symlinkSync(outside, join(root, "Notesy"), "dir");
  expect(index.changedUnder("Notesy")).toEqual(["Notesy/other.md"]);
  // Nothing hidden, nothing above the vault.
  expect(index.changedUnder(".git")).toEqual([]);
  expect(index.changedUnder("Notes/../..")).toEqual([]);
  index.close();
});

test("a folder looked at on its own, as the watcher's check asks: only what is directly in it", () => {
  const { root, index } = vaultWith({
    "top.md": "At the top.",
    "Notes/a.md": "A.",
    "Notes/deep/b.md": "B.",
  });
  index.sync();
  writeFileSync(join(root, "Notes", "a.md"), "A, edited to be longer.");
  writeFileSync(join(root, "Notes", "deep", "b.md"), "B, edited to be longer.");
  unlinkSync(join(root, "top.md"));
  writeFileSync(join(root, "new.md"), "New at the top.");
  expect(index.changedUnder("Notes", { shallow: true })).toEqual(["Notes/a.md"]);
  expect(index.changedUnder("Notes/deep", { shallow: true })).toEqual(["Notes/deep/b.md"]);
  // The vault's own folder: its own files only, never everything under it.
  expect(index.changedUnder("", { shallow: true }).sort()).toEqual(["new.md", "top.md"]);
  index.close();
});

test("a folder looked at on its own costs what is directly in it, not everything under it", () => {
  // 100,000 files under the vault and none directly in it, as a vault filed in folders is.
  const { index } = vaultWith({ "Deep/one.md": "One." });
  index.sync();
  const put = index.db.prepare(
    "insert into files(path, size, mtime, kind, folder, ftype) values (?, 1, 1, 'note', ?, 'md')",
  );
  index.db.transaction(() => {
    for (let i = 0; i < 100_000; i++) {
      const folder = `Deep/f${i % 1000}`;
      put.run(`${folder}/n${i}.md`, folder);
    }
  })();
  const times: number[] = [];
  for (let i = 0; i < 7; i++) {
    const t0 = performance.now();
    expect(index.changedUnder("", { shallow: true })).toEqual([]);
    times.push(performance.now() - t0);
  }
  const median = times.sort((a, b) => a - b)[3] as number;
  console.log(`shallow look at a vault of 100,000 files in folders: ${median.toFixed(2)} ms`);
  // It was 55 to 79 ms when every file under the folder was read and then filtered.
  expect(median).toBeLessThan(10);
  index.close();
});

test.skipIf(!ignoresCase)(
  "a waiting move renamed by case alone continues the note when read alone",
  () => {
    const { root, index } = vaultWith({ "Heron.md": "Unique words about night herons." });
    index.sync();
    const idOf = (p: string) =>
      (index.db.prepare("select id from notes where path = ?").get(p) as { id: number } | undefined)
        ?.id;
    const before = idOf("Heron.md");
    renameSync(join(root, "Heron.md"), join(root, "heron.md"));
    const read = index.vault.readExact.bind(index.vault);
    const spy = vi.spyOn(index.vault, "readExact").mockImplementation((p: string) => {
      if (p === "heron.md") throw new Error("not now");
      return read(p);
    });
    index.syncPaths(["Heron.md", "heron.md"]);
    spy.mockRestore();
    index.syncPaths(["heron.md"]);
    expect(idOf("heron.md")).toBe(before);
    expect(idOf("Heron.md")).toBeUndefined();
  },
);
