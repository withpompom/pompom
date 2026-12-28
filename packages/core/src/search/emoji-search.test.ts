// Emoji found by name (docs/emoji-plan.md, section 7): the emoji columns of the ranking row, the
// emoji-aware check that the query occurs, title search reading the title's emoji only, the piece
// switched off and on, and the code words never leaving the index.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { Vault } from "../vault/vault.ts";
import { emojiColumns } from "./emoji-index.ts";
import { filterNotes, matchesInNote, search } from "./search.ts";
import { SCHEMA_VERSION, SearchIndex } from "./store.ts";
import { typoWords } from "./text.ts";

const dir = mkdtempSync(join(tmpdir(), "pompom-emoji-search-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const NOTES: Record<string, string> = {
  "Launch day.md": "# Launch day\n\nWe watched it go up 🚀 at dawn.\n",
  "Rocket words.md": "# Rocket words\n\nThe rocket went up at dawn.\n",
  "Happy.md": "# Happy\n\nA good day 😄 all round.\n",
  "Thanks light.md": "# Thanks light\n\nThanks 👍\n",
  "Thanks dark.md": "# Thanks dark\n\nThanks 👍🏽\n",
  "🚀 Launch plan.md": "# 🚀 Launch plan\n\nThe plan, in words only.\n",
  "Keycaps.md": "# Keycaps\n\n1️⃣ first, #️⃣ then.\n",
  "Plain.md": "# Plain\n\nNo pictures here at all.\n",
  "Private/Secret.md": "# Secret\n\nThe 🦄 lives here.\n",
};

function vault(name: string, notes: Record<string, string> = NOTES): string {
  const root = join(dir, name);
  for (const [p, text] of Object.entries(notes)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  return root;
}

function open(root: string, emoji: boolean, cache = `${root}-cache`): SearchIndex {
  const index = new SearchIndex(new Vault(root), cache, { emoji });
  index.sync();
  return index;
}

const paths = (index: SearchIndex, q: string, o: { publicOnly?: boolean } = {}) =>
  search(index, q, o).map((r) => r.path);

describe("the emoji columns", () => {
  it("hold names and code words for each emoji, and nothing for a note without one", () => {
    const [emoji, echars, epairs, temoji] = emojiColumns(["Launch"], ["Up it went 🚀 and 👍🏽"]);
    expect(emoji).toContain("rocket");
    expect(emoji).toContain("emo1f680");
    // A tone carries the code word without it, so every tone of one emoji is the same emoji.
    expect(emoji).toContain("emo1f44d");
    expect(emoji).toContain("emo1f44dx1f3fd");
    expect(echars.split(" ")).toContain("箭");
    expect(epairs.split(" ")).toContain("火箭");
    expect(temoji).toBe("");
    expect(emojiColumns(["Plain"], ["No pictures, © 2026"])).toEqual(["", "", "", ""]);
  });

  it("fill for a note holding only keycaps", () => {
    expect(emojiColumns(["K"], ["1️⃣ #️⃣"])[0]).toContain("keycap");
  });

  it("put the title's emoji in the title column, never the body's", () => {
    const [, , , temoji] = emojiColumns(["🚀 Launch"], ["😄"]);
    expect(temoji).toContain("emo1f680");
    expect(temoji).toContain("rocket");
    expect(temoji).toContain("火箭");
    expect(temoji).not.toContain("emo1f604");
  });

  it("are kept out of the typo vocabulary, which is read from the note's own words", () => {
    expect(typoWords("We watched it go up 🚀 at dawn.")).not.toContain("rocket");
  });
});

describe("search by emoji and emoji name, the piece on", () => {
  const index = open(vault("on"), true);
  afterAll(() => index.db.close());

  it("finds a note holding only 🚀 by its English and Chinese names", () => {
    expect(paths(index, "rocket")).toContain("Launch day.md");
    expect(paths(index, "火箭")).toContain("Launch day.md");
    expect(paths(index, "箭")).toContain("Launch day.md");
  });

  it("finds 😄 by a single Chinese character of its name", () => {
    expect(paths(index, "笑")).toContain("Happy.md");
  });

  it("finds a note by an emoji pasted in, and every tone of it", () => {
    expect(paths(index, "🚀")).toContain("Launch day.md");
    expect(paths(index, "👍")).toEqual(
      expect.arrayContaining(["Thanks light.md", "Thanks dark.md"]),
    );
    const dark = paths(index, "👍🏽");
    expect(dark).toEqual(expect.arrayContaining(["Thanks light.md", "Thanks dark.md"]));
    // The exact tone ranks first.
    expect(dark[0]).toBe("Thanks dark.md");
  });

  it("ranks a note that says the word above one that only holds the emoji", () => {
    const got = paths(index, "rocket");
    expect(got.indexOf("Rocket words.md")).toBeLessThan(got.indexOf("Launch day.md"));
  });

  it("shows the passage holding the emoji, with the emoji marked, never a code word", () => {
    for (const q of ["rocket", "火箭", "🚀"]) {
      const hit = search(index, q).find((r) => r.path === "Launch day.md");
      expect(hit, q).toBeDefined();
      const p = hit?.passage;
      expect(p?.text).toContain("🚀");
      expect(p?.text).not.toMatch(/emo[0-9a-f]/);
      const marked = (p?.highlights ?? []).map(([a, b]) => p?.text.slice(a, b));
      expect(marked, q).toContain("🚀");
    }
  });

  it("marks the emoji inside a note, as the command bar's inside-this-note shows it", () => {
    const m = matchesInNote(index, "rocket", "Launch day.md");
    expect(m.total).toBe(1);
    const first = m.matches[0];
    expect(first?.highlights.map(([a, b]) => first.text.slice(a, b))).toContain("🚀");
  });

  it("finds a note by its title's emoji in title filtering, but never by a body emoji", () => {
    expect(filterNotes(index, "🚀", { limit: 20 }).paths).toEqual(["🚀 Launch plan.md"]);
    expect(filterNotes(index, "rocket", { limit: 20 }).paths).toContain("🚀 Launch plan.md");
    expect(filterNotes(index, "rocket", { limit: 20 }).paths).not.toContain("Launch day.md");
    expect(filterNotes(index, "火箭", { limit: 20 }).paths).toEqual(["🚀 Launch plan.md"]);
    expect(filterNotes(index, "笑", { limit: 20 }).paths).toEqual([]);
  });

  it("reads the title's emoji only in the command bar's short search", () => {
    const short = paths(index, "ro");
    expect(short).toContain("🚀 Launch plan.md");
    expect(short).not.toContain("Launch day.md");
  });

  it("never finds a private note's emoji for a restricted caller", () => {
    expect(paths(index, "unicorn")).toContain("Private/Secret.md");
    expect(paths(index, "unicorn", { publicOnly: true })).toEqual([]);
    expect(paths(index, "🦄", { publicOnly: true })).toEqual([]);
    expect(filterNotes(index, "🦄", { limit: 20, publicOnly: true }).paths).toEqual([]);
  });

  it("never shows a code word in a passage, whatever is searched", () => {
    for (const q of ["rocket", "emo1f680", "thumbs", "keycap", "笑", "👍"])
      for (const r of search(index, q)) expect(r.passage.text, q).not.toMatch(/emo[0-9a-f]{4}/);
  });

  it("follows a note as it changes", () => {
    const root = join(dir, "on");
    writeFileSync(join(root, "Plain.md"), "# Plain\n\nNow with a 🌈.\n");
    index.sync();
    expect(paths(index, "rainbow")).toEqual(["Plain.md"]);
    writeFileSync(join(root, "Plain.md"), "# Plain\n\nNo pictures here at all.\n");
    index.sync();
    expect(paths(index, "rainbow")).toEqual([]);
  });
});

describe("emoji matches stay below words, at any size (Claude review)", () => {
  it("a word in most notes still ranks the notes that say it above those holding only its emoji", () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < 1500; i++)
      many[`say/${String(i).padStart(4, "0")}.md`] = `A robot ${i} here.\n`;
    for (let i = 0; i < 600; i++) many[`a/${String(i).padStart(4, "0")}.md`] = `Only 🤖 ${i}.\n`;
    const index = open(vault("most", many), true);
    const got = search(index, "robot", { limit: 20 }).map((r) => r.path);
    expect(got).toHaveLength(20);
    expect(got.every((p) => p.startsWith("say/"))).toBe(true);
    index.db.close();
  });

  it("a quoted emoji is the emoji, and words with an emoji need both", () => {
    const index = open(vault("quoted"), true);
    expect(paths(index, '"🚀"')).toContain("Launch day.md");
    expect(paths(index, "🚀 dawn")).toEqual(["Launch day.md"]);
    expect(paths(index, "rocket dawn")).toEqual(
      expect.arrayContaining(["Launch day.md", "Rocket words.md"]),
    );
    expect(paths(index, "🚀 nowhere")).toEqual([]);
    index.db.close();
  });
});

describe("the piece off, then on", () => {
  const root = vault("switch");
  const cache = `${root}-cache`;
  const rowsIn = (index: SearchIndex) =>
    (index.db.prepare("select count(*) n from emoji_fts_docsize").get() as { n: number }).n;
  const state = (index: SearchIndex) =>
    (index.db.prepare("select v from meta where k = 'emoji'").get() as { v: string } | undefined)
      ?.v;

  it("off: nothing of emoji is written or read", () => {
    const index = open(root, false, cache);
    expect(paths(index, "rocket")).toEqual(["Rocket words.md"]);
    expect(paths(index, "🚀")).toEqual([]);
    expect(filterNotes(index, "🚀", { limit: 20 }).paths).toEqual([]);
    expect(rowsIn(index)).toBe(0);
    expect(state(index)).toBe("0");
    index.db.close();
  });

  it("on: the table is filled for the notes holding emoji, reading those notes alone", () => {
    const vaultNow = new Vault(root);
    const index = new SearchIndex(vaultNow, cache, { emoji: true });
    expect(state(index)).toBe("filling");
    const read = vi.spyOn(vaultNow, "readExact");
    // Seven notes hold emoji (the private one too): each gets its row. Each is read once, to count
    // your emoji in its prose (emoji_uses); no other note is read.
    expect(index.fillEmoji()).toBe(7);
    expect(read.mock.calls.map((c) => c[0]).sort()).toEqual(
      [
        "Launch day.md",
        "Happy.md",
        "Thanks light.md",
        "Thanks dark.md",
        "🚀 Launch plan.md",
        "Keycaps.md",
        "Private/Secret.md",
      ].sort(),
    );
    read.mockRestore();
    expect(index.emojiUses(false).frequent.map((f) => f.emoji)).toContain("🦄");
    expect(index.emojiUses(true).frequent.map((f) => f.emoji)).not.toContain("🦄");
    expect(state(index)).toBe("1");
    expect(rowsIn(index)).toBe(7);
    expect(paths(index, "rocket")).toContain("Launch day.md");
    expect(paths(index, "🚀")).toContain("Launch day.md");
    expect(index.fillEmoji()).toBe(0);
    // A note that loses its emoji loses its row.
    writeFileSync(join(root, "Launch day.md"), "# Launch day\n\nNothing left.\n");
    index.sync();
    expect(paths(index, "rocket")).not.toContain("Launch day.md");
    expect(rowsIn(index)).toBe(6);
    index.db.close();
  });

  it("stops between batches when asked, and carries on from there", () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < 1200; i++) many[`n${String(i).padStart(4, "0")}.md`] = `Note ${i} 🎉\n`;
    const r = vault("many", many);
    const first = open(r, false);
    first.db.close();
    const index = new SearchIndex(new Vault(r), `${r}-cache`, { emoji: true });
    expect(index.fillEmoji(() => true)).toBe(1000);
    expect(state(index)).toBe("filling");
    expect(index.fillEmoji()).toBe(200);
    expect(state(index)).toBe("1");
    expect(rowsIn(index)).toBe(1200);
    expect(search(index, "tada", { limit: 5 })).toHaveLength(5);
    index.db.close();
  });

  it("off again: the table is left as it is and unread; on once more, it is cleared and filled afresh", () => {
    const index = open(root, false, cache);
    expect(paths(index, "🚀")).toEqual([]);
    // Changed while off: its old row goes, so no text it no longer holds stays in the table.
    writeFileSync(join(root, "Happy.md"), "# Happy\n\nA good day, no faces.\n");
    index.sync();
    expect(rowsIn(index)).toBe(5);
    index.db.close();
    const again = new SearchIndex(new Vault(root), cache, { emoji: true });
    expect(rowsIn(again)).toBe(0);
    again.sync();
    expect(rowsIn(again)).toBe(5);
    expect(paths(again, "笑")).toEqual([]);
    expect(paths(again, "🚀")).toContain("🚀 Launch plan.md");
    again.db.close();
  });

  it("a cache of schema 24 gains the emoji table in place, reading no note", () => {
    const r = vault("from24");
    const index = open(r, false);
    index.db.exec(
      "drop table emoji_fts; delete from meta where k = 'emoji'; update meta set v = '24' where k = 'schema'",
    );
    const ids = index.db.prepare("select id, path from notes order by id").all();
    index.db.close();
    const v = new Vault(r);
    const read = vi.spyOn(v, "readExact").mockImplementation(() => {
      throw new Error("the migration must not read a note");
    });
    const migrated = new SearchIndex(v, `${r}-cache`, { emoji: true });
    expect(
      (migrated.db.prepare("select v from meta where k = 'schema'").get() as { v: string }).v,
    ).toBe(SCHEMA_VERSION);
    expect(migrated.db.prepare("select id, path from notes order by id").all()).toEqual(ids);
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
    migrated.fillEmoji();
    expect(paths(migrated, "火箭")).toContain("Launch day.md");
    migrated.db.close();
  });
});

describe("emoji matches, cut and ordered right (Codex review)", () => {
  it("the cut never drops a note matching the whole query, nor a later page of title filtering", () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < 2001; i++) many[`A${String(i).padStart(4, "0")} 🚀 🔴.md`] = `Just ${i}.\n`;
    many["Z.md"] = "# Z\n\n🚀 needle\n";
    many["Z 🚀 circle red.md"] = "# Z 🚀 circle red\n\nLast.\n";
    const index = open(vault("cut", many), true);
    expect(paths(index, "🚀 needle")).toEqual(["Z.md"]);
    // 🔴's names read "red circle red circle", so "circle red" sits in its words side by side, but
    // no name of it holds that phrase: only the title that says it is found, past the cut.
    expect(filterNotes(index, '🚀 "circle red"', { limit: 20 }).paths).toEqual([
      "Z 🚀 circle red.md",
    ]);
    let after: Parameters<typeof filterNotes>[2]["after"];
    const seen: string[] = [];
    for (;;) {
      const page = filterNotes(index, "rocket", { limit: 500, after });
      seen.push(...page.paths);
      if (!page.more || !page.next) break;
      after = page.next;
    }
    expect(seen.filter((p) => p.startsWith("A"))).toHaveLength(2001);
    expect(seen).toContain("Z 🚀 circle red.md");
    index.db.close();
    // 2,003 notes written and indexed: 24 to 31 s of the usual 30 on the Windows PC in a whole run
    // (20 December 2026).
  }, 120_000);

  it("a title holding the emoji stays below a note whose words say it", () => {
    const index = open(
      vault("tier", {
        "Launch 🚀.md": "# Launch 🚀\n\nThe plan.\n",
        "Notes.md": "# Notes\n\nA rocket went up.\n",
      }),
      true,
    );
    expect(paths(index, "rocket")).toEqual(["Notes.md", "Launch 🚀.md"]);
    index.db.close();
  });

  it("a quoted phrase is one emoji's name, never words from two", () => {
    const index = open(
      vault("phrase", {
        "🔴 💙.md": "# 🔴 💙\n\nTwo.\n",
        "❤️ love.md": "# ❤️ love\n\nOne.\n",
      }),
      true,
    );
    expect(filterNotes(index, '"red heart"', { limit: 20 }).paths).toEqual(["❤️ love.md"]);
    expect(paths(index, '"red heart"')).toEqual(["❤️ love.md"]);
    index.db.close();
  });
});

describe("a process with the piece off beside one with it on (Codex review)", () => {
  it("leaves no row of text a note no longer holds, and the one on fills what it missed", () => {
    const root = vault("mixed", {
      ...NOTES,
      "pompom.yaml": "version: 1\nprivate_tags: [secret]\n",
      "Diary.md": "---\ntags: [secret]\n---\n# Diary\n\nThe 🦄 is mine.\n",
    });
    const cache = `${root}-cache`;
    // The one off is open first, and stays open while the one on fills the table.
    const off = new SearchIndex(new Vault(root), cache, { emoji: false });
    const on = open(root, true, cache);
    expect(paths(on, "unicorn")).toEqual(expect.arrayContaining(["Diary.md", "Private/Secret.md"]));
    expect(paths(on, "unicorn", { publicOnly: true })).toEqual([]);
    // The one off rewrites the private note in place, public now and without its emoji.
    writeFileSync(join(root, "Diary.md"), "# Diary\n\nPlain words now.\n");
    writeFileSync(join(root, "Plain.md"), "# Plain\n\nThe unicorn of my eye.\n");
    off.sync();
    // Before the one on syncs again: the formerly private emoji is found nowhere.
    expect(paths(on, "unicorn", { publicOnly: true })).toEqual(["Plain.md"]);
    expect(paths(on, "unicorn")).not.toContain("Diary.md");
    // A note holding emoji written by the same open process is filled at the next sync of the one on.
    writeFileSync(join(root, "Party.md"), "# Party\n\nCake 🎂 for all.\n");
    off.sync();
    off.db.close();
    on.sync();
    expect(paths(on, "birthday")).toEqual(["Party.md"]);
    expect(paths(on, "rocket")).toContain("Launch day.md");
    on.db.close();
  });
});

describe("the emoji table never leaves the index", () => {
  it("is written by the index and read by search's matching alone, never for text to show or send", () => {
    // Passages, hover text and Ask's context are built from the note's own paragraphs: nothing but
    // these files names the table, so its code words cannot reach a screen, a caller or a model.
    const root = join(__dirname, "..", "..", "..", "..");
    const users = execFileSync(
      "grep",
      [
        "-rl",
        "--include=*.ts",
        "--include=*.tsx",
        "--exclude-dir=node_modules",
        "--exclude-dir=dist",
        "emoji_fts",
        "packages",
        "apps",
      ],
      { cwd: root, encoding: "utf8" },
    )
      .trim()
      .split("\n")
      .filter((p) => !p.endsWith(".test.ts"))
      .sort();
    expect(users).toEqual([
      "packages/core/src/search/search.ts",
      "packages/core/src/search/store.ts",
    ]);
  });
});

it("indexes an icon twice by name and finds a text heart only when it is an icon", () => {
  const [all, , , title] = emojiColumns(["Launch"], [], "🚀");
  expect(all.match(/emo1f680/g)).toHaveLength(2);
  expect(title).toContain("emo1f680");
  expect(emojiColumns(["🚀 Launch"], [], "🚀")[0].match(/emo1f680/g)).toHaveLength(2);
  expect(emojiColumns([], ["❤"])).toEqual(["", "", "", ""]);
  expect(emojiColumns([], [], "❤")[3]).toContain("emo2764");
});
