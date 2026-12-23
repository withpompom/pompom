// What Settings says after Put back, in this system's words (docs/markdown-reader-step3-plan.md,
// "Settings: Markdown files"; Linux's words in step 4, part 5).
import { namesFor, type SystemNames } from "../../../packages/core/src/platform/names.ts";

export type Restored = {
  type: string;
  result: "restored" | "none recorded" | "not installed" | "changed since" | "not asked";
  app?: string;
};

/** What Put back did, in one or two sentences: the same type said once. */
export function restoredLine(out: Restored[], names: SystemNames = namesFor("mac")): string {
  if (out.length === 0) return "Pompom was not the default, so there was nothing to change back.";
  const back = [...new Set(out.filter((t) => t.result === "restored").map((t) => t.app))];
  const lines: string[] = [];
  if (back.length) lines.push(`${back.join(" and ")} opens Markdown files again.`);
  if (out.some((t) => t.result === "changed since" || t.result === "not asked"))
    lines.push(
      names.here === "mac"
        ? "Where you chose another app since, or macOS changed the kind, it is left as it is."
        : "Where you chose another app since, it is left as it is.",
    );
  const gone = [...new Set(out.filter((t) => t.result === "not installed").map((t) => t.app))];
  if (gone.length)
    lines.push(
      `${gone.join(" and ")} is not installed any more: to choose an app, ${names.chooseApp}.`,
    );
  if (!back.length && !gone.length && out.some((t) => t.result === "none recorded"))
    lines.push(`No app opened them before Pompom: to choose one, ${names.chooseApp}.`);
  return lines.join(" ");
}
