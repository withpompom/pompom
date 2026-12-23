// Logseq's file graphs: page properties become YAML, block properties stay beside their blocks.
// References are mapped across the whole graph; queries and unknown workflow states stay text.
import { visit } from "unist-util-visit";
import { parseNote } from "../markdown/parse.ts";
import { stringify } from "../yaml-quiet.ts";
import { Spool, SpoolTexts, type Texts } from "./spool.ts";

export interface ImportWarning {
  path: string;
  why: string;
  link?: string;
}

const UUID = "[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}";
const ID = new RegExp(`^\\s+id::\\s*(${UUID})\\s*$`);

/** Code, HTML and front matter are never read as outline syntax. */
export function protectedSpans(path: string, text: string): [number, number][] {
  const out: [number, number][] = [];
  visit(parseNote(path, text).tree, (n) => {
    if (!["code", "inlineCode", "html", "yaml"].includes(n.type)) return;
    const a = n.position?.start.offset;
    const b = n.position?.end.offset;
    if (a !== undefined && b !== undefined) out.push([a, b]);
  });
  return out;
}

const names = (value: string) =>
  value
    .split(/,\s*/)
    .map((s) => s.trim().replace(/^\[\[|\]\]$/g, ""))
    .filter(Boolean);

/** `asWritten`: notes kept byte for byte, with properties among their words: none of it is converted. */
export function convertLogseq(
  texts: Texts,
  warnings: ImportWarning[],
  asWritten: ReadonlySet<string> = new Set(),
): void {
  const spool = new Spool();
  try {
    convert(texts, warnings, new SpoolTexts(spool), asWritten);
  } finally {
    spool.close();
  }
}

function convert(
  texts: Texts,
  warnings: ImportWarning[],
  outlines: SpoolTexts,
  asWritten: ReadonlySet<string>,
): void {
  const blocks = new Map<string, { path: string; line: number } | null>();
  for (const [path, original] of texts) {
    if (asWritten.has(path)) continue;
    if (!/(^|\/)(pages|journals)\//.test(path) && !/^\s*[\w-]+::\s/m.test(original)) continue;
    let text = original;
    const props: Record<string, unknown> = Object.create(null);
    if (!/^---[ \t]*\n/.test(text)) {
      const lines = text.split("\n");
      let at = 0;
      for (; at < lines.length; at++) {
        const m = /^([\w-]+)::\s*(.*)$/.exec(lines[at] as string);
        if (!m) break;
        const key = m[1] === "alias" ? "aliases" : (m[1] as string);
        if (Object.hasOwn(props, key)) {
          warnings.push({ path, why: "Repeated Logseq page properties kept as text" });
          break;
        }
        props[key] = /^(tags|aliases)$/.test(key) ? names(m[2] as string) : m[2];
      }
      if (at) text = `---\n${stringify(props)}---\n${lines.slice(at).join("\n")}`;
    }
    const spans = protectedSpans(path, text);
    const lines = text.split("\n");
    const ids = new Map<number, string>();
    const blockIds = new Map<number, string[]>();
    const stack: { indent: number; line: number }[] = [];
    let offset = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] as string;
      const protectedLine = spans.some(([a, b]) => offset >= a && offset < b);
      offset += line.length + 1;
      if (protectedLine) continue;
      const item = /^(\s*)-\s/.exec(line);
      if (item) {
        const indent = (item[1] as string).replace(/\t/g, "    ").length;
        while (stack.length && (stack.at(-1)?.indent ?? 0) >= indent) stack.pop();
        stack.push({ indent, line: i });
        lines[i] = line.replace(/^(\s*- )TODO\s+/, "$1[ ] ").replace(/^(\s*- )DONE\s+/, "$1[x] ");
      }
      const m = ID.exec(line);
      const indent = /^\s*/.exec(line)?.[0].replace(/\t/g, "    ").length ?? 0;
      const parent = stack.findLast((p) => p.indent < indent);
      if (!m || !parent) continue;
      const id = (m[1] as string).toLowerCase();
      if (blocks.has(id)) {
        blocks.set(id, null);
        warnings.push({ path, why: `Duplicate Logseq block id ${id}; references kept as text` });
      } else blocks.set(id, { path, line: parent.line });
      ids.set(i, id);
      blockIds.set(parent.line, [...(blockIds.get(parent.line) ?? []), id]);
    }
    for (const ids of blockIds.values())
      if (ids.length > 1) {
        for (const id of ids) blocks.set(id, null);
        warnings.push({ path, why: "Several block ids on one Logseq block; kept as text" });
      }
    outlines.set(path, JSON.stringify({ lines, ids: [...ids] }));
  }
  for (const [path, saved] of outlines) {
    const o = JSON.parse(saved) as { lines: string[]; ids: [number, string][] };
    const skip = new Set<number>();
    for (const [line, id] of o.ids) {
      const block = blocks.get(id);
      if (!block || block.path !== path) continue;
      o.lines[block.line] += ` ^${id}`;
      skip.add(line);
    }
    texts.set(path, o.lines.filter((_, i) => !skip.has(i)).join("\n"));
  }
  for (const [path, text] of texts) {
    if (asWritten.has(path)) continue;
    if (!text.includes("((") && !text.includes("{{")) continue;
    const spans = protectedSpans(path, text);
    const pattern = new RegExp(
      `\\{\\{embed\\s+\\(\\((${UUID})\\)\\)\\s*\\}\\}|\\(\\((${UUID})\\)\\)`,
      "g",
    );
    texts.set(
      path,
      text.replace(
        pattern,
        (whole, embed: string | undefined, ref: string | undefined, offset: number) => {
          if (spans.some(([a, b]) => offset >= a && offset < b)) return whole;
          const id = (embed ?? ref ?? "").toLowerCase();
          const block = blocks.get(id);
          if (!block) {
            warnings.push({ path, why: `Unresolved Logseq block ${id}; kept as text` });
            return whole;
          }
          return `${embed ? "!" : ""}[[${block.path.replace(/\.md$/i, "")}#^${id}]]`;
        },
      ),
    );
    if (/\{\{/.test(text))
      warnings.push({ path, why: "Logseq queries and unknown macros kept as text; never run" });
  }
}
