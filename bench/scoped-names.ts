// Scoped link names (docs/scoped-names-plan.md): how long the upgrade from schema 23 to 24 holds the
// index's write lock at start, and what a restricted reader's name lookup costs afterwards.
//
// On generated vaults: the full build; then the cache taken back to schema 23 (as the migration
// tests do), and the open that upgrades it timed against an open of the same cache once upgraded;
// then `publicNames` lookups and a restricted resolution of the most shared name, with and without
// the public names.
//
// Usage: pnpm bench:scoped-names [1000,10000,100000]
// Writes only to the system temp folder; never point it at a real vault.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateVault } from "@pompom/testkit";
import { publicOnly } from "../packages/core/src/privacy/shadow.ts";
import { SearchIndex } from "../packages/core/src/search/store.ts";
import { Vault } from "../packages/core/src/vault/vault.ts";

process.env.POMPOM_HOME = mkdtempSync(join(tmpdir(), "pompom-scoped-names-home-"));
const sizes = (process.argv.slice(2).find((a) => /^\d/.test(a)) ?? "1000,10000,100000")
  .split(",")
  .map(Number);

const q = (xs: number[], p: number) =>
  [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] as number;
const ms = (xs: number[]) =>
  `p50 ${q(xs, 0.5).toFixed(2)}  p95 ${q(xs, 0.95).toFixed(2)}  max ${Math.max(...xs).toFixed(2)} ms`;
const time = <T>(run: () => T): [T, number] => {
  const t = performance.now();
  const out = run();
  return [out, performance.now() - t];
};

function asV23(db: SearchIndex["db"]) {
  db.exec("drop index if exists notes_public_link; drop table if exists note_aliases");
  for (const c of ["link_key", "link_pub"]) db.exec(`alter table notes drop column ${c}`);
  db.prepare("update meta set v = '23' where k = 'schema'").run();
}

for (const n of sizes) {
  const dir = mkdtempSync(join(tmpdir(), `pompom-scoped-names-${n}-`));
  try {
    const root = join(dir, "vault");
    generateVault({ out: root, notes: n, seed: 1 });
    const vault = new Vault(root);
    const cache = join(dir, "cache");
    const [, build] = time(() => {
      const s = new SearchIndex(vault, cache);
      s.sync();
      s.close();
    });
    const upgrades: number[] = [];
    const opens: number[] = [];
    let rows = { notes: 0, aliases: 0 };
    for (let round = 0; round < 3; round++) {
      const back = new SearchIndex(vault, cache);
      asV23(back.db);
      back.close();
      const [up, upgrade] = time(() => new SearchIndex(vault, cache));
      const schema = (up.db.prepare("select v from meta where k = 'schema'").get() as { v: string })
        .v;
      if (schema !== "24") throw new Error(`upgrade ended at schema ${schema}`);
      rows = {
        notes: (up.db.prepare("select count(*) n from notes where link_key is not null").get() as {
          n: number;
        }).n,
        aliases: (up.db.prepare("select count(*) n from note_aliases").get() as { n: number }).n,
      };
      up.close();
      upgrades.push(upgrade);
      const [again, open] = time(() => new SearchIndex(vault, cache));
      again.close();
      opens.push(open);
    }
    const s = new SearchIndex(vault, cache);
    const names = s.publicNames();
    const resolver = s.resolver();
    const visible = publicOnly(s);
    // The most shared names, by file name.
    const shared = (
      s.db
        .prepare(
          "select link_key k, count(*) c from notes group by link_key order by c desc, k limit 20",
        )
        .all() as { k: string; c: number }[]
    ).map((r) => r.k);
    const lookups: number[] = [];
    const withNames: number[] = [];
    const without: number[] = [];
    for (let i = 0; i < 200; i++)
      for (const k of shared) {
        lookups.push(time(() => names.notes(k))[1]);
        withNames.push(time(() => resolver.resolveTarget(k, "", false, visible, names))[1]);
        without.push(time(() => resolver.resolveTarget(k, "", false, visible))[1]);
      }
    s.close();
    const extra = upgrades.map((u, i) => u - (opens[i] as number));
    console.log(
      [
        `${n} notes: build ${(build / 1000).toFixed(1)} s; ${rows.notes} notes keyed, ${rows.aliases} alias rows`,
        `  open that upgrades 23 to 24: ${upgrades.map((u) => u.toFixed(0)).join(" / ")} ms; open after: ${opens.map((o) => o.toFixed(0)).join(" / ")} ms; the upgrade's own share ${extra.map((e) => e.toFixed(0)).join(" / ")} ms`,
        `  publicNames().notes, 20 most shared names: ${ms(lookups)}`,
        `  restricted resolve with the public names: ${ms(withNames)}`,
        `  restricted resolve without (as before):  ${ms(without)}`,
        `  most shared: ${shared.slice(0, 5).join(", ")}`,
      ].join("\n"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
