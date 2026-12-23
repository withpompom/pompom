// The check's first build on a generated vault, as a first start meets it: the vault indexed before
// it has settings, the settings then written (every note judged again), history's first checkpoint,
// and the fingerprints built from nothing. What the check decides must be exactly what it decided
// before the first build was made faster (10 November 2026, private run notes):
// the verdicts below were taken from the code as it stood before, and are compared whole.
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateVault, Random } from "@pompom/testkit";
import Database from "better-sqlite3";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { VaultHistory } from "../history/history.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { VaultWriter } from "../write/writer.ts";
import {
  type KeyStore,
  QuoteFingerprints,
  type QuoteVerdict,
  quotePace,
  tokens,
  WINDOW,
} from "./quotes.ts";

const VAULT_ID = "f1rstbu1ldv4u1tz";
const dir = mkdtempSync(join(tmpdir(), "pompom-quotes-first-"));
const root = join(dir, "vault");
const cache = join(dir, "cache");
let writer: VaultWriter;
let index: SearchIndex;
let fp: QuoteFingerprints;

function keys(): KeyStore {
  const store = new Map<string, string>();
  return {
    get: async (a: string) => store.get(a) ?? null,
    set: async (a: string, s: string | Uint8Array) => {
      store.set(a, typeof s === "string" ? s : Buffer.from(s).toString());
    },
  };
}

const put = (path: string, text: string) => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
};

/** Every note in the vault, by path, in one fixed order. */
function notes(): string[] {
  const out: string[] = [];
  const walk = (folder: string) => {
    for (const e of readdirSync(join(root, folder), { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const p = folder ? `${folder}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p);
      else if (p.endsWith(".md")) out.push(p);
    }
  };
  walk("");
  return out.sort();
}

/**
 * Passages to ask the check about, from every note: eight tokens from its start, its middle and its
 * end, as a question would copy them, and seven from its start, which can never match.
 */
function probes(): { path: string; text: string; long: boolean }[] {
  const out: { path: string; text: string; long: boolean }[] = [];
  for (const path of notes()) {
    const t = tokens(readFileSync(join(root, path), "utf8"));
    if (t.length < WINDOW) continue;
    for (const at of new Set([0, Math.floor((t.length - WINDOW) / 2), t.length - WINDOW]))
      out.push({ path, text: t.slice(at, at + WINDOW).join(" "), long: true });
    out.push({ path, text: t.slice(0, WINDOW - 1).join(" "), long: false });
  }
  return out;
}

const ENGLISH = "The second gripper must not ship before the audit ends in March.";
const CHINESE = "这个机械臂的第二个版本在三月审计结束之前不能发布";
const MIXED = "审计 audit 结束之前 the gripper 机械臂 must not ship 发布 in March 2027.";

beforeAll(async () => {
  generateVault({ out: root, notes: 300, seed: 5 });
  put("Private/English plan.md", `# English plan\n\n${ENGLISH}\n`);
  put("Private/中文计划.md", `# 中文计划\n\n${CHINESE}\n`);
  put("Private/Mixed 混合.md", `---\naliases: [混合 plan]\n---\n# Mixed 混合\n\n${MIXED}\n`);
  // Private by a tag, outside the Private folder; and words that read plainly only as shown.
  put("Health.md", `Slept badly after the long flight to Shanghai last week. #health\n`);
  put(
    "Private/Shown.md",
    "The [[Arm|second arm]] goes to <b>Shang</b>hai &amp; back before any audit begins there.\n",
  );
  put("Open.md", "# Open\n\nThe gripper friction was halved in simulation over the last spring.\n");
  // Indexed before the vault has settings, as a terminal does before Pompom first starts.
  index = new SearchIndex(new Vault(root), cache);
  index.sync();
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health, cooking]\n`);
  index.sync();
  writer = new VaultWriter(new Vault(root), cache);
  const history = new VaultHistory(root, cache, writer.records);
  expect((await history.open()).state).toBe("ready");
  await history.catchUp();
  fp = await QuoteFingerprints.open({
    vault: new Vault(root),
    vaultId: VAULT_ID,
    cacheDir: cache,
    keychain: keys(),
  });
  await fp.update({ vault: new Vault(root), index, records: writer.records, history });
}, 120_000);

afterAll(() => {
  fp?.close();
  index?.close();
  writer?.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe("the first build on a generated vault", () => {
  it("is ready, and every note is judged under the settings written after it was indexed", () => {
    expect(fp.notReadyBecause).toEqual([]);
    expect(fp.ready).toBe(true);
    expect(index.db.prepare("select count(*) from notes where private = 2").pluck().get()).toBe(0);
    // Enough sources that their fingerprints went in together, as on a real first start.
    const db = new Database(join(cache, "quotes.db"), { readonly: true });
    const sources = db.prepare("select count(*) from print_sources").pluck().get() as number;
    const unsigned = db
      .prepare("select count(*) from print_sources where sig is null")
      .pluck()
      .get();
    db.close();
    expect(sources).toBeGreaterThanOrEqual(quotePace.bulkFrom);
    expect(unsigned).toBe(0);
  });

  it("refuses passages copied from private notes in English, Chinese and both", () => {
    const refused = (text: string) => expect(fp.check(text)).toBe<QuoteVerdict>("quotes");
    refused("the second gripper must not ship before the audit");
    refused("gripper must not ship before the audit ends in march");
    refused("第二个版本在三月审计");
    refused("三月审计结束之前不能发布");
    refused("audit 结束之前 the gripper 机械臂 must");
    refused("机械臂 must not ship 发布 in march 2027");
    // By a private tag, outside the Private folder.
    refused("slept badly after the long flight to shanghai");
    // As shown: the link's words, the tag joined, the entity read.
    refused("the second arm goes to shanghai back before any audit");
    // The same words with one changed, and seven of them: let through.
    expect(fp.check("the second gripper must not sail before the audit")).toBe("ok");
    expect(fp.check("the second gripper must not ship before")).toBe("ok");
    expect(fp.check("第二个版本在三")).toBe("ok");
    expect(fp.check("The gripper friction was halved in simulation over the last spring")).toBe(
      "ok",
    );
  });

  it("gives every passage of every note the verdict it gave before", () => {
    const asked = probes();
    const verdicts = asked.map((p) => fp.check(p.text));
    const count = (v: QuoteVerdict, long: boolean) =>
      verdicts.filter((got, i) => got === v && asked[i]?.long === long).length;
    // Seven tokens never match.
    expect(count("quotes", false)).toBe(0);
    // Every passage of a note in the Private folder is refused.
    for (const [i, p] of asked.entries())
      if (p.long && p.path.startsWith("Private/")) expect(verdicts[i], p.path).toBe("quotes");
    expect({
      asked: asked.length,
      refused: count("quotes", true),
      through: count("ok", true),
      digest: createHash("sha256").update(JSON.stringify(verdicts)).digest("hex"),
    }).toEqual(BEFORE);
  });
});

/**
 * As the check answered on this vault before its first build was changed (main at 7fc39bac). They
 * hang on the generated vault too: if the generator's words or the tokeniser change on purpose,
 * these are recorded again, and the other tests here still say the table is whole.
 */
const BEFORE = {
  asked: 1224,
  refused: 219,
  through: 699,
  digest: "55689afb550e7b42ff7e46ec148d1113205eb8323b4ebe7a9d363173ca4eb903",
};

// The table itself, on vaults of private notes written here: how much is written to build it, that
// the two ways of putting fingerprints in leave the same table, and what an update cut short or an
// older layout leaves behind.
describe("the fingerprint table", () => {
  const PACE = { ...quotePace };
  const made: { close: () => void; dir: string }[] = [];
  afterEach(() => {
    Object.assign(quotePace, PACE);
    for (const m of made.splice(0)) {
      m.close();
      rmSync(m.dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  /** A vault of `n` private notes of about 230 words each, indexed; the same words for the same `n`. */
  function privateVault(n: number) {
    const dir = mkdtempSync(join(tmpdir(), "pompom-quotes-table-"));
    const root = join(dir, "vault");
    const cache = join(dir, "cache");
    mkdirSync(join(root, "Private"), { recursive: true });
    writeFileSync(join(root, "pompom.yaml"), `version: 1\nid: ${VAULT_ID}\n`);
    const rng = new Random(42);
    const word = () => `w${rng.int(0, 4000)}`;
    const texts: string[] = [];
    for (let i = 0; i < n; i++) {
      const text = Array.from({ length: 230 }, word).join(" ");
      texts.push(text);
      writeFileSync(join(root, "Private", `Note ${i}.md`), `${text}\n`);
    }
    const index = new SearchIndex(new Vault(root), cache);
    index.sync();
    const k = keys();
    const opened: QuoteFingerprints[] = [];
    made.push({
      dir,
      close: () => {
        for (const f of opened) f.close();
        index.close();
      },
    });
    const open = async () => {
      const f = await QuoteFingerprints.open({
        vault: new Vault(root),
        vaultId: VAULT_ID,
        cacheDir: cache,
        keychain: k,
      });
      opened.push(f);
      return f;
    };
    const passage = (i: number, at = 40) =>
      (texts[i] as string)
        .split(" ")
        .slice(at, at + WINDOW)
        .join(" ");
    return { root, cache, index, open, passage, file: join(cache, "quotes.db") };
  }

  /** Everything the table holds, in an order that does not depend on how it was written. */
  function table(file: string) {
    const db = new Database(file, { readonly: true });
    const out = {
      prints: db.prepare("select hex(h) h, o, s from prints order by 1, 2, 3").all(),
      sources: db
        .prepare("select id, src, o, sig, hex(hs) hs from print_sources order by id")
        .all(),
    };
    db.close();
    return out;
  }

  /** The rows the sources list, and the rows there are: the same when the table is whole. */
  function rowsListedAndThere(t: ReturnType<typeof table>) {
    const listed = new Set<string>();
    for (const s of t.sources as { id: number; o: number; hs: string }[])
      for (let i = 0; i < s.hs.length; i += 32)
        listed.add(`${s.hs.slice(i, i + 32)}:${s.o}:${s.id}`);
    const there = new Set(
      (t.prints as { h: string; o: number; s: number }[]).map((p) => `${p.h}:${p.o}:${p.s}`),
    );
    return { listed, there };
  }

  /** Each source's fingerprints by its name, whatever id it has now. */
  const bySource = (t: ReturnType<typeof table>) =>
    Object.fromEntries(
      (t.sources as { src: string; sig: string | null; hs: string }[]).map((s) => [
        s.src,
        { sig: s.sig, hs: (s.hs.match(/.{32}/g) ?? []).sort() },
      ]),
    );

  /**
   * Build the table for `n` private notes and count the pages written to do it: a reader holds its
   * place in the write-ahead log for the whole build, so the log is never begun again and its length
   * is every page written.
   */
  async function pagesWritten(n: number) {
    const v = privateVault(n);
    const f = await v.open();
    const reader = new Database(v.file, { readonly: true });
    reader.exec("begin");
    reader.prepare("select count(*) from print_sources").get();
    const frame = (reader.pragma("page_size", { simple: true }) as number) + 24;
    const before = statSync(`${v.file}-wal`).size;
    await f.update({ vault: new Vault(v.root), index: v.index });
    const pages = (statSync(`${v.file}-wal`).size - before) / frame;
    reader.exec("commit");
    const rows = reader.prepare("select count(*) from prints").pluck().get() as number;
    reader.close();
    expect(f.ready).toBe(true);
    expect(f.check(v.passage(n - 1))).toBe("quotes");
    return { pages, rows };
  }

  it("is built by writing pages in step with the notes, not a page for every fingerprint", async () => {
    const small = await pagesWritten(40);
    const large = await pagesWritten(160);
    expect(large.rows).toBeGreaterThan(small.rows * 3.9);
    // Four times the notes: about four times the pages. Put in a source at a time, each
    // fingerprint lands on a page of its own once the table has more pages than a note has
    // fingerprints, and this was over eight times.
    expect(large.pages / small.pages).toBeLessThan(5);
    // And far fewer pages than fingerprints: a source at a time it was about two for every three.
    expect(large.pages).toBeLessThan(large.rows / 8);
  }, 60_000);

  it("holds the same rows whether the fingerprints went in together or a source at a time", async () => {
    // Together, in small batches, so several are written and signed along the way.
    quotePace.bulkFrom = 1;
    quotePace.batchRows = 3000;
    const v = privateVault(60);
    const f = await v.open();
    await f.update({ vault: new Vault(v.root), index: v.index });
    expect(f.ready).toBe(true);
    const together = table(v.file);
    expect(together.sources).toHaveLength(60);
    expect(together.prints.length).toBeGreaterThan(60 * 200);
    // Emptied and built again under the same key, a source at a time: the very same table.
    const db = new Database(v.file);
    db.exec("delete from prints; delete from print_sources;");
    db.close();
    quotePace.bulkFrom = Number.POSITIVE_INFINITY;
    f.invalidate();
    await f.update({ vault: new Vault(v.root), index: v.index });
    expect(f.ready).toBe(true);
    expect(table(v.file)).toEqual(together);
  }, 60_000);

  it("an update cut short while fingerprints go in is finished by the next, with nothing left over", async () => {
    quotePace.bulkFrom = 1;
    quotePace.batchRows = 3000;
    const v = privateVault(40);
    const f = await v.open();
    const vault = new Vault(v.root);
    // Cut short by an opened file whose reading throws: opened files come last, so by then some
    // batches are in and signed, and the last sources are kept unsigned with no rows yet.
    const cut = {
      revision: () => 1,
      cover: () => ({
        revision: 1,
        why: [],
        sources: [
          {
            src: "opened:gr4ntgr4ntgr4ntgr:Outside.md",
            sig: "1:1",
            name: "Outside.md",
            read: () => {
              throw new Error("cut short");
            },
          },
        ],
      }),
    };
    await expect(f.update({ vault, index: v.index, opened: cut as never })).rejects.toThrow(
      "cut short",
    );
    expect(f.ready).toBe(false);
    expect(f.check(v.passage(0))).toBe("unavailable");
    const half = table(v.file);
    const unsigned = half.sources.filter((s) => (s as { sig: string | null }).sig === null);
    expect(unsigned.length).toBeGreaterThan(0);
    expect(unsigned.length).toBeLessThan(half.sources.length);
    // One of the unsigned notes is made public meanwhile: nothing of it may stay.
    const gone = (unsigned.at(-1) as { src: string }).src.replace(/^file:/, "");
    const text = readFileSync(join(v.root, gone), "utf8");
    rmSync(join(v.root, gone));
    writeFileSync(join(v.root, "Now public.md"), text);
    v.index.sync();
    f.invalidate();
    await f.update({ vault, index: v.index });
    expect(f.notReadyBecause).toEqual([]);
    const whole = table(v.file);
    expect(whole.sources.filter((s) => (s as { sig: string | null }).sig === null)).toEqual([]);
    expect(whole.sources.map((s) => (s as { src: string }).src)).not.toContain(`file:${gone}`);
    // Every row belongs to a source that lists it, and every listed row is there.
    const rows = rowsListedAndThere(whole);
    expect(rows.there).toEqual(rows.listed);
    const moved = Number(/Note (\d+)\.md$/.exec(gone)?.[1]);
    for (let i = 0; i < 40; i++) expect(f.check(v.passage(i))).toBe(i === moved ? "ok" : "quotes");
    // The words of the note made public are let through.
    expect(
      f.check(
        tokens(text)
          .slice(40, 40 + WINDOW)
          .join(" "),
      ),
    ).toBe("ok");
  }, 60_000);

  it("many sources no longer wanted are taken away together, and one left half gone is never taken for whole", async () => {
    quotePace.bulkFrom = 1;
    quotePace.batchRows = 3000;
    const v = privateVault(40);
    const f = await v.open();
    const vault = new Vault(v.root);
    await f.update({ vault, index: v.index });
    expect(table(v.file).sources).toHaveLength(40);
    // Thirty notes leave the Private folder: their fingerprints go together, in several batches.
    mkdirSync(join(v.root, "Open"));
    for (let i = 0; i < 30; i++)
      renameSync(join(v.root, "Private", `Note ${i}.md`), join(v.root, "Open", `Note ${i}.md`));
    v.index.sync();
    f.invalidate();
    await f.update({ vault, index: v.index });
    expect(f.notReadyBecause).toEqual([]);
    const left = table(v.file);
    expect((left.sources as { src: string }[]).map((s) => s.src).sort()).toEqual(
      Array.from({ length: 10 }, (_, i) => `file:Private/Note ${30 + i}.md`).sort(),
    );
    const rows = rowsListedAndThere(left);
    expect(rows.there).toEqual(rows.listed);
    for (let i = 0; i < 40; i++) expect(f.check(v.passage(i))).toBe(i < 30 ? "ok" : "quotes");
    // As a taking-away cut short would leave two sources: unsigned, with some of their rows gone.
    // They are still wanted, so they are fingerprinted again, whole.
    const db = new Database(v.file);
    const two = db.prepare("select id from print_sources order by id limit 2").pluck().all();
    for (const id of two) {
      db.prepare("update print_sources set sig = null where id = ?").run(id);
      db.prepare(
        "delete from prints where s = ? and h in (select h from prints where s = ? limit 100)",
      ).run(id, id);
    }
    db.close();
    const damaged = rowsListedAndThere(table(v.file));
    expect(damaged.there.size).toBe(damaged.listed.size - 200);
    f.invalidate();
    await f.update({ vault, index: v.index });
    expect(f.notReadyBecause).toEqual([]);
    const mended = table(v.file);
    expect(bySource(mended)).toEqual(bySource(left));
    const again = rowsListedAndThere(mended);
    expect(again.there).toEqual(again.listed);
    for (let i = 30; i < 40; i++) expect(f.check(v.passage(i, 5))).toBe("quotes");
  }, 60_000);

  it("tables of the first layout are dropped, and everything is fingerprinted again", async () => {
    const v = privateVault(8);
    const first = await v.open();
    await first.update({ vault: new Vault(v.root), index: v.index });
    expect(first.check(v.passage(3))).toBe("quotes");
    first.close();
    // As the version before left it: its two tables, and no layout written down.
    const db = new Database(v.file);
    db.exec(`
      drop table prints; drop table print_sources; delete from meta where k = 'layout';
      create table windows(h blob not null, src text not null);
      create index windows_h on windows(h);
      create index windows_src on windows(src);
      create table sources(src text primary key, sig text not null) without rowid;
      insert into windows values (x'00112233445566778899aabbccddeeff', 'file:Private/Note 3.md');
      insert into sources select 'file:Private/Note ' || value || '.md', 'old' from json_each('[0,1,2,3,4,5,6,7]');`);
    db.close();
    const f = await v.open();
    expect(f.check(v.passage(3))).toBe("unavailable");
    await f.update({ vault: new Vault(v.root), index: v.index });
    expect(f.ready).toBe(true);
    expect(f.check(v.passage(3))).toBe("quotes");
    const after = new Database(v.file, { readonly: true });
    const names = after
      .prepare("select name from sqlite_master where type = 'table'")
      .pluck()
      .all();
    after.close();
    expect(names).toContain("prints");
    expect(names).not.toContain("windows");
    expect(names).not.toContain("sources");
    expect(table(v.file).sources).toHaveLength(8);
  });
});
