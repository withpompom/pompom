// Compares the last `pnpm screens` run (design/screens/out/) with the committed baselines in
// design/screens/ (the BASELINE list), with the same report as screens:compare, written to
// design/screens/out/compare/. Not part of `pnpm test`: the baselines are drawn on the Mac, and Linux
// draws fonts differently. See design/screens/README.md.
//
//   pnpm screens:check [--threshold 0.1] [--min-pixels 10]
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { BASELINE } from "./screens-baseline.ts";
import {
  compareAndReport,
  MIN_PIXELS,
  numberOption,
  summary,
  THRESHOLD,
} from "./screens-compare.ts";

const SCREENS = join(import.meta.dirname, "../design/screens");
const OUT = join(SCREENS, "out");
const { values } = parseArgs({
  options: { threshold: { type: "string" }, "min-pixels": { type: "string" } },
});
if (!existsSync(OUT)) {
  process.stderr.write("No pictures in design/screens/out/: run pnpm screens first.\n");
  process.exit(2);
}
let threshold: number;
let minPixels: number;
try {
  threshold = numberOption(values.threshold, "threshold", THRESHOLD);
  minPixels = numberOption(values["min-pixels"], "min-pixels", MIN_PIXELS);
} catch (e) {
  process.stderr.write(`${(e as Error).message}\n`);
  process.exit(2);
}
const result = compareAndReport(SCREENS, OUT, {
  names: BASELINE,
  threshold,
  minPixels,
  out: join(OUT, "compare"),
});
process.stdout.write(`${summary(result.counts)}\n${result.page}\n`);
