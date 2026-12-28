// Write packages/core/examples/list.json from the example files themselves: the shipped list of
// example paths and hashes (docs/examples-day0-plan.md). Run after any change to the examples:
//   pnpm exec tsx --conditions=source scripts/examples-list.ts
// packages/core/src/examples/bundle.test.ts fails while the list is out of date.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  examplesRoot,
  LIST_FILE,
  listFromFiles,
  listText,
} from "../packages/core/src/examples/bundle.ts";

const list = listFromFiles();
writeFileSync(join(examplesRoot(), LIST_FILE), listText(list));
console.log(`${list.length} examples listed in ${join(examplesRoot(), LIST_FILE)}`);
