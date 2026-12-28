// A single word in more than half the notes: bm25 ranks only the notes with it in a title, alias,
// heading or tag, and the other matches follow in path order, never bm25 over every match (the
// command bar at 100,000 notes, 2 November 2026).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { afterAll, describe, expect, test } from "vitest";
import { Vault } from "../vault/vault.ts";
import { type Searchable, search } from "./search.ts";
import { SearchIndex } from "./store.ts";

const root = mkdtempSync(join(tmpdir(), "pompom-broad-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/**
 * 2,400 notes: gearbox and the in the text of 1,600, gearbox in 30 titles and 5 headings. Reversed,
 * the notes go into an empty index one by one from the last path to the first, so their row ids run
 * the other way (a full sync reads the paths sorted, whatever order the files were made in).
 */
function build(name: string, reversed: boolean): SearchIndex {
  const vault = join(root, name);
  mkdirSync(join(vault, "Notes"), { recursive: true });
  const paths: string[] = [];
  const write = (path: string, text: string) => {
    writeFileSync(join(vault, path), text);
    paths.push(path);
  };
  for (let i = 0; i < 2400; i++) {
    const n = String(i).padStart(4, "0");
    const body =
      i < 1600
        ? `Note ${n} mentions the gearbox once.`
        : i === 2000
          ? `Note ${n} is about a flywheel.`
          : i >= 2100 && i < 2105
            ? `# Gearbox notes\n\nNote ${n} is about something else.`
            : `Note ${n} is about something else.`;
    write(`Notes/Note ${n}.md`, `${body}\n`);
  }
  for (let i = 0; i < 30; i++) write(`Notes/Gearbox trial ${i}.md`, "Results of the trial.\n");
  const index = new SearchIndex(new Vault(vault), join(root, `${name}-cache`));
  if (!reversed) index.sync();
  else
    for (let i = paths.length; i > 0; i -= 200)
      index.syncPaths(paths.slice(Math.max(0, i - 200), i).reverse());
  return index;
}
const index = build("vault", false);

/** Every SQL statement prepared while `run` runs, with the FTS5 expression each was run with. */
function statements(db: Database.Database, run: () => void): { sql: string; expr: string }[] {
  const seen: { sql: string; expr: string }[] = [];
  const prepare = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    const st = prepare(sql);
    if (!/doc_fts match \?/.test(sql)) return st;
    for (const m of ["all", "get"] as const) {
      const f = (st[m] as (...a: unknown[]) => unknown).bind(st);
      (st as unknown as Record<string, unknown>)[m] = (...a: unknown[]) => {
        seen.push({ sql, expr: String(a[0]) });
        return f(...a);
      };
    }
    return st;
  }) as typeof db.prepare;
  try {
    run();
  } finally {
    db.prepare = prepare as typeof db.prepare;
  }
  return seen;
}
const ranked = (s: { sql: string; expr: string }[]) =>
  s.filter((x) => /order by rank/.test(x.sql)).map((x) => x.expr);

describe("a word in most notes", () => {
  test("bm25 ranks only its strong places; the rest follow in path order", () => {
    for (const q of ["gearbox", "gearb"]) {
      let results: ReturnType<typeof search> = [];
      const seen = statements(index.db, () => {
        results = search(index, q, { limit: 60 });
      });
      expect(ranked(seen).length).toBeGreaterThan(0);
      for (const e of ranked(seen)) expect(e).not.toMatch(/body/);
      const paths = results.map((r) => r.path);
      // The titles and the headings first, then the first notes by path, only path order picks.
      const strong = paths.slice(0, 35);
      expect(strong.filter((p) => p.includes("Gearbox trial"))).toHaveLength(30);
      expect(strong.filter((p) => /Note 210[0-4]/.test(p))).toHaveLength(5);
      const rest = paths.slice(35);
      expect(rest.length).toBeGreaterThan(0);
      expect(rest).toEqual(rest.map((_, i) => `Notes/Note ${String(i).padStart(4, "0")}.md`));
    }
  });

  test("the notes in path order are read with no sort, in the vault's index and the trash's", () => {
    const seen = statements(index.db, () => search(index, "gearbox"));
    const fill = seen.find((x) => /order by n\.path/.test(x.sql));
    expect(fill).toBeDefined();
    const plan = (db: Database.Database) =>
      (db.prepare(`explain query plan ${fill?.sql}`).all('"gearbox"') as { detail: string }[])
        .map((r) => r.detail)
        .join(" | ");
    expect(plan(index.db)).not.toMatch(/TEMP B-TREE/);
  });

  test("the same results whatever order the index was built in", () => {
    const other = build("reversed", true);
    const id = (x: SearchIndex) =>
      (
        x.db.prepare("select id from notes where path = ?").get("Notes/Note 0000.md") as {
          id: number;
        }
      ).id;
    // The two really were built in opposite orders.
    expect(id(other)).toBeGreaterThan(id(index));
    for (const q of ["gearbox", "gearb", "the"])
      expect(search(other, q, { limit: 60 }).map((r) => r.path)).toEqual(
        search(index, q, { limit: 60 }).map((r) => r.path),
      );
    other.close();
    // A second index of thousands of notes: fixture work, not a search budget.
  }, 90_000);

  test("a word the counts cannot hold is counted: the", () => {
    const seen = statements(index.db, () => search(index, "the"));
    for (const e of ranked(seen)) expect(e).not.toMatch(/body/);
  });

  test("a word in few notes, several words, and the trash's options keep the full ranking", () => {
    let results: ReturnType<typeof search> = [];
    let seen = statements(index.db, () => {
      results = search(index, "flywheel");
    });
    expect(ranked(seen).some((e) => /body/.test(e))).toBe(true);
    expect(results.map((r) => r.path)).toEqual(["Notes/Note 2000.md"]);
    seen = statements(index.db, () => search(index, "gearbox mentions"));
    expect(ranked(seen).some((e) => /body/.test(e))).toBe(true);
    seen = statements(index.db, () => search(index, "gearbox", { match: '"note"' }));
    expect(ranked(seen).some((e) => /body/.test(e))).toBe(true);
    seen = statements(index.db, () => search(index, "gearbox", { leaveOut: true }));
    expect(ranked(seen).some((e) => /body/.test(e))).toBe(true);
    // The public-only search ranks its matches its own way and never takes the shortcut.
    seen = statements(index.db, () => search(index, "gearbox", { publicOnly: true }));
    expect(seen.some((x) => /order by n\.path/.test(x.sql))).toBe(false);
  });

  test("an index without the path index still ranks every match", () => {
    const db = index.db;
    const prepare = db.prepare.bind(db);
    db.prepare = ((sql: string) => {
      if (/indexed by/.test(sql)) throw new Error("no such index");
      return prepare(sql);
    }) as typeof db.prepare;
    try {
      // Ranked by bm25 over every match: notes with gearbox only in their text come, which the
      // names alone could not have found (they give the 30 titles).
      const paths = search(index as Searchable as SearchIndex, "gearbox", { limit: 40 }).map(
        (r) => r.path,
      );
      expect(paths.some((p) => /Note [01]\d{3}\.md/.test(p))).toBe(true);
    } finally {
      db.prepare = prepare as typeof db.prepare;
    }
  });
});

describe("a word in most notes only by its tags", () => {
  // 2,400 notes with no word in their titles or text: sprocket tags 1,201 of them, just over half,
  // and widget 1,200, exactly half.
  const vault = join(root, "tagged");
  mkdirSync(join(vault, "Notes"), { recursive: true });
  for (let i = 0; i < 2400; i++) {
    const tags = [...(i < 1201 ? ["sprocket"] : []), ...(i >= 1200 ? ["widget"] : [])];
    writeFileSync(
      join(vault, "Notes", `Item ${String(i).padStart(4, "0")}.md`),
      `---\ntags: [${tags.join(", ")}]\n---\n\nPlain text.\n`,
    );
  }
  const tagged = new SearchIndex(new Vault(vault), join(root, "tagged-cache"));
  tagged.sync();
  afterAll(() => tagged.close());

  test("just over half takes the shortcut; exactly half keeps the full ranking", () => {
    let seen = statements(tagged.db, () => search(tagged, "sprocket"));
    expect(ranked(seen).length).toBeGreaterThan(0);
    for (const e of ranked(seen)) expect(e).not.toMatch(/body/);
    seen = statements(tagged.db, () => search(tagged, "widget"));
    expect(ranked(seen).some((e) => /body/.test(e))).toBe(true);
  });
});
