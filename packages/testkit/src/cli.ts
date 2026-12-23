import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { generateVault } from "./generate.ts";
import { generateMessyVault } from "./messy.ts";

const { values } = parseArgs({
  options: {
    notes: { type: "string", default: "1000" },
    seed: { type: "string", default: "1" },
    out: { type: "string" },
    messy: { type: "boolean", default: false },
    scale: { type: "string", default: "1" },
  },
});

// `pnpm gen-vault --messy [--scale 0.1]`: a vault shaped like real exports (packages/testkit/src/messy.ts).
if (values.messy) {
  const out = values.out ?? mkdtempSync(join(tmpdir(), "pompom-messy-"));
  const r = generateMessyVault({ out, scale: Number(values.scale), seed: Number(values.seed) });
  console.log(`${r.notes} notes, ${r.files} other files, ${r.folders.length} folders\n${r.out}`);
  process.exit(0);
}

const notes = Number(values.notes);
const out = values.out ?? mkdtempSync(join(tmpdir(), `pompom-vault-${notes}-`));
const started = performance.now();
const result = generateVault({ out, notes, seed: Number(values.seed) });
const seconds = ((performance.now() - started) / 1000).toFixed(1);
console.log(
  `${result.notes} notes, ${result.links} links (${result.brokenLinks} broken), ` +
    `${(result.bytes / 1e6).toFixed(1)} MB in ${seconds}s\n${result.out}`,
);
