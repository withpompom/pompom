// The Graph's printout (docs/graph print plan, section 6): `graph print` for Pompom's own screen and
// for the terminal without the grant, on the realistic vault and generated vaults, with the sheets,
// the names printed as numbers and the page's size. Writes only to the system temp folder.
// Usage: pnpm bench:graph-print [realistic,1000,10000,100000]
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMANDS, Context } from "@pompom/core";
import { generateVault } from "@pompom/testkit";
import { runForClient } from "../packages/core/src/privacy/egress.ts";

const which = (process.argv[2] ?? "realistic,1000,10000").split(",");
const c = COMMANDS.find((x) => x.name === "graph print");
if (!c) throw new Error("no graph print");
const ms = (x: number) => (x < 10 ? x.toFixed(1) : x.toFixed(0));

for (const w of which) {
  const work = mkdtempSync(join(tmpdir(), "pompom-bench-print-"));
  const vault = join(work, "vault");
  try {
    if (w === "realistic") cpSync("fixtures/realistic-vault", vault, { recursive: true });
    else generateVault({ out: vault, notes: Number(w), seed: 1 });
    const cacheDir = join(work, "cache");
    const own = new Context({ vault, cacheDir, client: "browser" });
    own.index();
    const say = (who: string, r: any, took: number) =>
      console.log(
        `  ${who.padEnd(10)} ${ms(took).padStart(6)} ms  ${r.refused ? `refused: ${r.refused}` : `${r.notes} notes, ${r.sheets} sheets, ${r.numbers} numbers, edge refs ${r.edge_refs?.placed} (${r.edge_refs?.left_off} left off), list ${r.list_sheets} sheets`}, ${((r.html?.length ?? 0) / 1e6).toFixed(2)} MB`,
      );
    console.log(`\n${w}:`);
    // The first asks build the kept map; time the second.
    await c.run(own, c.input.parse({}));
    let t = performance.now();
    say("own", await c.run(own, c.input.parse({})), performance.now() - t);
    const term = new Context({ vault, cacheDir });
    // The terminal's first ask opens its own reading of the vault; the second is warm.
    t = performance.now();
    say("scoped", (await runForClient(c as never, term, c.input.parse({}))).output, performance.now() - t);
    t = performance.now();
    say("scoped 2", (await runForClient(c as never, term, c.input.parse({}))).output, performance.now() - t);
    own.close();
    term.close();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
