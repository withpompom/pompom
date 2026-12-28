// What Settings says after Put back, in this system's words (docs/markdown-reader-step3-plan.md,
// "Settings: Markdown files"; Linux's words in step 4, part 5).
import { namesFor, type SystemNames } from "../../../packages/core/src/platform/names.ts";

export type Restored = {
  type: string;
  result: "restored" | "none recorded" | "not installed" | "changed since" | "not asked";
  app?: string;
};

/** One kind of Markdown file as Settings' status gives it. */
export interface MarkdownKind {
  ext: string;
  pompom: boolean;
  /** The app that opens it now, when not Pompom. */
  app?: string;
}

const listed = (words: string[]) =>
  words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/**
 * What the row says once Pompom opens `.md` files. Where another kind is not Pompom's (a clean Mac
 * gives it .md and .markdown by itself, and not .mdown and .mkd; 18 December 2026), each is
 * named, so the Use Pompom button beside the words says what it is still for. `named` is false on
 * Windows, whose own names for apps are not for reading.
 */
export function opensNowLine(kinds: MarkdownKind[], named = true): string {
  const rest = kinds.filter((k) => !k.pompom);
  if (rest.length === 0) return "Pompom opens them now.";
  const ours = listed(kinds.filter((k) => k.pompom).map((k) => `.${k.ext}`));
  const apps = [...new Set(rest.map((k) => k.app))];
  const others = listed(rest.map((k) => `.${k.ext}`));
  const by = apps.every((a) => a === undefined)
    ? `No app is chosen for ${others} files.`
    : named && apps.every((a) => a !== undefined)
      ? `${others} files open in ${listed(apps as string[])}.`
      : `${others} files do not open in Pompom yet.`;
  return `Pompom opens ${ours} files now. ${by}`;
}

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
