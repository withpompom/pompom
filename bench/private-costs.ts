// What the Private rule's checks cost today, before any is relaxed or made faster
// (docs/private-strictness-plan.md, section 5: the before-numbers). Timed in this process on
// generated vaults; the copy check (A1 to A7) has its own bench (bench/quote-catchup.ts) and Ask's
// chain check per turn (I30) is timed by bench/ask.ts, so neither is repeated here.
//
//   I1   readPolicy: one call, `pompom.yaml` read from disk each time.
//   I33  search's private dot: the privacyOf calls a page of results makes, against the search.
//   I11  restricted search (publicOnly) against the same search on Pompom's own screen.
//   I12  shadowedLinks: the first restricted read after a write (worked out anew), and kept.
//   I26  judging a folder move out of Private: up to 2,000 notes and every referrer read again.
//
// Usage: pnpm bench:private-costs [10000,100000]. Writes only to the system temp folder.
import { appendFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SearchIndex, Vault, VaultWriter } from "@pompom/core";
import { generateVault } from "@pompom/testkit";
import { judgeMoves } from "../packages/core/src/files/folder.ts";
import { readPolicy } from "../packages/core/src/privacy/classify.ts";
import { shadowedLinks } from "../packages/core/src/privacy/shadow.ts";
import { search } from "../packages/core/src/search/search.ts";

const sizes = (process.argv[2] ?? "10000,100000").split(",").map(Number);
const QUERIES = ["robot", "attention", "gripper friction", "meeting notes", "the", "sleep", "研究"];
const ROUNDS = 5;
const MOVE_CAP = 2_000;

const ms = (t: number) => `${t.toFixed(t < 10 ? 2 : 0)} ms`;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? NaN;
const time = (f: () => unknown) => {
  const t = performance.now();
  f();
  return performance.now() - t;
};

const rows: string[] = [];
const say = (line: string) => {
  console.log(line);
  rows.push(line);
};

for (const n of sizes) {
  const work = mkdtempSync(join(tmpdir(), `pompom-private-costs-${n}-`));
  try {
    const dir = join(work, "vault");
    const cache = join(work, "cache");
    generateVault({ out: dir, notes: n, seed: 1 });
    // A private tag, so the policy has something to parse, as on a real vault.
    writeFileSync(join(dir, "pompom.yaml"), "private_tags:\n  - diary\n  - health\n");
    const vault = new Vault(dir);
    const index = new SearchIndex(vault, cache);
    const t0 = performance.now();
    index.sync();
    say(`${n}: indexed in ${((performance.now() - t0) / 1000).toFixed(1)} s`);

    // I1: readPolicy, many calls.
    const CALLS = 10_000;
    const policyTotal = time(() => {
      for (let i = 0; i < CALLS; i++) readPolicy(vault);
    });
    say(`${n}: I1 readPolicy ${((policyTotal / CALLS) * 1000).toFixed(1)} µs a call (${CALLS} calls)`);

    // I33 and I11: each query, own screen against restricted, median of ROUNDS after one warm-up.
    let own = 0;
    let dot = 0;
    let restricted = 0;
    for (const q of QUERIES) {
      search(index, q);
      search(index, q, { publicOnly: true });
      const ownTimes: number[] = [];
      const dotTimes: number[] = [];
      const restrictedTimes: number[] = [];
      for (let r = 0; r < ROUNDS; r++) {
        let found: ReturnType<typeof search> = [];
        ownTimes.push(time(() => (found = search(index, q))));
        // The dot's own share: the privacyOf the page makes, again on the same paths.
        dotTimes.push(
          time(() => {
            for (const f of found) index.privacyOf(f.path);
          }),
        );
        restrictedTimes.push(time(() => search(index, q, { publicOnly: true })));
      }
      own += median(ownTimes);
      dot += median(dotTimes);
      restricted += median(restrictedTimes);
    }
    const k = QUERIES.length;
    say(
      `${n}: I33 search ${ms(own / k)} a query on the own screen, of which the private dot ${ms(dot / k)} (${((100 * dot) / own).toFixed(1)}%)`,
    );
    say(
      `${n}: I11 restricted search ${ms(restricted / k)} a query (own screen ${ms(own / k)}; ${((restricted / own) * 100 - 100).toFixed(0)}% more)`,
    );

    // I12: shadowedLinks, cold after a write, then kept.
    const cold: number[] = [];
    const warm: number[] = [];
    for (let r = 0; r < 3; r++) {
      const p = `Bench write ${r}.md`;
      writeFileSync(join(dir, p), `# Bench write ${r}\n\nA link to [[Attention]] at ${Date.now()}.\n`);
      index.syncPaths([p]);
      cold.push(time(() => shadowedLinks(index)));
      warm.push(time(() => shadowedLinks(index)));
    }
    say(`${n}: I12 shadowedLinks ${ms(median(cold))} after each write, ${ms(median(warm))} kept`);

    // I26: a folder of up to 2,000 notes moving out of Private, judged as the move question does.
    const priv = readdirSync(join(dir, "Private"))
      .filter((f) => f.endsWith(".md"))
      .sort()
      .slice(0, MOVE_CAP)
      .map((f) => `Private/${f}`);
    const writer = new VaultWriter(vault, cache);
    try {
      const judge: number[] = [];
      for (let r = 0; r < 3; r++) {
        judge.push(
          time(() => {
            // The question reads every moving note again from disk, as Files does.
            const texts = new Map(priv.map((p) => [p, vault.readBytes(p).toString("utf8")]));
            judgeMoves(
              { index, writer, policy: readPolicy(vault), texts },
              priv.map((p) => ({ from: p, to: `Moved/${p.slice("Private/".length)}` })),
            );
          }),
        );
      }
      say(`${n}: I26 judging a move of ${priv.length} notes out of Private ${ms(median(judge))}`);
    } finally {
      writer.close();
    }
    index.close();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.env.BENCH_OUT) appendFileSync(process.env.BENCH_OUT, `${rows.join("\n")}\n`);
