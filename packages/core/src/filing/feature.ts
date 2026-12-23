// Whether night filing is on (docs/preview-additions-plan.md, "The switch"): its piece of
// `pompom features`, as this process runs it. Off means no `file` commands (their `feature`), no
// "Also in" marks or lines, no links carried by a task move, and no screen parts.
import type { Context } from "../commands/context.ts";
import { featuresAtStart } from "../features.ts";

export const PIECE = "night-filing" as const;

/** Whether this process runs night filing. */
export const nightFilingOn = (ctx: Context) =>
  (ctx.options.features ?? featuresAtStart())[PIECE] === true;

/** How far back "File my days" looks the first time, in days (section 13; D8). */
export const LOOK_BACK_DAYS = 30;

/** How many suggestions the card shows at a time, with "Show 20 more" (section 13). */
export const PER_PAGE = 20;

/**
 * Whether task lines are filed (D4: "once moving a task updates its embeds"). On since moving a
 * task carries other notes' links to its block in the same change (tasks/task-writes.ts).
 */
export const FILE_TASKS = true;
