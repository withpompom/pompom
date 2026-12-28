// Completion's six additions read facts from each note (docs/completion-plan.md, sections 15.2 to
// 15.5 and 15.7): what a note gives, the Pinyin keys of a term, and the index's tables, their
// running totals, their privacy and the background fill that works them out for older indexes.
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";
import { parseNote } from "../markdown/parse.ts";
import { policyRevision } from "../privacy/classify.ts";
import { pinyinKeys, readingsOf } from "../spell/pinyin.ts";
import { Vault } from "../vault/vault.ts";
import { longFormFor, noteFacts } from "./facts.ts";
import { SearchIndex } from "./store.ts";

const dir = mkdtempSync(join(tmpdir(), "pompom-facts-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const facts = (text: string, path = "Note.md") => noteFacts(parseNote(path, text));

describe("what a note gives", () => {
  it("gives each tag whole and by each part after a slash, in lower case", () => {
    const f = facts("---\ntags: [Project/Pompom]\n---\nSome text #pro-tips here.\n");
    expect(f.tags).toEqual(
      expect.arrayContaining([
        { tag: "Project/Pompom", part: "project/pompom" },
        { tag: "Project/Pompom", part: "pompom" },
        { tag: "pro-tips", part: "pro-tips" },
      ]),
    );
    expect(f.tags).toHaveLength(3);
  });

  it("gives no tag where the parser reads none", () => {
    expect(facts("中文#tag and #123 and `#code`\n").tags).toEqual([]);
  });

  it("gives every key, and plain values with their kind, one level of list, tags left out", () => {
    const f = facts(
      [
        "---",
        "status: draft",
        'year: "2026"',
        "count: 3",
        "done: false",
        "due: 2026-11-04",
        "people: [Mei, Me, Mei]",
        "nested: {a: 1}",
        `long: ${"x".repeat(81)}`,
        "tags: [work]",
        "---",
        "Body.",
      ].join("\n"),
    );
    const rows = f.props.map((p) => `${p.key}|${p.kind}|${p.value}`).sort();
    expect(rows).toEqual(
      [
        "count|key|null",
        "count|number|3",
        "done|bool|false",
        "done|key|null",
        "due|date|2026-11-04",
        "due|key|null",
        "long|key|null",
        "nested|key|null",
        "people|key|null",
        "people|text|Me",
        "people|text|Mei",
        "status|key|null",
        "status|text|draft",
        "tags|key|null",
        "year|key|null",
        "year|text|2026",
      ].sort(),
    );
  });

  it("gives Chinese names of notes and names jieba finds in your prose, never ordinary words", () => {
    const f = facts(
      "叶文洁在红岸基地工作，后来去了北京。刘慈欣写了三体。我们讨论了这个问题。叶文洁回来了。\n",
      "三体.md",
    );
    const byTerm = Object.fromEntries(f.zh.map((z) => [z.term, z]));
    expect(byTerm["叶文洁"]?.uses).toBe(2);
    expect(byTerm["刘慈欣"]?.person).toBe(true);
    expect(byTerm["北京"]).toBeDefined();
    expect(byTerm["三体"]?.named).toBe(true);
    for (const w of ["我们", "问题", "这个", "讨论", "工作"]) expect(byTerm[w]).toBeUndefined();
    // Words jieba put together itself are kept as found, for step 13 to judge: new names among
    // them and ordinary Chinese too (Codex, 4 November 2026).
    expect(byTerm["叶文洁"]?.found).toBe(true);
    expect(byTerm["刘慈欣"]?.found).toBe(false);
    expect(byTerm["三体"]?.found).toBe(false);
    const found = Object.fromEntries(
      facts("杨过和小龙女。王一博说超棒！\n").zh.map((z) => [z.term, z.found]),
    );
    expect(found).toMatchObject({ 杨过: true, 小龙女: false });
  });

  it("gives no prose facts from a note that is not your words, but its name still counts", () => {
    const f = facts(
      "---\nsource: https://example.com/a\n---\n叶文洁 NPM world model (WM)\n",
      "Clips/叶文洁.md",
    );
    expect(f.abbrevs).toEqual([]);
    expect(f.caps).toEqual([]);
    expect(f.zh.map((z) => z.term)).toEqual(["叶文洁"]);
    expect(f.zh[0]?.named).toBe(true);
  });

  it("gives words in capitals for Pinyin to leave alone, not code or links", () => {
    const f = facts("Run NPM and SSH, then `TBD` and [[BTW]] and AI. 我用GPU连接，ABCdef\n");
    expect(f.caps.map((c) => c.word).sort()).toEqual(["gpu", "npm", "ssh"]);
  });

  it("finds abbreviations forwards, backwards, with full-width brackets and Chinese long forms", () => {
    const f = facts(
      [
        "We train a world model (WM) first.",
        "The Department of Energy (DOE) funds it.",
        "Large language models (LLMs) help.",
        "Then WM (world model) again.",
        "大语言模型（LLM）很强。",
        "A small thing（ST）here.",
        "我们的GM（general model）不错。",
        "",
        "## Heading model (HM)",
        "",
        "See [[Some note]] (SN) and random words (XYZ).",
        "",
        "A [reference model][rm] (RM) here.",
        "",
        "[rm]: https://example.com",
      ].join("\n"),
    );
    const rows = f.abbrevs.map((a) => `${a.short}=${a.long}${a.zh ? " zh" : ""}×${a.uses}`).sort();
    expect(rows).toEqual(
      [
        "DOE=Department of Energy×1",
        "GM=general model×1",
        "LLM=Large language models×1",
        "LLM=大语言模型 zh×1",
        "ST=small thing×1",
        "WM=world model×2",
      ].sort(),
    );
  });

  it("matches initials with function words giving a letter or skipped, never at the ends", () => {
    expect(longFormFor(["the", "Department", "of", "Energy"], "DOE", false)).toBe(
      "Department of Energy",
    );
    expect(longFormFor(["the", "Department", "of", "Energy"], "DE", false)).toBe(
      "Department of Energy",
    );
    expect(longFormFor(["the", "model"], "TM", false)).toBeUndefined();
    expect(longFormFor(["world", "model", "thing"], "WM", true)).toBeUndefined();
  });
});

describe("Pinyin keys", () => {
  const keys = (t: string, person = false) =>
    pinyinKeys(t, { person }).map((k) => `${k.kind}:${k.key}`);

  it("finds a name by its initials and its full Pinyin, and where the last syllable begins", () => {
    expect(keys("叶文洁")).toEqual(expect.arrayContaining(["f:yewenjie", "i:ywj"]));
    const full = pinyinKeys("叶文洁").find((k) => k.key === "yewenjie");
    expect(full?.last).toBe(5);
  });

  it("reads each character's other readings too, and surnames as surnames", () => {
    expect(keys("重庆")).toEqual(expect.arrayContaining(["f:chongqing", "f:zhongqing"]));
    expect(readingsOf("曾国藩", { person: true })[1]).toEqual(["zeng", "guo", "fan"]);
    expect(keys("单田芳", true)).toEqual(expect.arrayContaining(["f:shantianfang", "i:stf"]));
  });

  it("takes v or u for ü, one or two letters for zh, ch and sh, and no two-letter initials", () => {
    expect(keys("吕布")).toEqual(expect.arrayContaining(["f:lvbu", "f:lubu"]));
    expect(keys("吕布").some((k) => k.startsWith("i:"))).toBe(false);
    expect(keys("张小明")).toEqual(expect.arrayContaining(["i:zxm", "i:zhxm"]));
  });

  it("keeps at most eight readings and nothing for terms outside two to four characters", () => {
    expect(readingsOf("行行行行").length).toBeLessThanOrEqual(8);
    expect(pinyinKeys("叶")).toEqual([]);
    expect(pinyinKeys("中华人民共和国")).toEqual([]);
  });
});

function makeVault(name: string, files: Record<string, string>) {
  const root = join(dir, name);
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  const cache = join(dir, `${name}-cache`);
  return { root, cache, open: () => new SearchIndex(new Vault(root), cache) };
}

/** Every total worked out again from the per-note rows, to compare with the triggers' totals. */
function fromScratch(db: Database.Database) {
  const q = (sql: string) => db.prepare(sql).all();
  return {
    tags: q(
      "select part, tag, count(*) notes, sum(pub) pub_notes from note_tags group by part, tag order by part, tag",
    ),
    kept: q("select part, tag, notes, pub_notes from tag_totals order by part, tag"),
    props: q(
      "select key, kind, value, count(*) notes, sum(pub) pub_notes from note_props group by key, kind, value order by 1, 2, 3",
    ),
    keptProps: q("select key, kind, value, notes, pub_notes from prop_totals order by 1, 2, 3"),
    zh: q(
      "select term, count(*) notes, sum(pub) pub_notes, sum(uses) uses, sum(uses * pub) pub_uses from zh_terms group by term order by term",
    ),
    keptZh: q("select term, notes, pub_notes, uses, pub_uses from zh_totals order by term"),
  };
}

describe("the facts' tables in the index", () => {
  it("keeps running totals that agree with a count from scratch after privacy changes", () => {
    const v = makeVault("totals", {
      "A.md": "---\nstatus: draft\ntags: [work]\n---\n叶文洁说过。叶文洁 ABC #project/pompom\n",
      "B.md": "---\nstatus: draft\n---\n叶文洁又来了。 #work\n",
      "C.md": "---\nstatus: done\n---\nPlain #health\n",
      "Private/D.md": "---\nstatus: secret-status\n---\n叶文洁 #work\n",
    });
    writeFileSync(join(v.root, "pompom.yaml"), "version: 1\nprivate_tags: []\n");
    const index = v.open();
    index.sync();
    const db = new Database(join(v.cache, "index.db"), { readonly: true });
    let s = fromScratch(db);
    expect(s.kept).toEqual(s.tags);
    expect(s.keptProps).toEqual(s.props);
    expect(s.keptZh).toEqual(s.zh);
    const work = db.prepare("select notes, pub_notes from tag_totals where part = 'work'").get();
    expect(work).toEqual({ notes: 3, pub_notes: 2 });
    const secret = db
      .prepare("select notes, pub_notes from prop_totals where value = 'secret-status'")
      .get();
    expect(secret).toEqual({ notes: 1, pub_notes: 0 });

    // A private tag in settings: B (tagged work) and A become private at once.
    writeFileSync(join(v.root, "pompom.yaml"), "version: 1\nprivate_tags: [work]\n");
    index.sync();
    s = fromScratch(db);
    expect(s.kept).toEqual(s.tags);
    expect(s.keptProps).toEqual(s.props);
    expect(s.keptZh).toEqual(s.zh);
    expect(db.prepare("select pub_notes from tag_totals where part = 'pompom'").get()).toEqual({
      pub_notes: 0,
    });
    expect(db.prepare("select pub_notes from zh_totals where term = '叶文洁'").get()).toEqual({
      pub_notes: 0,
    });
    // Every table a restricted caller reads by pub follows the note, words in capitals too.
    expect(
      db
        .prepare(
          "select count(*) n from zh_block z join notes n on n.id = z.note where z.pub = 1 and n.private != 0",
        )
        .get(),
    ).toEqual({ n: 0 });
    expect(db.prepare("select pub from zh_block where word = 'abc'").all()).toEqual([{ pub: 0 }]);

    // A note deleted: its rows and its share of the totals go.
    unlinkSync(join(v.root, "C.md"));
    index.sync();
    s = fromScratch(db);
    expect(s.kept).toEqual(s.tags);
    expect(db.prepare("select 1 from tag_totals where part = 'health'").get()).toBeUndefined();
    expect(db.prepare("select 1 from prop_totals where value = 'done'").get()).toBeUndefined();
    db.close();
    index.close();
  });

  it("judges an older index's notes again under today's test for the Private folder, before anyone reads by it", () => {
    // Its own name on this disk; a Mac OS Extended disk opens Private by it (21 December 2026).
    const v = makeVault("folder-rule", {
      "Pri\u200dvate/A.md": "Secret words\n",
      "pompom.yaml": "private_tags: []\n",
      "B.md": "Plain\n",
    });
    v.open().sync();
    const db = new Database(join(v.cache, "index.db"));
    const held = () => db.prepare("select path, private, own from notes order by path").all();
    const right = held();
    expect(right).toMatchObject([
      { path: "B.md", private: 0 },
      { private: 1, own: 1 },
    ]);
    // As a version before the change left it, also one run again after this one: judged public,
    // under the tags alone.
    const tags = createHash("sha256").update("[]").digest("hex").slice(0, 16);
    db.exec(
      `update notes set private = 0, own = 0; update meta set v = '${tags}' where k = 'privacy'`,
    );
    const index = v.open();
    expect(index.policyRevision()).not.toBe(policyRevision([]));
    index.sync();
    expect(held()).toEqual(right);
    expect(index.policyRevision()).toBe(policyRevision([]));
    db.close();
  });

  it("drops a term's Pinyin keys when no note holds it any more", () => {
    const v = makeVault("keys", { "A.md": "叶文洁说过。\n" });
    const index = v.open();
    index.sync();
    const db = new Database(join(v.cache, "index.db"), { readonly: true });
    expect(db.prepare("select count(*) n from zh_keys where term = '叶文洁'").get()).not.toEqual({
      n: 0,
    });
    writeFileSync(join(v.root, "A.md"), "Nothing here now.\n");
    index.sync();
    expect(db.prepare("select count(*) n from zh_keys where term = '叶文洁'").get()).toEqual({
      n: 0,
    });
    db.close();
    index.close();
  });

  it("fills an older index in the background, newest first, and takes up where it stopped", () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 40; i++)
      files[`N${String(i).padStart(2, "0")}.md`] = `Note ${i} #tag${i}\n`;
    const v = makeVault("fill", files);
    let index = v.open();
    index.sync();
    index.close();
    // As an index made before the facts' tables: they are gone, and so is their version.
    const w = new Database(join(v.cache, "index.db"));
    for (const t of ["facts_filled", "note_tags", "tag_totals", "note_props", "prop_totals"])
      w.exec(`drop table ${t}`);
    w.exec("delete from meta where k = 'facts'");
    // Times set so the order is known: N39 newest.
    const put = w.prepare("update notes set mtime = ? where path = ?");
    for (let i = 0; i < 40; i++) put.run(1000 + i, `N${String(i).padStart(2, "0")}.md`);
    w.close();

    index = v.open();
    expect(index.factsProgress()).toEqual({ filled: 0, notes: 40 });
    // With no time at all, one note at a time: a save never waits for more than one.
    for (let i = 0; i < 5; i++)
      expect(index.fillFacts({ ms: 0 })).toEqual({ filled: 1, left: 39 - i, swept: false });
    const db = new Database(join(v.cache, "index.db"), { readonly: true });
    const filled = () =>
      (
        db
          .prepare(
            "select n.path from facts_filled f join notes n on n.id = f.note order by n.path",
          )
          .all() as { path: string }[]
      ).map((r) => r.path);
    expect(filled()).toEqual(["N35.md", "N36.md", "N37.md", "N38.md", "N39.md"]);
    // Interrupted: a new connection takes up where the last stopped, without redoing any.
    index.close();
    index = v.open();
    for (let i = 0; i < 5; i++)
      expect(index.fillFacts({ ms: 0 })).toEqual({ filled: 1, left: 34 - i, swept: false });
    expect(filled()).toHaveLength(10);
    expect(filled()).toContain("N30.md");
    let left = 30;
    while (left > 0) left = index.fillFacts({ ms: 50 }).left;
    expect(index.factsProgress()).toEqual({ filled: 40, notes: 40 });
    // Done: asked again, it scans nothing and fills nothing.
    expect(index.fillFacts({ ms: 50 })).toEqual({ filled: 0, left: 0, swept: true });
    const s = fromScratch(db);
    expect(s.kept).toEqual(s.tags);
    expect(db.prepare("select notes from tag_totals where part = 'tag7'").get()).toEqual({
      notes: 1,
    });
    db.close();
    index.close();
  });

  // This fixture needs POSIX permission bits; Windows uses access lists.
  it.skipIf(process.platform === "win32")(
    "tries a note it could not read again on a later fill",
    () => {
      const v = makeVault("unreadable", { "A.md": "One #one\n", "B.md": "Two #two\n" });
      let index = v.open();
      index.sync();
      index.close();
      const w = new Database(join(v.cache, "index.db"));
      w.exec("delete from meta where k = 'facts'");
      w.close();
      chmodSync(join(v.root, "A.md"), 0o000);
      index = v.open();
      try {
        expect(index.fillFacts({ ms: 50 })).toEqual({ filled: 1, left: 1, swept: true });
      } finally {
        chmodSync(join(v.root, "A.md"), 0o644);
      }
      // Readable again: an ordinary sync sees nothing changed, and the next fill takes it.
      index.sync();
      expect(index.fillFacts({ ms: 50 })).toEqual({ filled: 1, left: 0, swept: true });
      expect(index.factsProgress()).toEqual({ filled: 2, notes: 2 });
      index.close();
    },
  );

  // This fixture needs POSIX permission bits; Windows uses access lists.
  it.skipIf(process.platform === "win32")(
    "counts what is left from the index, whichever connection filled or reindexed a note",
    () => {
      const v = makeVault("two-connections", {
        "A.md": "One #one\n",
        "B.md": "Two #two\n",
        "C.md": "Three #three\n",
      });
      let index = v.open();
      index.sync();
      index.close();
      const w = new Database(join(v.cache, "index.db"));
      w.exec("delete from meta where k = 'facts'");
      w.close();
      chmodSync(join(v.root, "A.md"), 0o000);
      const worker = v.open();
      const reader = v.open();
      try {
        worker.fillFacts({ ms: 0 });
      } finally {
        chmodSync(join(v.root, "A.md"), 0o644);
      }
      writeFileSync(join(v.root, "A.md"), "One again #one\n");
      reader.syncPaths(["A.md"]);
      let left = 1;
      for (let i = 0; i < 10 && left > 0; i++) left = worker.fillFacts({ ms: 50 }).left;
      expect(worker.factsProgress()).toEqual({ filled: 3, notes: 3 });
      worker.close();
      reader.close();
      index = v.open();
      index.close();
    },
  );

  it("leaves a note changed on disk since it was indexed to the next sync", () => {
    const v = makeVault("changed", { "A.md": "Old #old\n", "B.md": "Other #other\n" });
    let index = v.open();
    index.sync();
    index.close();
    const w = new Database(join(v.cache, "index.db"));
    w.exec("delete from meta where k = 'facts'");
    w.close();
    writeFileSync(join(v.root, "A.md"), "New #new\n");
    index = v.open();
    const r = index.fillFacts({ ms: 50 });
    expect(r).toEqual({ filled: 1, left: 1, swept: true });
    index.sync();
    const db = new Database(join(v.cache, "index.db"), { readonly: true });
    expect(db.prepare("select part from tag_totals order by part").all()).toEqual([
      { part: "new" },
      { part: "other" },
    ]);
    expect(index.factsProgress()).toEqual({ filled: 2, notes: 2 });
    db.close();
    index.close();
  });
});

describe("the tags property in any capitals (review of hunt P)", () => {
  it("is tags, never an ordinary property's values", () => {
    const f = facts("---\nTags: [work, health]\nTAG: home\n---\nText.\n");
    expect(f.props.filter((p) => p.kind !== "key")).toEqual([]);
    expect(f.props.map((p) => p.key).sort()).toEqual(["TAG", "Tags"]);
  });
});
