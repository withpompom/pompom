// A change of the private tags that moves many notes at once (settings first written after the
// index was built, a widely used tag made private, settings that stop reading): the index must end
// exactly as when every note is moved alone, since what a restricted caller may read hangs on it.
// Moving the notes one at a time kept the two public-only spelling indexes row by row, which at
// 100,000 notes was most of a 28-minute first start.
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateVault } from "@pompom/testkit";
import { afterAll, describe, expect, it } from "vitest";
import { Vault } from "../vault/vault.ts";
import { reclassify, SearchIndex } from "./store.ts";

const dir = mkdtempSync(join(tmpdir(), "pompom-reclassify-"));
afterAll(() => {
  reclassify.manyFrom = MANY_FROM;
  rmSync(dir, { recursive: true, force: true });
});
const MANY_FROM = reclassify.manyFrom;

/** Every stored row of every table, FTS5's own tables included, in an order that does not depend on how it was written. */
function dump(index: SearchIndex): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const tables = index.db
    .prepare(
      "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and sql not like 'CREATE VIRTUAL%' order by name",
    )
    .pluck()
    .all() as string[];
  for (const t of tables)
    out[t] = (
      index.db
        // `files.seen` is a random stamp given to each file as it is indexed: left out.
        .prepare(
          t === "files"
            ? "select path, size, mtime, kind, folder, ftype, hash from files"
            : `select * from "${t}"`,
        )
        .raw()
        .all() as unknown[][]
    )
      .map((row) =>
        JSON.stringify(row.map((v) => (Buffer.isBuffer(v) ? `x:${v.toString("hex")}` : v))),
      )
      .sort();
  return out;
}

/** Where two dumps differ: the table and its first few rows on either side; empty when they are the same. */
function differences(one: Record<string, string[]>, many: Record<string, string[]>): string[] {
  const out: string[] = [];
  for (const t of new Set([...Object.keys(one), ...Object.keys(many)])) {
    const a = new Set(one[t] ?? []);
    const b = new Set(many[t] ?? []);
    const onlyOne = [...a].filter((r) => !b.has(r));
    const onlyMany = [...b].filter((r) => !a.has(r));
    if (onlyOne.length || onlyMany.length || (one[t]?.length ?? -1) !== (many[t]?.length ?? -1))
      out.push(
        `${t}: one by one ${onlyOne.slice(0, 3).join(" ")} | at once ${onlyMany.slice(0, 3).join(" ")}`,
      );
  }
  return out;
}

/** The schema's own objects: every index and trigger, as written. */
const schema = (index: SearchIndex) =>
  index.db
    .prepare(
      "select type, name, tbl_name, sql from sqlite_master where type in ('index', 'trigger') order by name",
    )
    .all();

const rootOf = (index: SearchIndex, name: string) =>
  index.db.prepare("select rootpage from sqlite_master where name = ?").pluck().get(name);

const sides = (index: SearchIndex) =>
  Object.fromEntries(
    (
      index.db.prepare("select private, count(*) n from notes group by private").all() as {
        private: number;
        n: number;
      }[]
    ).map((r) => [r.private, r.n]),
  );

describe("many notes changing sides at once", () => {
  // One vault, indexed before it has settings (as a terminal does before Pompom first starts), so
  // every tagged note is unknown; then the same index twice, moved one note at a time and at once.
  const root = join(dir, "vault");
  generateVault({ out: root, notes: 400, seed: 7 });
  writeFileSync(
    join(root, "Mixed.md"),
    "---\ntags: [research, 研究]\naliases: [Mixed alias]\n---\n# Mixed\n\n研究 notes on the gripper 机械臂 friction, 2026.\n",
  );
  const first = new SearchIndex(new Vault(root), join(dir, "cache"));
  first.sync();
  first.db.pragma("wal_checkpoint(TRUNCATE)");
  const before = sides(first);
  first.close();
  cpSync(join(dir, "cache"), join(dir, "cache-one"), { recursive: true });
  cpSync(join(dir, "cache"), join(dir, "cache-many"), { recursive: true });

  /** Sync both copies after a change of settings: one by one, then at once. */
  function both(settings: string) {
    writeFileSync(join(root, "pompom.yaml"), settings);
    reclassify.manyFrom = Number.POSITIVE_INFINITY;
    const one = new SearchIndex(new Vault(root), join(dir, "cache-one"));
    one.sync();
    reclassify.manyFrom = 1;
    const many = new SearchIndex(new Vault(root), join(dir, "cache-many"));
    const roots = [rootOf(many, "spell_pub_wp"), rootOf(many, "spell_pub_wkw")];
    reclassify.atOnce = 0;
    many.sync();
    const atOnce = reclassify.atOnce;
    const rebuilt =
      rootOf(many, "spell_pub_wp") !== roots[0] || rootOf(many, "spell_pub_wkw") !== roots[1];
    const result = {
      one: { schema: schema(one), sides: sides(one) },
      many: { schema: schema(many), sides: sides(many) },
      differences: differences(dump(one), dump(many)),
      atOnce,
      rebuilt,
      sound: many.db.pragma("integrity_check", { simple: true }),
    };
    one.close();
    many.close();
    return result;
  }

  it("the settings first written: unknown notes become public, the same either way", () => {
    expect(before[2]).toBeGreaterThan(200);
    const r = both("version: 1\nid: rec1assifyv4u1tz\n");
    expect(r.atOnce).toBe(1);
    expect(r.one.sides[2] ?? 0).toBe(0);
    expect(r.many.sides).toEqual(r.one.sides);
    expect(r.many.schema).toEqual(r.one.schema);
    expect(r.differences).toEqual([]);
    expect(r.sound).toBe("ok");
  });

  it("a widely used tag made private: public notes become private, the same either way", () => {
    const r = both("version: 1\nid: rec1assifyv4u1tz\nprivate_tags: [research, 研究]\n");
    expect(r.atOnce).toBe(1);
    expect(r.one.sides[1]).toBeGreaterThan(before[1] ?? 0);
    expect(r.many.sides).toEqual(r.one.sides);
    expect(r.many.schema).toEqual(r.one.schema);
    expect(r.differences).toEqual([]);
    expect(r.sound).toBe("ok");
  });

  it("settings that stop reading: every note outside Private is unknown, the same either way", () => {
    const r = both("version: [unreadable\n");
    expect(r.atOnce).toBe(1);
    // Only notes with no tag at all are still known to be public.
    expect(r.one.sides[2]).toBeGreaterThan(200);
    expect(r.many.sides).toEqual(r.one.sides);
    expect(r.differences).toEqual([]);
    expect(r.sound).toBe("ok");
  });

  it("and read again: back to public, the same either way, the public-only indexes made again whole", () => {
    const r = both("version: 1\nid: rec1assifyv4u1tz\n");
    expect(r.atOnce).toBe(1);
    // The two public-only spelling indexes were built afresh, not kept row by row: the work that
    // grew faster than the vault.
    expect(r.rebuilt).toBe(true);
    expect(r.many.schema).toEqual(r.one.schema);
    expect(r.differences).toEqual([]);
    expect(r.sound).toBe("ok");
  });

  it("few notes changing sides are moved one at a time, as before", () => {
    reclassify.manyFrom = MANY_FROM;
    writeFileSync(
      join(root, "pompom.yaml"),
      "version: 1\nid: rec1assifyv4u1tz\nprivate_tags: [生活]\n",
    );
    const index = new SearchIndex(new Vault(root), join(dir, "cache-many"));
    reclassify.atOnce = 0;
    index.sync();
    expect(reclassify.atOnce).toBe(0);
    expect(sides(index)[1]).toBeGreaterThan(before[1] ?? 0);
    index.close();
  });
});
