// How long Ask waits for the search worker cold (started fresh) and warm, at each size, against
// the same searches on the main thread (docs/ask-followups-plan.md, section 6).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SearchIndex, Vault } from "@pompom/core";
import { generateVault } from "@pompom/testkit";
import { search } from "../packages/core/src/search/search.ts";
import { endSearchThread, searchOffThread, warmSearchThread } from "../packages/core/src/search/search-thread.ts";

process.env.POMPOM_HOME ??= mkdtempSync(join(tmpdir(), "pompom-bench-home-"));
const sizes = (process.argv[2] ?? "100000").split(",").map(Number);
const fmt = (x: number) => (x < 10 ? x.toFixed(1) : x.toFixed(0));
const EN = ["world model", "training data"];
const ZH = ["世界模型", "训练"];
for (const n of sizes) {
  const work = mkdtempSync(join(tmpdir(), `pompom-askcold-${n}-`));
  generateVault({ out: join(work, "vault"), notes: n, seed: 1 });
  const index = new SearchIndex(new Vault(join(work, "vault")), join(work, "cache"));
  index.sync();
  const options = { limit: 30, now: Date.now(), pdfs: true };
  const time = async (f: () => Promise<unknown> | unknown) => {
    const t = performance.now();
    await f();
    return performance.now() - t;
  };
  const row: string[] = [];
  for (let run = 0; run < 3; run++) {
    endSearchThread(index);
    const coldEn = await time(() => searchOffThread(index, EN, options));
    const warmEn = await time(() => searchOffThread(index, EN, options));
    endSearchThread(index);
    const coldZh = await time(() => searchOffThread(index, ZH, options));
    const warmZh = await time(() => searchOffThread(index, ZH, options));
    // Started as Ask begins: the model's first call (about a second) passes before the search.
    endSearchThread(index);
    warmSearchThread(index);
    await new Promise((r) => setTimeout(r, 1000));
    const startedZh = await time(() => searchOffThread(index, ZH, options));
    const mainEn = await time(() => EN.map((q) => search(index, q, options)));
    const mainZh = await time(() => ZH.map((q) => search(index, q, options)));
    row.push(
      `n=${n} run ${run + 1}: cold en ${fmt(coldEn)}, warm en ${fmt(warmEn)}, cold zh ${fmt(coldZh)}, warm zh ${fmt(warmZh)}, started 1 s ahead zh ${fmt(startedZh)}, main en ${fmt(mainEn)}, main zh ${fmt(mainZh)} ms`,
    );
    console.log(row.at(-1));
  }
  endSearchThread(index);
  index.close();
}
