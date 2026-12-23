// This computer's names for its own parts, as the browser tells which system it is on (the server
// is on the same computer): docs/markdown-reader-step4-plan.md, part 5.
import { hereFromBrowser, namesFor } from "../../../packages/core/src/platform/names.ts";

export const NAMES = namesFor(
  hereFromBrowser(typeof navigator === "undefined" ? "" : navigator.platform),
);
