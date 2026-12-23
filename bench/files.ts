// The Files panel's speed: `files list` for the top of the vault, a folder of 5,000 notes, and a filter,
// on generated vaults. Budget: under 100 ms each. A folder's files on its page (docs/note-files-plan.md
// 13.3): 10,000 pictures in one folder, the first 48 tiles under 200 ms, a later page under 50 ms,
// the page asked again after a change (its counts and summary) under 100 ms. Writes only to the
// system temp folder.
// Usage: pnpm bench:files [1000,10000,100000]
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMANDS, Context, SearchIndex, Vault } from "@pompom/core";
import { Scope } from "../packages/core/src/privacy/scope.ts";
import { generateVault } from "@pompom/testkit";

const sizes = (process.argv[2] ?? "1000,10000,100000").split(",").map(Number);
const BUDGET_MS = 100;
const HIDDEN = 50_000;
const PICTURES = 10_000;
// The smallest PNG: what is timed is the listing, not the bytes.
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
    "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082",
  "hex",
);

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const p = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))] as number;
  return { p50: p(0.5), p95: p(0.95), max: p(1) };
};
const fmt = (x: number) => (x < 10 ? x.toFixed(1) : x.toFixed(0));

let failed = false;
for (const n of sizes) {
  const work = mkdtempSync(join(tmpdir(), `pompom-bench-files-${n}-`));
  const vaultDir = join(work, "vault");
  const cache = join(work, "cache");
  try {
    generateVault({ out: vaultDir, notes: n, seed: 1 });
    // One folder of 5,000 notes, as a vault that kept everything in one place would have.
    mkdirSync(join(vaultDir, "Big"));
    for (let i = 0; i < 5000; i++)
      writeFileSync(
        join(vaultDir, "Big", `Note ${String(i).padStart(4, "0")}.md`),
        `---\nid: big${i}\n---\n\nBig note ${i}\n\n- [ ] task ${i}\n`,
      );
    // 50,000 private notes that all match the word "hidden": a reader without the Private grant
    // must not pay for them when filtering.
    mkdirSync(join(vaultDir, "Hush"));
    for (let i = 0; i < HIDDEN; i++)
      writeFileSync(
        join(vaultDir, "Hush", `Hidden ${i}.md`),
        "---\ntags: [secret]\n---\n\nHidden.\n",
      );
    // 10,000 pictures in one folder, as an attachments folder holds them; a third used by notes
    // elsewhere, ten to a note, so a reader without the grant has users to check.
    mkdirSync(join(vaultDir, "Pics"));
    mkdirSync(join(vaultDir, "Pic notes"));
    const name = (i: number) => `IMG_${String(i).padStart(5, "0")}${i % 7 === 0 ? " copy" : ""}.png`;
    for (let i = 0; i < PICTURES; i++) writeFileSync(join(vaultDir, "Pics", name(i)), PNG);
    for (let i = 0; i < PICTURES; i += 30) {
      const embeds = Array.from({ length: 10 }, (_, k) => `![[Pics/${name(i + k * 3)}]]`).join("\n");
      writeFileSync(join(vaultDir, "Pic notes", `Album ${i / 30}.md`), `Album ${i}.\n\n${embeds}\n`);
    }
    let t = performance.now();
    const first = new SearchIndex(new Vault(vaultDir), cache);
    first.sync();
    first.close();
    const build = performance.now() - t;

    const ctx = new Context({ vault: vaultDir, cacheDir: cache });
    ctx.index();
    const list = COMMANDS.find((c) => c.name === "files list");
    if (!list) throw new Error("no files list command");
    const scope = new Scope(ctx.index(), ctx.vault());
    const time = async (input: Record<string, unknown>, outside = false) => {
      const xs: number[] = [];
      for (let i = 0; i < 25; i++) {
        t = performance.now();
        if (outside) await list.scoped?.({ scope, now: Date.now() }, list.input.parse(input));
        else await list.run(ctx, list.input.parse(input));
        xs.push(performance.now() - t);
      }
      return stats(xs.slice(2));
    };
    const cases: [string, Record<string, unknown>, boolean?, number?][] = [
      ["top", {}],
      ["top, recent", { sort: "recent" }],
      ["Big, first page", { folder: "Big" }],
      ["Big, recent", { folder: "Big", sort: "recent" }],
      ["Big, 500 rows", { folder: "Big", limit: 500 }],
      ["filter 'note 04'", { filter: "note 04" }],
      ["filter 'big'", { filter: "big" }],
      ["outside, 'hidden'", { filter: "hidden" }, true],
      ["outside, 'hidden' p2", { filter: "hidden", limit: 1 }, true],
      ["Pics, first 48", { folder: "Pics", files: true, limit: 48 }, false, 200],
      ["Pics, later 48", { folder: "Pics", files: true, limit: 48, offset: 4800 }, false, 50],
      ["Pics, page again", { folder: "Pics" }, false, 100],
      ["outside, Pics 48", { folder: "Pics", files: true, limit: 48 }, true, 200],
      ["outside, later 48", { folder: "Pics", files: true, limit: 48, offset: 4800 }, true, 50],
      ["outside, Pics page", { folder: "Pics" }, true, 100],
    ];
    console.log(`\n${n.toLocaleString()} notes (+5,000 in Big, +50,000 hidden, +10,000 pictures): built in ${(build / 1000).toFixed(1)} s`);
    for (const [label, input, outside, budget = BUDGET_MS] of cases) {
      const s = await time(input, outside);
      const ok = s.p95 < budget;
      if (!ok) failed = true;
      console.log(`  ${label.padEnd(18)} p50 ${fmt(s.p50)} ms  p95 ${fmt(s.p95)} ms  max ${fmt(s.max)} ms  ${ok ? "ok" : `OVER ${budget} ms`}`);
    }
    ctx.close();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
if (failed) process.exitCode = 1;
