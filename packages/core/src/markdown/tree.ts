// The note's tree, as core's parser reads it: remark with front matter, GFM, maths and Obsidian's
// syntax. Kept apart from parse.ts, which needs Node, so the page can parse too (find and replace's
// check, docs/find-replace-plan.md 4.4). No Node or browser dependency.

import type { Root } from "mdast";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { remarkOpenBrackets } from "./open-brackets.ts";
import { remarkObsidian } from "./remark-obsidian.ts";

const processor = unified()
  .use(remarkParse)
  .use(remarkFrontmatter, ["yaml"])
  .use(remarkGfm)
  .use(remarkOpenBrackets)
  .use(remarkMath, { singleDollarTextMath: false })
  .use(remarkObsidian);

/** Stands in for a `$` of an opener that makes no formula; the same length, so places stay put. */
const NOT_MATHS = "\uE000";

/**
 * Parse, with maths blocks only where the editor draws them: a `$$` that never closes, or a block
 * with a blank line inside, is left as the words it is instead of turning the rest of the note into
 * one formula (decided 11 October 2026). Such an opener is hidden from the parser and the parse run
 * again, at most a few times; the hidden `$` come back in the text.
 */
export function parseTreeUncached(text: string): Root {
  let source = text;
  for (let round = 0; round < 8; round++) {
    const tree = processor.runSync(processor.parse(source), source) as Root;
    if (text.includes(NOT_MATHS)) return tree;
    const openers: number[] = [];
    const maths: Array<{ type: string; position?: Root["position"] }> = [];
    const find = (node: { type: string; children?: unknown[] }) => {
      if (node.type === "math") maths.push(node as (typeof maths)[number]);
      for (const child of node.children ?? []) find(child as typeof node);
    };
    find(tree);
    for (const node of maths) {
      if (node.position?.start.offset === undefined) continue;
      const from = node.position.start.offset;
      const raw = source.slice(from, node.position.end.offset).trim();
      if (/\$\$$/.test(raw) && raw.length >= 4 && !/\n\s*\n/.test(raw)) continue;
      const at = source.indexOf("$$", from);
      if (at >= 0) openers.push(at);
    }
    if (openers.length === 0) {
      if (round > 0) restore(tree);
      return tree;
    }
    for (const at of openers)
      source = `${source.slice(0, at)}${NOT_MATHS}${NOT_MATHS}${source.slice(at + 2)}`;
  }
  const tree = processor.runSync(processor.parse(source), source) as Root;
  restore(tree);
  return tree;
}

/** Give back the `$` hidden from the parser, wherever the words ended up. */
function restore(node: { value?: unknown; children?: unknown[] }) {
  if (typeof node.value === "string" && node.value.includes(NOT_MATHS))
    node.value = node.value.replaceAll(NOT_MATHS, "$");
  for (const child of node.children ?? []) restore(child as typeof node);
}
