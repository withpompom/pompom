import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, test, vi } from "vitest";
import * as resolve from "../links/resolve.ts";
import * as tasks from "../tasks/tasks.ts";
import { Vault } from "../vault/vault.ts";
import { PARSER_VERSION, SCHEMA_VERSION, SearchIndex } from "./store.ts";

const temps: string[] = [];
const stores: SearchIndex[] = [];
const open = (vault: Vault, cache: string) => {
  const store = new SearchIndex(vault, cache);
  stores.push(store);
  return store;
};
afterEach(() => {
  vi.restoreAllMocks();
  for (const store of stores.splice(0)) if (store.db.open) store.close();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const files = {
  "Daily/2026-10-24.md":
    "---\naliases: [Saturday]\n---\n# Walk\n\nMigration pelicans 世界模型. [[Other]] #walk\n\n- [ ] Remember the park",
  "Daily/2026-10-25.md": "Migration herons on Sunday.",
  "Daily/2028-02-29.md": "Migration on a leap day.",
  "Daily/2026-02-29.md": "Migration with an invalid day.",
  "Daily/2026-13-01.md": "Migration with an invalid month.",
  "Daily/Nested/2026-10-26.md": "Migration nested too deeply.",
  "Daily/Notes.md": "Migration without a date.",
  "Daily/2026-10-27.MD": "Migration with a differently cased extension.",
  "Archive/2026-10-24.md": "Migration in another folder.",
  "Other.md": "Migration 其他笔记. [[Saturday]]",
};
const expectedDays = Object.fromEntries(
  Object.keys(files).map((path) => [
    path,
    path === "Daily/2026-10-24.md"
      ? "2026-10-24"
      : path === "Daily/2026-10-25.md"
        ? "2026-10-25"
        : path === "Daily/2028-02-29.md"
          ? "2028-02-29"
          : null,
  ]),
);

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "pompom-store-migrate-"));
  temps.push(dir);
  const root = join(dir, "vault");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const vault = new Vault(root);
  const cache = join(dir, "cache");
  const store = open(vault, cache);
  expect(store.sync().failed).toEqual([]);
  store.setOrigin("Daily/2026-10-24.md", "Folio", true);
  store.setOrigin("Other.md", null, true);
  return { root, vault, cache, store, dir };
}

const columns = (db: Database.Database) =>
  (db.prepare("pragma table_info(notes)").all() as { name: string }[]).map((r) => r.name);
const schema = (db: Database.Database) =>
  (db.prepare("select v from meta where k = 'schema'").get() as { v: string }).v;
const days = (db: Database.Database) =>
  Object.fromEntries(
    (
      db.prepare("select path, day from notes order by path").all() as {
        path: string;
        day: string | null;
      }[]
    ).map((r) => [r.path, r.day]),
  );
const dayIndex = (db: Database.Database) =>
  db.prepare("select sql from sqlite_master where type = 'index' and name = 'notes_day'").get();
const ftsHits = (db: Database.Database) =>
  db
    .prepare("select rowid, rank from doc_fts where doc_fts match 'migration' order by rowid")
    .all();

// Build with the real store, then undo only the additions of schemas 21 to 24. The conditional also lets
// these tests run against the unmodified v20 store, failing on behaviour rather than setup.
function asV23(store: SearchIndex) {
  asV25(store);
  store.db.exec("drop index if exists notes_public_link; drop table if exists note_aliases");
  for (const c of ["link_key", "link_pub"])
    if (columns(store.db).includes(c)) store.db.exec(`alter table notes drop column ${c}`);
  store.db.prepare("update meta set v = '23' where k = 'schema'").run();
}

function asV22(store: SearchIndex) {
  asV23(store);
  store.db.exec(
    "drop table if exists pdf_fts; drop table if exists pdf_pages; drop table if exists pdf_docs",
  );
  const cols = (store.db.prepare("pragma table_info(files)").all() as { name: string }[]).map(
    (r) => r.name,
  );
  if (cols.includes("hash")) store.db.exec("alter table files drop column hash");
  store.db.prepare("update meta set v = '22' where k = 'schema'").run();
}

function asV21(store: SearchIndex) {
  asV22(store);
  for (const t of ["ins", "del", "upd"]) store.db.exec(`drop trigger if exists spell_total_${t}`);
  store.db.exec("drop table if exists spell_total; drop table if exists spell_total_pub");
  store.db.prepare("update meta set v = '21' where k = 'schema'").run();
}

function asV20(store: SearchIndex) {
  asV21(store);
  store.db.exec("drop index if exists notes_day");
  if (columns(store.db).includes("day")) store.db.exec("alter table notes drop column day");
  store.db.prepare("update meta set v = '20' where k = 'schema'").run();
  expect(schema(store.db)).toBe("20");
  expect(columns(store.db)).not.toContain("day");
}

// Include every table but 22's totals and 25's emoji table (filled after, by a sync), even FTS shadow tables and the id sequence. Only the new column and
// schema number may differ; all old note fields, origins and the other metadata must survive.
function contents(db: Database.Database) {
  const tables = db
    .prepare(
      "select name from sqlite_master where type = 'table' and name not like 'spell_total%' and name not like 'pdf_%' and name not like 'emoji_fts%' and name != 'note_aliases' and name != 'note_tables' and name != 'answer_cites' order by name",
    )
    .all() as { name: string }[];
  return Object.fromEntries(
    tables.map(({ name }) => {
      const fields =
        name === "notes"
          ? columns(db)
              .filter(
                (c) =>
                  c !== "day" &&
                  c !== "link_key" &&
                  c !== "link_pub" &&
                  c !== "icon" &&
                  c !== "own" &&
                  c !== "answer" &&
                  c !== "held",
              )
              .join(", ")
          : name === "files"
            ? "path, size, mtime, kind, folder, ftype"
            : "*";
      const where = name === "meta" ? " where k not in ('schema', 'emoji', 'emoji_at')" : "";
      const rows = db.prepare(`select ${fields} from "${name}"${where}`).all();
      return [name, rows];
    }),
  );
}

test("20 to 21 fills valid daily paths without rereading notes or changing existing rows", () => {
  const { vault, cache, store } = fixture();
  // Keep nonempty bookkeeping too, so a rebuild cannot masquerade as a migration.
  store.db.exec("insert into held values ('Held.md'); insert into failed values ('Failed.md');");
  store.db.exec("insert into pending_relink values ('unresolved');");
  asV20(store);
  const before = contents(store.db);
  const hits = ftsHits(store.db);
  expect(hits).toHaveLength(Object.keys(files).length);
  store.close();
  const read = vi.spyOn(vault, "readExact").mockImplementation(() => {
    throw new Error("migration must not read a note");
  });
  const scan = vi.spyOn(vault, "scan");
  const migrated = open(vault, cache);
  expect(schema(migrated.db)).toBe(SCHEMA_VERSION);
  expect(days(migrated.db)).toEqual(expectedDays);
  expect(contents(migrated.db)).toEqual(before);
  expect(ftsHits(migrated.db)).toEqual(hits);
  expect(read).not.toHaveBeenCalled();
  expect(scan).not.toHaveBeenCalled();
});

/** Each word's totals as the triggers keep them, and as summing every note's rows gives them. */
function totals(db: Database.Database) {
  const all = (sql: string) => db.prepare(sql).all();
  return {
    kept: all("select wk, uses from spell_total order by wk"),
    summed: all("select wk, sum(uses) uses from spell_words group by wk order by wk"),
    keptPub: all("select wk, uses from spell_total_pub order by wk"),
    summedPub: all(
      "select wk, sum(uses) uses from spell_words where pub = 1 group by wk order by wk",
    ),
  };
}
const expectTotals = (db: Database.Database) => {
  const t = totals(db);
  expect(t.kept.length).toBeGreaterThan(0);
  expect(t.kept).toEqual(t.summed);
  expect(t.keptPub).toEqual(t.summedPub);
};

test("21 to 22 works out each word's totals from the rows there, reading no note", () => {
  const { root, vault, cache, store } = fixture();
  mkdirSync(join(root, "Private"), { recursive: true });
  writeFileSync(join(root, "Private/Secret.md"), "Migration zanzibarian secrets.");
  expect(store.sync().failed).toEqual([]);
  const fresh = totals(store.db);
  asV21(store);
  const before = contents(store.db);
  store.close();
  const read = vi.spyOn(vault, "readExact").mockImplementation(() => {
    throw new Error("migration must not read a note");
  });
  const migrated = open(vault, cache);
  expect(schema(migrated.db)).toBe(SCHEMA_VERSION);
  expect(contents(migrated.db)).toEqual(before);
  expect(totals(migrated.db)).toEqual(fresh);
  expectTotals(migrated.db);
  // A word only a private note uses is in the vault's totals, never in the public ones.
  const pub = migrated.db.prepare("select 1 from spell_total_pub where wk = 'zanzibarian'").get();
  expect(pub).toBeUndefined();
  expect(
    migrated.db.prepare("select uses from spell_total where wk = 'zanzibarian'").get(),
  ).toEqual({ uses: 1 });
  expect(read).not.toHaveBeenCalled();
});

/** Schema 23's additions, as a fresh index has them. */
const pdfReady = (db: Database.Database) => {
  const cols = (db.prepare("pragma table_info(files)").all() as { name: string }[]).map(
    (r) => r.name,
  );
  const tables = (
    db
      .prepare("select name from sqlite_master where name in ('pdf_docs', 'pdf_pages', 'pdf_fts')")
      .all() as {
      name: string;
    }[]
  ).map((r) => r.name);
  return cols.includes("hash") && tables.length === 3;
};

test("22 to 23 adds a PDF's hash and its text's tables in place, reading no note", () => {
  const { root, vault, cache, store } = fixture();
  writeFileSync(join(root, "paper.pdf"), "%PDF-1.7\n");
  expect(store.sync().failed).toEqual([]);
  asV22(store);
  const before = contents(store.db);
  const hits = ftsHits(store.db);
  expect(pdfReady(store.db)).toBe(false);
  store.close();
  const read = vi.spyOn(vault, "readExact").mockImplementation(() => {
    throw new Error("migration must not read a note");
  });
  const migrated = open(vault, cache);
  expect(schema(migrated.db)).toBe(SCHEMA_VERSION);
  expect(pdfReady(migrated.db)).toBe(true);
  expect(contents(migrated.db)).toEqual(before);
  expect(ftsHits(migrated.db)).toEqual(hits);
  expect(read).not.toHaveBeenCalled();
  // The PDF is there to be hashed by the job.
  expect(migrated.pdfsWanting(1, "e").map((p) => p.path)).toEqual(["paper.pdf"]);
});

test("an index of schema 20 or 21 runs every step after it, not only its own (Codex)", () => {
  for (const back of [asV20, asV21]) {
    const { vault, cache, store } = fixture();
    back(store);
    store.close();
    const read = vi.spyOn(vault, "readExact").mockImplementation(() => {
      throw new Error("migration must not read a note");
    });
    const migrated = open(vault, cache);
    expect(schema(migrated.db)).toBe(SCHEMA_VERSION);
    expect(pdfReady(migrated.db)).toBe(true);
    expectTotals(migrated.db);
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
  }
});

test("each word's totals follow every change: an edit, a note gone, made private, held and let go", () => {
  const { root, store } = fixture();
  expectTotals(store.db);
  writeFileSync(join(root, "Other.md"), "Migration migration herons, and a heron. [[Saturday]]");
  store.sync();
  expectTotals(store.db);
  rmSync(join(root, "Daily/2026-10-25.md"));
  store.sync();
  expectTotals(store.db);
  mkdirSync(join(root, "Private"), { recursive: true });
  renameSync(join(root, "Other.md"), join(root, "Private/Other.md"));
  store.sync();
  expectTotals(store.db);
  expect(
    store.db.prepare("select 1 from spell_total_pub where wk = 'herons'").get(),
  ).toBeUndefined();
  // As a note held or failed has its rows turned not public, and let go turned back.
  const flip = store.db.prepare(
    "update spell_words set pub = ? where note = (select id from notes where path = 'Daily/2026-10-24.md')",
  );
  flip.run(0);
  expectTotals(store.db);
  expect(
    store.db.prepare("select 1 from spell_total_pub where wk = 'pelicans'").get(),
  ).toBeUndefined();
  expect(store.db.prepare("select uses from spell_total where wk = 'pelicans'").get()).toEqual({
    uses: 1,
  });
  flip.run(1);
  expectTotals(store.db);
});

test("opening a migrated index again makes no writes", () => {
  const { vault, cache, store } = fixture();
  asV20(store);
  store.close();
  const migrated = open(vault, cache);
  expect(schema(migrated.db)).toBe(SCHEMA_VERSION);
  const before = contents(migrated.db);
  const rows = migrated.db.prepare("select * from notes order by id").all();
  const index = dayIndex(migrated.db);
  migrated.close();
  const again = open(vault, cache);
  expect(again.db.prepare("select total_changes() as n").get()).toEqual({ n: 0 });
  expect(contents(again.db)).toEqual(before);
  expect(again.db.prepare("select * from notes order by id").all()).toEqual(rows);
  expect(dayIndex(again.db)).toEqual(index);
});

test("a throw after the first fill rolls back to 20 and the next open retries", () => {
  const { vault, cache, store } = fixture();
  asV20(store);
  const before = contents(store.db);
  const hits = ftsHits(store.db);
  store.close();
  // A throwing constructor cannot return its connection. Capture it for inspection and cleanup.
  const prepare = vi.spyOn(Database.prototype, "prepare");
  const realDayOfPath = tasks.dayOfPath;
  let calls = 0;
  const helper = vi.spyOn(tasks, "dayOfPath").mockImplementation((path) => {
    if (++calls === 2) {
      const db = prepare.mock.instances[0] as Database.Database;
      expect(db.inTransaction).toBe(true);
      // The first path may be an invalid date; count its update even when the day stays null.
      expect(db.prepare("select total_changes() as n").get()).toEqual({ n: 1 });
      throw new Error("interrupted day fill");
    }
    return realDayOfPath(path);
  });
  try {
    expect(() => new SearchIndex(vault, cache)).toThrow("interrupted day fill");
    expect(calls).toBe(2);
    const db = prepare.mock.instances[0] as Database.Database;
    expect(db.inTransaction).toBe(false);
    expect(schema(db)).toBe("20");
    expect(columns(db)).not.toContain("day");
    expect(dayIndex(db)).toBeUndefined();
    expect(contents(db)).toEqual(before);
    expect(ftsHits(db)).toEqual(hits);
  } finally {
    const db = prepare.mock.instances[0] as Database.Database | undefined;
    db?.close();
    prepare.mockRestore();
    helper.mockRestore();
  }
  const retried = open(vault, cache);
  expect(schema(retried.db)).toBe(SCHEMA_VERSION);
  expect(days(retried.db)).toEqual(expectedDays);
  expect(contents(retried.db)).toEqual(before);
  expect(ftsHits(retried.db)).toEqual(hits);
});

test.each([
  ["20", "old-parser"],
  ["19", PARSER_VERSION],
  ["99", PARSER_VERSION],
])("schema %s with parser %s still rebuilds", (version, parser) => {
  const { root, vault, cache, store } = fixture();
  asV20(store);
  store.db.prepare("update meta set v = ? where k = 'schema'").run(version);
  store.db.prepare("update meta set v = ? where k = 'parser'").run(parser);
  const origins = store.db.prepare("select * from origins order by path").all();
  store.close();
  writeFileSync(join(root, "Daily/2026-10-24.md"), "Freshly reparsed words.");
  const read = vi.spyOn(vault, "readExact");
  const rebuilt = open(vault, cache);
  expect(schema(rebuilt.db)).toBe(SCHEMA_VERSION);
  expect(columns(rebuilt.db)).toContain("day");
  expect(rebuilt.noteCount()).toBe(0);
  expect(ftsHits(rebuilt.db)).toEqual([]);
  expect(rebuilt.db.prepare("select * from origins order by path").all()).toEqual(origins);
  expect(rebuilt.db.prepare("select v from meta where k = 'parser'").get()).toEqual({
    v: PARSER_VERSION,
  });
  expect(rebuilt.sync().failed).toEqual([]);
  expect(read.mock.calls.map(([path]) => path)).toEqual(expect.arrayContaining(Object.keys(files)));
  expect(
    rebuilt.db.prepare("select rowid from doc_fts where doc_fts match 'reparsed'").all(),
  ).toHaveLength(1);
  expect(days(rebuilt.db)).toEqual(expectedDays);
});

test("a fresh build and a migrated index have the same ids, paths, days and partial index", () => {
  const { vault, cache, store, dir } = fixture();
  asV20(store);
  store.close();
  const migrated = open(vault, cache);
  const fresh = open(vault, join(dir, "fresh-cache"));
  expect(fresh.sync().failed).toEqual([]);
  const rows = (db: Database.Database) =>
    db.prepare("select id, path, day from notes order by id").all();
  expect(rows(migrated.db)).toHaveLength(Object.keys(files).length);
  expect(rows(fresh.db)).toEqual(rows(migrated.db));
  expect(days(fresh.db)).toEqual(expectedDays);
  expect(dayIndex(migrated.db)).toEqual({
    sql: "CREATE INDEX notes_day on notes(day) where day is not null",
  });
  expect(dayIndex(fresh.db)).toEqual(dayIndex(migrated.db));
});

test("renaming into and out of Daily updates day in the same note row", () => {
  const { root, store } = fixture();
  const row = (path: string) =>
    store.db.prepare("select id, day from notes where path = ?").get(path) as {
      id: number;
      day: string | null;
    };
  const before = row("Other.md");
  expect(before.day).toBeNull();
  renameSync(join(root, "Other.md"), join(root, "Daily/2026-10-31.md"));
  expect(store.sync().moved).toBe(1);
  expect(row("Daily/2026-10-31.md")).toEqual({ id: before.id, day: "2026-10-31" });
  renameSync(join(root, "Daily/2026-10-31.md"), join(root, "Other.md"));
  expect(store.sync().moved).toBe(1);
  expect(row("Other.md")).toEqual(before);
});

test("a cache another opener began on (the column there, still 20) migrates without failing", () => {
  const { vault, cache, store } = fixture();
  asV20(store);
  // As a second Pompom finds it after a first added the column under its lock: the version is
  // read again inside the write lock, and a column already there is not added twice.
  store.db.exec("alter table notes add column day text");
  store.close();
  const migrated = open(vault, cache);
  expect(schema(migrated.db)).toBe(SCHEMA_VERSION);
  expect(days(migrated.db)).toEqual(expectedDays);
  expect(dayIndex(migrated.db)).toBeTruthy();
});

test("notes are found by their id through an index, added to an index made before it", () => {
  const dir = mkdtempSync(join(tmpdir(), "pompom-note-id-"));
  temps.push(dir);
  const vault = join(dir, "vault");
  mkdirSync(vault);
  writeFileSync(join(vault, "A.md"), "---\nid: abc\n---\nA note with an id.");
  const cache = join(dir, "cache");
  const first = open(new Vault(vault), cache);
  first.sync();
  // An index from before: the index on ids is not there.
  first.db.exec("drop index notes_note_id");
  first.close();
  const again = open(new Vault(vault), cache);
  const plan = again.db
    .prepare("explain query plan select path from notes where note_id = ?")
    .all("abc") as { detail: string }[];
  expect(plan.map((p) => p.detail).join(" ")).toContain("notes_note_id");
  expect(again.db.prepare("select path from notes where note_id = ?").all("abc")).toEqual([
    { path: "A.md" },
  ]);
});

test("the resolver's generation moves whenever names may have changed", () => {
  const dir = mkdtempSync(join(tmpdir(), "pompom-names-gen-"));
  temps.push(dir);
  const vault = join(dir, "vault");
  mkdirSync(vault);
  writeFileSync(join(vault, "A.md"), "A note.");
  const store = open(new Vault(vault), join(dir, "cache"));
  store.sync();
  let at = store.namesGeneration();
  for (const change of [
    () => store.refreshNames(["A.md"]),
    () => store.resetResolver(),
    () => {
      writeFileSync(join(vault, "B.md"), "Another note.");
      store.sync();
    },
  ]) {
    change();
    expect(store.namesGeneration()).toBeGreaterThan(at);
    at = store.namesGeneration();
  }
});

test("a cache another opener began on (the hash column there, still 22) migrates without failing", () => {
  const { vault, cache, store } = fixture();
  asV22(store);
  store.db.exec("alter table files add column hash text");
  store.close();
  const migrated = open(vault, cache);
  expect(schema(migrated.db)).toBe(SCHEMA_VERSION);
  expect(pdfReady(migrated.db)).toBe(true);
});

test("two processes opening a cache of schema 20, 21, 22, 23, 25, 26, 27, 28 or 29 at once both reach the current schema, whole", async () => {
  for (const back of [asV20, asV21, asV22, asV23, asV25, asV26, asV27, asV28, asV29]) {
    const { root, cache, store } = fixture();
    back(store);
    store.close();
    const go = join(cache, "..", `go-${back.name}`);
    const child = () =>
      new Promise<{ code: number | null; out: string }>((resolve) => {
        const p = spawn(
          process.execPath,
          [
            "--import",
            "tsx",
            "--conditions=source",
            "--import",
            new URL("../../../../test/windows-child.ts", import.meta.url).href,
            join(import.meta.dirname, "store-open-child.ts"),
            root,
            cache,
            go,
          ],
          { stdio: ["ignore", "pipe", "inherit"] },
        );
        let out = "";
        p.stdout.on("data", (d) => (out += String(d)));
        p.on("close", (code) => resolve({ code, out }));
      });
    const both = [child(), child()];
    // Both started and waiting: let them open together.
    await new Promise((r) => setTimeout(r, 1500));
    writeFileSync(go, "");
    for (const r of await Promise.all(both))
      expect([back.name, r.code, r.out.trim()]).toEqual([back.name, 0, SCHEMA_VERSION]);
    const migrated = new SearchIndex(new Vault(root), cache);
    stores.push(migrated);
    expect(pdfReady(migrated.db)).toBe(true);
    expectTotals(migrated.db);
    // Schema 24's names, whole: every note keyed, every alias once.
    expect(
      migrated.db.prepare("select count(*) n from notes where link_key is null").get(),
    ).toEqual({ n: 0 });
    // Neither held nor failed here: public exactly when not private.
    expect(
      migrated.db.prepare("select count(*) n from notes where link_pub != (private = 0)").get(),
    ).toEqual({ n: 0 });
    expect(migrated.db.prepare("select key from note_aliases").all()).toEqual([
      { key: "saturday" },
    ]);
    // Schema 27's tables list and 28's answers' privacy, whole (Codex, 15 November 2026).
    expect(
      migrated.db.prepare("select 1 from sqlite_master where name = 'note_tables'").all(),
    ).toHaveLength(1);
    expect(columns(migrated.db)).toEqual(expect.arrayContaining(["own", "answer"]));
    expect(
      (migrated.db.prepare("pragma table_info(answer_cites)").all() as { name: string }[]).map(
        (c) => c.name,
      ),
    ).toContain("cite");
    expect(
      migrated.db.prepare("select count(*) n from files where path_key is null").get(),
    ).toEqual({ n: 0 });
    // And 29's name keys, every row's, with the index a folder's files are read by.
    expect(
      migrated.db.prepare("select count(*) n from files where name_key is null").get(),
    ).toEqual({ n: 0 });
    expect(
      migrated.db.prepare("select 1 from sqlite_master where name = 'files_folder_name'").all(),
    ).toHaveLength(1);
  }
}, 180_000);

test("23 to 24 adds a restricted reader's names in place, keyed as the resolver keys them, reading no note", () => {
  const { root, vault, cache, store } = fixture();
  // A name in NFD on disk, linked in NFC: SQLite's lower() would neither fold the É nor compose it.
  const nfd = "E\u0301te\u0301.md";
  writeFileSync(join(root, nfd), "---\naliases: [Été long, ÉTÉ long]\n---\nSummer.");
  mkdirSync(join(root, "Private"), { recursive: true });
  writeFileSync(join(root, "Private", "Hush.md"), "---\naliases: [Hidden]\n---\nNot yours.");
  expect(store.sync().failed).toEqual([]);
  const fresh = {
    keys: store.db.prepare("select path, link_key, link_pub from notes order by path").all(),
    aliases: store.db.prepare("select note, key, pub from note_aliases order by note, key").all(),
  };
  asV23(store);
  const before = contents(store.db);
  store.close();
  const read = vi.spyOn(vault, "readExact").mockImplementation(() => {
    throw new Error("migration must not read a note");
  });
  const migrated = open(vault, cache);
  expect(schema(migrated.db)).toBe(SCHEMA_VERSION);
  expect(contents(migrated.db)).toEqual(before);
  expect(read).not.toHaveBeenCalled();
  read.mockRestore();
  // The same rows a fresh build writes.
  expect(
    migrated.db.prepare("select path, link_key, link_pub from notes order by path").all(),
  ).toEqual(fresh.keys);
  expect(
    migrated.db.prepare("select note, key, pub from note_aliases order by note, key").all(),
  ).toEqual(fresh.aliases);
  const names = migrated.publicNames();
  expect(names.notes("été")).toHaveLength(1);
  expect(names.aliases("été long")).toEqual(names.notes("été"));
  expect(names.aliases("hidden")).toEqual([]);
  expect(names.notes("hush")).toEqual([]);
  // [[été]] and its alias, typed in NFC, reach the NFD file for a restricted reader after the upgrade.
  const visible = (p: string) => !p.startsWith("Private/");
  const resolver = migrated.resolver();
  for (const target of ["été", "Été", "ÉTÉ LONG", "été long"])
    expect([target, resolver.resolveTarget(target, "Other.md", false, visible, names).to]).toEqual([
      target,
      nfd,
    ]);
  expect(resolver.resolveTarget("Hidden", "Other.md", false, visible, names).to).toBe(null);
});

test("a throw while filling 24's names rolls back to 23 and the next open retries", () => {
  const { vault, cache, store } = fixture();
  const fresh = {
    keys: store.db.prepare("select path, link_key, link_pub from notes order by path").all(),
    aliases: store.db.prepare("select note, key, pub from note_aliases order by note, key").all(),
  };
  asV23(store);
  const before = contents(store.db);
  const hits = ftsHits(store.db);
  store.close();
  // A throwing constructor cannot return its connection. Capture it for inspection and cleanup.
  const prepare = vi.spyOn(Database.prototype, "prepare");
  const real = resolve.linkKeyOf;
  let calls = 0;
  const key = vi.spyOn(resolve, "linkKeyOf").mockImplementation((path) => {
    if (++calls === 2) throw new Error("interrupted name fill");
    return real(path);
  });
  try {
    expect(() => new SearchIndex(vault, cache)).toThrow("interrupted name fill");
    expect(calls).toBe(2);
    const db = prepare.mock.instances[0] as Database.Database;
    expect(db.inTransaction).toBe(false);
    expect(schema(db)).toBe("23");
    expect(columns(db)).not.toContain("link_key");
    expect(columns(db)).not.toContain("link_pub");
    expect(
      db
        .prepare(
          "select name from sqlite_master where name in ('note_aliases', 'notes_public_link')",
        )
        .all(),
    ).toEqual([]);
    expect(contents(db)).toEqual(before);
    expect(ftsHits(db)).toEqual(hits);
  } finally {
    const db = prepare.mock.instances[0] as Database.Database | undefined;
    db?.close();
    prepare.mockRestore();
    key.mockRestore();
  }
  const retried = open(vault, cache);
  expect(schema(retried.db)).toBe(SCHEMA_VERSION);
  expect(contents(retried.db)).toEqual(before);
  expect(ftsHits(retried.db)).toEqual(hits);
  expect(
    retried.db.prepare("select path, link_key, link_pub from notes order by path").all(),
  ).toEqual(fresh.keys);
  expect(
    retried.db.prepare("select note, key, pub from note_aliases order by note, key").all(),
  ).toEqual(fresh.aliases);
});

/** A cache as schema 29 made it: no held `#` words column (markdown/tag-word.ts). */
function asV29(store: SearchIndex) {
  if (columns(store.db).includes("held")) store.db.exec("alter table notes drop column held");
  store.db.prepare("update meta set v = '29' where k = 'schema'").run();
}

/** What an earlier Pompom calls the origins' third column, spelt in parts: no public file holds it. */
const OLDER = ["h", "u"].join("");
const originColumns = (db: Database.Database) =>
  (db.prepare("pragma table_info(origins)").all() as { name: string }[]).map((c) => c.name);
const origins = (db: Database.Database) =>
  db.prepare("select * from origins order by path").raw().all();

/** An index as an earlier Pompom made it, with notes an agent made, written in since and not. */
function olderOrigins() {
  const f = fixture();
  f.store.setOrigin("Daily/2026-10-25.md", "Folio", false);
  expect(originColumns(f.store.db)).toEqual(["path", "creator", "by_you"]);
  f.store.db.exec(`alter table origins rename column by_you to ${OLDER}`);
  const rows = origins(f.store.db);
  expect(rows).toEqual([
    ["Daily/2026-10-24.md", "Folio", 1],
    ["Daily/2026-10-25.md", "Folio", 0],
    ["Other.md", null, 1],
  ]);
  return { ...f, rows };
}

/** As an earlier Pompom reads it, by its own word. */
const asOlder = (db: Database.Database) =>
  db.prepare(`select path, creator, ${OLDER} from origins order by path`).raw().all();

test("an earlier Pompom's index keeps its word for the origins' third column, so either version reads and writes it", () => {
  const { root, vault, cache, store, rows } = olderOrigins();
  store.close();
  const now = open(vault, cache);
  expect(now.db.prepare("select total_changes() n").get()).toEqual({ n: 0 });
  expect(asOlder(now.db)).toEqual(rows);
  expect(now.origin("Daily/2026-10-24.md")).toEqual({ creator: "Folio", byYou: true });
  expect(now.origin("Daily/2026-10-25.md")).toEqual({ creator: "Folio", byYou: false });
  // Opened to look only, as the search worker does, it finds the word too.
  const look = new SearchIndex(vault, cache, { lookOnly: true });
  expect(look.origin("Daily/2026-10-24.md")).toEqual({ creator: "Folio", byYou: true });
  look.close();
  now.setOrigin("Daily/2028-02-29.md", "Folio", false);
  // Carried before a move through Pompom, and by the index when the file moves outside it.
  expect(now.carryOrigin("Daily/2026-10-25.md", "Moved.md")).toBe(true);
  renameSync(join(root, "Daily/2026-10-25.md"), join(root, "Moved.md"));
  renameSync(join(root, "Other.md"), join(root, "Outside.md"));
  expect(now.sync().failed).toEqual([]);
  expect(now.origin("Moved.md")).toEqual({ creator: "Folio", byYou: false });
  expect(now.origin("Outside.md")).toEqual({ creator: null, byYou: true });
  expect(asOlder(now.db)).toEqual([
    ["Daily/2026-10-24.md", "Folio", 1],
    ["Daily/2028-02-29.md", "Folio", 0],
    ["Moved.md", "Folio", 0],
    ["Outside.md", null, 1],
  ]);
});

test("in an earlier Pompom's index, who made a note is still worked out from the records", () => {
  const { root, vault, cache, store } = olderOrigins();
  store.close();
  const records = new Database(join(cache, "records.db"));
  records.exec(`create table meta(key text primary key, value text);
    create table versions(id integer primary key, path text, author text, hash text, moved integer);
    insert into versions(path, author, hash) values ('New.md', 'Folio', null), ('Daily/2026-10-25.md', 'you', 'x')`);
  records.close();
  writeFileSync(join(root, "New.md"), "An agent's new note.");
  writeFileSync(join(root, "Daily/2026-10-25.md"), "Herons, and your own words.");
  const now = open(vault, cache);
  expect(now.sync().failed).toEqual([]);
  expect(now.origin("New.md")).toEqual({ creator: "Folio", byYou: false });
  expect(now.origin("Daily/2026-10-25.md")).toEqual({ creator: "Folio", byYou: true });
  expect(now.db.prepare("select path from records_missed").all()).toEqual([]);
});

test("a rebuild keeps who made each note, and the earlier word, so an update put back still reads it", () => {
  const { vault, cache, store, rows } = olderOrigins();
  store.db.prepare("update meta set v = '7' where k = 'parser'").run();
  store.close();
  const rebuilt = open(vault, cache);
  // Rebuilt, not read in place: no note is there before the sync, and every origin is.
  expect(rebuilt.db.prepare("select count(*) n from notes").get()).toEqual({ n: 0 });
  expect(asOlder(rebuilt.db)).toEqual(rows);
  expect(rebuilt.sync().failed).toEqual([]);
  expect(asOlder(rebuilt.db)).toEqual(rows);
  expect(rebuilt.origin("Daily/2026-10-25.md")).toEqual({ creator: "Folio", byYou: false });
});

test("29 to 30 adds the held # words' column in place, reading no note", () => {
  const { vault, cache, store } = fixture();
  asV29(store);
  store.close();
  const again = open(vault, cache);
  expect(columns(again.db)).toContain("held");
  expect(schema(again.db)).toBe(SCHEMA_VERSION);
  again.close();
});

/** A cache as schema 28 made it: files with no name key, and no index of a folder's files by name. */
function asV28(store: SearchIndex) {
  asV29(store);
  store.db.exec("drop index if exists files_folder_name");
  if (fileColumns(store.db).includes("name_key"))
    store.db.exec("alter table files drop column name_key");
  store.db.prepare("update meta set v = '28' where k = 'schema'").run();
}

const fileColumns = (db: Database.Database) =>
  (db.prepare("pragma table_info(files)").all() as { name: string }[]).map((r) => r.name);

/** A cache as schema 27 made it: no answers' privacy (docs/answer-privacy-plan.md). */
function asV27(store: SearchIndex) {
  asV28(store);
  store.db.exec(`drop table if exists answer_cites;
    drop index if exists notes_answer; drop index if exists files_path_key;`);
  if (columns(store.db).includes("own")) store.db.exec("alter table notes drop column own");
  if (columns(store.db).includes("answer")) store.db.exec("alter table notes drop column answer");
  store.db.exec("alter table files drop column path_key");
  store.db.prepare("update meta set v = '27' where k = 'schema'").run();
}

function asV25(store: SearchIndex) {
  asV26(store);
  if (columns(store.db).includes("icon")) store.db.exec("alter table notes drop column icon");
  store.db.prepare("update meta set v = '25' where k = 'schema'").run();
}

test("25 to 26 adds a nullable icon column in place when the parser is current", () => {
  const { vault, cache, store } = fixture();
  asV25(store);
  const hits = ftsHits(store.db);
  store.close();
  const read = vi.spyOn(vault, "readExact");
  const migrated = open(vault, cache);
  expect(schema(migrated.db)).toBe(SCHEMA_VERSION);
  expect(columns(migrated.db)).toContain("icon");
  expect(migrated.db.prepare("select distinct icon from notes").all()).toEqual([{ icon: null }]);
  expect(ftsHits(migrated.db)).toEqual(hits);
  expect(read).not.toHaveBeenCalled();
  migrated.close();
  const again = open(vault, cache);
  expect(again.db.prepare("select total_changes() n").get()).toEqual({ n: 0 });
});

test("25 to 26 reads again only the notes with an icon property, and keeps authorship", () => {
  const { root, vault, cache, store } = fixture();
  writeFileSync(join(root, "Other.md"), "---\nicon: ❤\n---\nWords.");
  store.sync();
  asV25(store);
  const origins = store.db.prepare("select * from origins order by path").all();
  store.close();
  const read = vi.spyOn(vault, "readExact");
  const migrated = open(vault, cache);
  expect(schema(migrated.db)).toBe(SCHEMA_VERSION);
  expect(migrated.noteCount()).toBeGreaterThan(1);
  expect(migrated.sync().failed).toEqual([]);
  expect(read.mock.calls.map(([path]) => path)).toEqual(["Other.md"]);
  expect(migrated.db.prepare("select icon from notes where path = 'Other.md'").get()).toEqual({
    icon: "❤",
  });
  expect(migrated.db.prepare("select * from origins order by path").all()).toEqual(origins);
});

test("an interrupted icon migration rolls back its column and can be retried", () => {
  const { vault, cache, store } = fixture();
  asV25(store);
  const before = contents(store.db);
  store.close();
  const original = Database.prototype.prepare;
  const prepare = vi.spyOn(Database.prototype, "prepare").mockImplementation(function (sql) {
    if (sql === "update meta set v = '26' where k = 'schema'")
      throw new Error("interrupted icon migration");
    return original.call(this, sql);
  });
  try {
    expect(() => new SearchIndex(vault, cache)).toThrow("interrupted icon migration");
    const db = prepare.mock.instances[0] as Database.Database;
    expect(schema(db)).toBe("25");
    expect(columns(db)).not.toContain("icon");
    expect(contents(db)).toEqual(before);
  } finally {
    (prepare.mock.instances[0] as Database.Database | undefined)?.close();
    prepare.mockRestore();
  }
  const migrated = open(vault, cache);
  expect(schema(migrated.db)).toBe(SCHEMA_VERSION);
  expect(columns(migrated.db)).toContain("icon");
  expect(contents(migrated.db)).toEqual(before);
});

function asV26(store: SearchIndex) {
  asV27(store);
  store.db.exec("drop table note_tables");
  store.db.prepare("update meta set v = '26' where k = 'schema'").run();
}

const TABLE_NOTE =
  "# Renewals\n\n## Papers\n\n| Name | Date |\n| - | - |\n| Passport | 2027.03.02 |\n";

test("26 to 27 adds the tables list in place and reads again only the notes holding a table", () => {
  const { root, vault, cache, store } = fixture();
  writeFileSync(join(root, "Renewals.md"), TABLE_NOTE);
  store.sync();
  expect(store.tables().map((t) => t.path)).toEqual(["Renewals.md"]);
  asV26(store);
  const origins = store.db.prepare("select * from origins order by path").all();
  const hits = ftsHits(store.db);
  store.close();
  const read = vi.spyOn(vault, "readExact");
  const migrated = open(vault, cache);
  expect(schema(migrated.db)).toBe(SCHEMA_VERSION);
  expect(read).not.toHaveBeenCalled();
  expect(migrated.tables()).toEqual([]);
  expect(migrated.sync().failed).toEqual([]);
  expect(read.mock.calls.map(([path]) => path)).toEqual(["Renewals.md"]);
  expect(migrated.tables()).toEqual([
    {
      path: "Renewals.md",
      title: "Renewals",
      table: 1,
      line: 5,
      heading: "Papers",
      columns: ["Name", "Date"],
      rows: 1,
    },
  ]);
  expect(ftsHits(migrated.db)).toEqual(hits);
  expect(migrated.db.prepare("select * from origins order by path").all()).toEqual(origins);
  migrated.close();
  const again = open(vault, cache);
  expect(again.db.prepare("select total_changes() n").get()).toEqual({ n: 0 });
});

test("an interrupted tables migration rolls back and can be retried", () => {
  const { vault, cache, store } = fixture();
  asV26(store);
  const before = contents(store.db);
  store.close();
  const original = Database.prototype.prepare;
  const prepare = vi.spyOn(Database.prototype, "prepare").mockImplementation(function (sql) {
    if (sql === "update meta set v = '27' where k = 'schema'")
      throw new Error("interrupted tables migration");
    return original.call(this, sql);
  });
  try {
    expect(() => new SearchIndex(vault, cache)).toThrow("interrupted tables migration");
    const db = prepare.mock.instances[0] as Database.Database;
    expect(schema(db)).toBe("26");
    expect(db.prepare("select name from sqlite_master where name = 'note_tables'").all()).toEqual(
      [],
    );
    expect(db.prepare("select count(*) n from failed").get()).toEqual({ n: 0 });
  } finally {
    (prepare.mock.instances[0] as Database.Database | undefined)?.close();
    prepare.mockRestore();
  }
  const migrated = open(vault, cache);
  expect(schema(migrated.db)).toBe(SCHEMA_VERSION);
  expect(contents(migrated.db)).toEqual(before);
});

test("27 to 28 adds answers' privacy in place, and reads again only the notes that may be answers", () => {
  const { root, vault, cache, store } = fixture();
  mkdirSync(join(root, "Private"), { recursive: true });
  writeFileSync(join(root, "Private/Source.md"), "# Source\n\nPrivate words.\n");
  writeFileSync(
    join(root, "Answer.md"),
    '---\nkind: answer\ncites_version: 2\ncites:\n  - "[[Private/Source]]"\n---\n\nWords.\n',
  );
  store.sync();
  asV27(store);
  const counted = store.db.prepare("select * from folders where path = ''").get();
  // As schema 27 had it: the answer public, by its own path and tags, and in what a restricted
  // reader trusts: its name, its facts, the folders' numbers.
  store.db.exec(`update notes set private = 0, link_pub = 1 where path = 'Answer.md';
    update note_props set pub = 1 where note = (select id from notes where path = 'Answer.md');
    update folders set pub_notes = pub_notes + 1, priv_notes = priv_notes - 1 where path = '';`);
  const answerPub = (db: Database.Database) => ({
    link: db.prepare("select link_pub from notes where path = 'Answer.md'").get(),
    props: db
      .prepare(
        "select count(*) n from note_props where pub = 1 and note = (select id from notes where path = 'Answer.md')",
      )
      .get(),
  });
  expect(answerPub(store.db)).toEqual({ link: { link_pub: 1 }, props: { n: expect.any(Number) } });
  expect((answerPub(store.db).props as { n: number }).n).toBeGreaterThan(0);
  const origins = store.db.prepare("select * from origins order by path").all();
  store.close();
  const read = vi.spyOn(vault, "readExact");
  const migrated = open(vault, cache);
  expect(schema(migrated.db)).toBe(SCHEMA_VERSION);
  // Until the next sync reads it again, the answer is not current: unknown, never public, and
  // nothing a restricted reader trusts holds it public meanwhile (Codex #8, 13 November 2026).
  expect(migrated.privacyOf("Answer.md")).toBe("unknown");
  expect(answerPub(migrated.db)).toEqual({ link: { link_pub: 0 }, props: { n: 0 } });
  expect(migrated.publicNames().notes("answer")).toEqual([]);
  expect(migrated.db.prepare("select * from folders where path = ''").get()).toEqual(counted);
  expect(migrated.sync().failed).toEqual([]);
  expect(read.mock.calls.map(([path]) => path)).toEqual(["Answer.md"]);
  expect(migrated.privacyOf("Answer.md")).toBe("private");
  expect(migrated.privacyOf("Other.md")).toBe("public");
  expect(migrated.db.prepare("select * from origins order by path").all()).toEqual(origins);
  migrated.close();
  const again = open(vault, cache);
  expect(again.db.prepare("select total_changes() n").get()).toEqual({ n: 0 });
});

test("27 to 28 reads again an answer whose properties fill the stored text with wide characters (Codex)", () => {
  const { root, vault, cache, store } = fixture();
  // 2,000 emoji first: the stored text is cut at 4,000 UTF-16 units before "answer", and SQLite
  // counts them as 2,000 characters.
  writeFileSync(
    join(root, "Wide.md"),
    `---\na: "${"😀".repeat(2000)}"\nkind: answer\ncites_version: 2\ncites: []\n---\n\nWords.\n`,
  );
  store.sync();
  asV27(store);
  store.close();
  const read = vi.spyOn(vault, "readExact");
  const migrated = open(vault, cache);
  expect(migrated.privacyOf("Wide.md")).toBe("unknown");
  expect(migrated.sync().failed).toEqual([]);
  expect(read.mock.calls.map(([path]) => path)).toContain("Wide.md");
});

test("schema 28 from before cites were kept as written gains the column, and its answers are read again", () => {
  const { root, vault, cache, store } = fixture();
  writeFileSync(
    join(root, "Answer.md"),
    "---\nkind: answer\ncites_version: 2\ncites: []\n---\n\nWords.\n",
  );
  store.sync();
  store.db.exec("alter table answer_cites drop column cite");
  // At 28, as it was made: repaired on its way up to 29 too, not only at the current schema (Codex).
  asV28(store);
  store.close();
  const opened = open(vault, cache);
  expect(schema(opened.db)).toBe(SCHEMA_VERSION);
  expect(
    (opened.db.prepare("pragma table_info(answer_cites)").all() as { name: string }[]).map(
      (c) => c.name,
    ),
  ).toContain("cite");
  expect(opened.privacyOf("Answer.md")).toBe("unknown");
  expect(opened.db.prepare("select link_pub from notes where path = 'Answer.md'").get()).toEqual({
    link_pub: 0,
  });
  expect(opened.sync().failed).toEqual([]);
  expect(opened.privacyOf("Answer.md")).toBe("public");
});

/** A folder holding files whose names sort differently by bytes and as a person reads them. */
function namedFiles(root: string) {
  mkdirSync(join(root, "Scans"), { recursive: true });
  for (const name of ["b.png", "A.png", "Ä.pdf", "c.txt", "a2.png", "B 2.png"])
    writeFileSync(join(root, "Scans", name), "x");
}

test("28 to 29 gives every file its name key and the folder's index in place, reading no file, and is the order a fresh build has", () => {
  const { root, vault, cache, store, dir } = fixture();
  namedFiles(root);
  expect(store.sync().failed).toEqual([]);
  asV28(store);
  const before = contents(store.db);
  store.close();
  const read = vi.spyOn(vault, "readExact");
  const migrated = open(vault, cache);
  expect(schema(migrated.db)).toBe(SCHEMA_VERSION);
  expect(read).not.toHaveBeenCalled();
  expect(contents(migrated.db)).toEqual(before);
  const order = (db: Database.Database) =>
    db
      .prepare(
        "select path, name_key from files where folder = 'Scans' and kind = 'file' order by name_key, path",
      )
      .all();
  // By name as a person reads it, not by bytes: "A" beside "a", "B 2" beside "b", "Ä" after.
  expect(order(migrated.db)).toEqual([
    { path: "Scans/A.png", name_key: "a.png" },
    { path: "Scans/a2.png", name_key: "a2.png" },
    { path: "Scans/B 2.png", name_key: "b 2.png" },
    { path: "Scans/b.png", name_key: "b.png" },
    { path: "Scans/c.txt", name_key: "c.txt" },
    { path: "Scans/Ä.pdf", name_key: "ä.pdf" },
  ]);
  // A page of the folder's files is read in order by the index, never sorted whole.
  const plan = migrated.db
    .prepare(
      "explain query plan select path from files where folder = ? and kind = 'file' and (name_key, path) > (?, ?) order by name_key, path limit 48",
    )
    .all("Scans", "", "") as { detail: string }[];
  expect(plan.map((r) => r.detail).join(" | ")).toContain("files_folder_name");
  expect(plan.map((r) => r.detail).join(" | ")).not.toContain("TEMP B-TREE");
  const fresh = open(vault, join(dir, "fresh-cache"));
  expect(fresh.sync().failed).toEqual([]);
  expect(order(fresh.db)).toEqual(order(migrated.db));
  // A file written after the migration gets its key with its row.
  writeFileSync(join(root, "Scans", "Zebra.png"), "x");
  expect(migrated.sync().failed).toEqual([]);
  expect(
    migrated.db.prepare("select name_key from files where path = 'Scans/Zebra.png'").get(),
  ).toEqual({ name_key: "zebra.png" });
  migrated.close();
  const again = open(vault, cache);
  expect(again.db.prepare("select total_changes() n").get()).toEqual({ n: 0 });
});

test("an interrupted name-key migration rolls back to 28 and the next open retries", () => {
  const { root, vault, cache, store } = fixture();
  namedFiles(root);
  expect(store.sync().failed).toEqual([]);
  asV28(store);
  const before = contents(store.db);
  store.close();
  const original = Database.prototype.prepare;
  const prepare = vi.spyOn(Database.prototype, "prepare").mockImplementation(function (sql) {
    if (sql === "update meta set v = '29' where k = 'schema'")
      throw new Error("interrupted name-key migration");
    return original.call(this, sql);
  });
  try {
    expect(() => new SearchIndex(vault, cache)).toThrow("interrupted name-key migration");
    const db = prepare.mock.instances[0] as Database.Database;
    expect(schema(db)).toBe("28");
    expect(fileColumns(db)).not.toContain("name_key");
    expect(
      db.prepare("select 1 from sqlite_master where name = 'files_folder_name'").all(),
    ).toEqual([]);
  } finally {
    (prepare.mock.instances[0] as Database.Database | undefined)?.close();
    prepare.mockRestore();
  }
  const migrated = open(vault, cache);
  expect(schema(migrated.db)).toBe(SCHEMA_VERSION);
  expect(contents(migrated.db)).toEqual(before);
  expect(migrated.db.prepare("select count(*) n from files where name_key is null").get()).toEqual({
    n: 0,
  });
});

test("an index from before reads every note again, so a note it held public by mistake is private (parser 8, 12 December 2026)", () => {
  const { root, vault, cache, store } = fixture();
  writeFileSync(join(root, "pompom.yaml"), "version: 1\nprivate_tags: [health]\n");
  const damaged = "---\nid: X\n---\n\n\uFEFF---\ntags: [health]\n---\n\nThe clinic.\n";
  const spaced = "---\naliases: [C]\n---\n\n---\ntags: [health]\n--- \n\nThe clinic.\n";
  writeFileSync(join(root, "Damaged.md"), damaged);
  writeFileSync(join(root, "Spaced.md"), spaced);
  store.sync();
  // As parser 7 left them: no tag known, sure of it, and so public. The files are not touched.
  store.db.prepare("update notes set held = null where path in ('Damaged.md', 'Spaced.md')").run();
  store.db.prepare("update meta set v = '7' where k = 'parser'").run();
  store.close();
  const after = open(vault, cache);
  after.sync();
  for (const path of ["Damaged.md", "Spaced.md"]) expect(after.privacyByKey(path)).toBe("private");
});
