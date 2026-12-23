// Imported HTML is data. All converters share the renderer's allowlist and the same tree budget.
import type { Root, RootContent } from "hast";
import { fromHtml } from "hast-util-from-html";
import { sanitiseHtml } from "../render/render.ts";
import { LIMITS } from "./limits.ts";
import { SourceError } from "./source.ts";

export class ImportHtmlError extends SourceError {}

export function htmlTree(html: string, fragment = true): Root {
  if (Buffer.byteLength(html) > LIMITS.note)
    throw new ImportHtmlError("The note's HTML is too large.");
  const tree = fromHtml(html, { fragment });
  const pending: { node: Root | RootContent; depth: number }[] = [{ node: tree, depth: 0 }];
  let count = 0;
  while (pending.length) {
    const { node, depth } = pending.pop() as (typeof pending)[number];
    if (++count > LIMITS.nodes || depth > LIMITS.depth)
      throw new ImportHtmlError("The note's HTML is too complex or nests too deeply.");
    if ("children" in node)
      for (const child of node.children) pending.push({ node: child, depth: depth + 1 });
  }
  return tree;
}

export function sanitiseImportHtml(html: string): { tree: Root; dropped: string[] } {
  htmlTree(html);
  const clean = sanitiseHtml(html);
  return { tree: htmlTree(clean.html), dropped: clean.dropped };
}

export function markdownTable(rows: string[][]): string {
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (!width) return "";
  if (width * (rows.length + 1) > LIMITS.nodes)
    throw new ImportHtmlError("HTML table expands to too many cells.");
  const row = (values: string[]) =>
    `| ${Array.from({ length: width }, (_, i) => values[i] ?? "").join(" | ")} |`;
  return `\n\n${[row(rows[0] ?? []), row(Array(width).fill("---")), ...rows.slice(1).map(row)].join("\n")}\n\n`;
}

export function codeFence(text: string, minimum = 3): string {
  let length = minimum;
  for (const match of text.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
  return "`".repeat(length);
}
