// The index's side of Pinyin (docs/completion-plan.md, 15.3): which terms letters find, their
// weights, the short Latin words that block them, and the public notes that hold a term.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Vault } from "../vault/vault.ts";
import { SearchIndex } from "./store.ts";

const dir = mkdtempSync(join(tmpdir(), "pompom-pinyin-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function opened(name: string, files: Record<string, string>) {
  const root = join(dir, name);
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  writeFileSync(join(root, "pompom.yaml"), "version: 1\nprivate_tags: []\n");
  const index = new SearchIndex(new Vault(root), join(dir, `${name}-cache`));
  index.sync();
  return index;
}

describe("Pinyin terms in the index", () => {
  const index = opened("terms", {
    "叶文洁.md": "她的故事。\n",
    "A.md": "我读了三体。三体很好。\n",
    "B.md": "三体的作者。\n",
    "Private/P.md": "红岸基地。红岸。红岸。\n",
    "Private/Q.md": "红岸又来了。\n",
    "C.md": "npm and npm again. NPM.\n",
  });

  it("finds a note's name by its initials and its full Pinyin, a begun last syllable too", () => {
    const by = (l: string, pub = false, full = false) =>
      index.factPinyin(l, pub, () => ({}), full).map((r) => r.term);
    expect(by("ywj")).toEqual(["叶文洁"]);
    expect(by("yewenjie")).toEqual(["叶文洁"]);
    expect(by("yewenj")).toEqual(["叶文洁"]);
    // An apostrophe means full Pinyin only: initials do not answer.
    expect(by("ywj", false, true)).toEqual([]);
    expect(by("yewenjie", false, true)).toEqual(["叶文洁"]);
    // Begun means past the last syllable's start: "yewen" is not yet into "jie".
    expect(by("yewen")).toEqual([]);
  });

  it("counts a term of prose used three times in two notes, and keeps private ones from a public note", () => {
    const rows = index.factPinyin("santi", false, () => ({}));
    expect(rows.map((r) => r.term)).toEqual(["三体"]);
    expect(rows[0]?.named).toBe(false);
    expect(index.factPinyin("hongan", false, () => ({})).map((r) => r.term)).toEqual(["红岸"]);
    expect(index.factPinyin("hongan", true, () => ({}))).toEqual([]);
  });

  it("weighs the note in front of you four times and the context twice", () => {
    const plain = index.factPinyin("santi", false, () => ({}))[0]?.weight ?? 0;
    const near =
      index.factPinyin("santi", false, () => ({ note: "A.md", context: ["B.md"] }))[0]?.weight ?? 0;
    expect(near).toBe(plain + 4 * 2 + 2 * 1);
  });

  it("asks for the context only once a term was found", () => {
    let asked = 0;
    index.factPinyin("zzzq", false, () => {
      asked++;
      return {};
    });
    expect(asked).toBe(0);
  });

  it("blocks a short Latin word of yours written twice, not counting the note's own copy", () => {
    expect(index.pinyinBlocked("npm", undefined, false)).toBe(true);
    expect(index.pinyinBlocked("ywj", undefined, false)).toBe(false);
  });

  it("lists the public notes that hold a term", () => {
    expect(index.pinyinNotes("三体").sort()).toEqual(["A.md", "B.md"]);
    expect(index.pinyinNotes("红岸")).toEqual([]);
  });
});

// Codex r3 (10 November 2026): the caps count rows read, so a busy prefix or duplicate readings
// give no answer rather than one chosen from part of the candidates, and no query reads the vault.
describe("Pinyin's limits count rows read", () => {
  const index = opened("limits", { "张三.md": "张三的笔记。\n", "Other.md": "别的。\n" });
  const id = (
    index.db.prepare("select id from notes where path = ?").get("Other.md") as { id: number }
  ).id;
  const term = index.db.prepare(
    "insert into zh_terms(note, term, uses, named, found, pub) values (?, ?, 1, 1, 0, 1)",
  );
  const key = index.db.prepare(
    "insert or ignore into zh_keys(key, kind, term, last) values (?, 'f', ?, ?)",
  );
  const by = (l: string) => index.factPinyin(l, false, () => ({})).map((r) => r.term);

  it("gives nothing when more keys begin with the letters than it reads", () => {
    expect(by("zhangsa")).toEqual(["张三"]);
    // Readings that go on past the letters (their last syllable starts later): never candidates,
    // but each one read. Over 256 of them is no answer, not a scan of the whole range.
    index.db.transaction(() => {
      for (let i = 0; i < 300; i++) key.run(`zhangsa${String(i).padStart(4, "0")}x`, `空${i}`, 10);
    })();
    expect(by("zhangsa")).toEqual([]);
  });

  it("gives nothing when a term's several readings fill the rows, however few terms they make", () => {
    index.db.transaction(() => {
      for (let i = 0; i < 40; i++) {
        term.run(id, `重${i}`);
        key.run(`chongq${String(i).padStart(2, "0")}`, `重${i}`, 3);
        key.run(`chongq${String(i).padStart(2, "0")}a`, `重${i}`, 3);
      }
    })();
    expect(by("chongq")).toEqual([]);
  });

  it("counts every kind and audience of row it reads: initials that go on, and the letters' own rows (Codex r4)", () => {
    const ikey = index.db.prepare(
      "insert or ignore into zh_keys(key, kind, term, last) values (?, 'i', ?, ?)",
    );
    index.db.transaction(() => {
      term.run(id, "叶文洁");
      key.run("yewenjie", "叶文洁", 5);
    })();
    expect(by("yewenj")).toEqual(["叶文洁"]);
    // Initials rows that begin with the letters are never candidates for full Pinyin, but are read.
    index.db.transaction(() => {
      for (let i = 0; i < 300; i++) ikey.run(`yewenj${String(i).padStart(4, "0")}`, `空i${i}`, 9);
    })();
    expect(by("yewenj")).toEqual([]);
    // Rows of exactly these letters with no totals here (as private-only terms read to the public).
    index.db.transaction(() => {
      for (let i = 0; i < 300; i++) ikey.run("hxq", `空h${i}`, 2);
      term.run(id, "华夏旗");
      ikey.run("hxq", "华夏旗", 2);
    })();
    expect(by("hxq")).toEqual([]);
  });

  it("reads a word's blocking rows and a term's public notes through their own indexes", () => {
    const plan = (sql: string, ...args: unknown[]) =>
      (index.db.prepare(`explain query plan ${sql}`).all(...args) as { detail: string }[])
        .map((r) => r.detail)
        .join("\n");
    expect(plan("select uses from zh_block where word = ? and pub = 1 limit 3", "npm")).toMatch(
      /zh_block_word_pub \(word=\? AND pub=\?\)/,
    );
    expect(
      plan(
        "select note from zh_terms z indexed by zh_terms_term where z.term = ? and z.found in (0, 1) and z.pub = 1 limit 8",
        "三体",
      ),
    ).toMatch(/term=\? AND found=\? AND pub=\?/);
  });
});
