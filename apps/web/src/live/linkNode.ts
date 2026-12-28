// Which `[words]` are links. The editor's parser makes a link of any words in square brackets and
// does not look further; Markdown makes one only with an address, `[words](address)`, or when the
// note defines its name, `[name]: address`. Without either the brackets are words.

import { syntaxTree } from "@codemirror/language";
import type { EditorState, Text } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

/**
 * A name's definition, in a list or a quote too: its address, which may be on the next line, then at
 * most a title, over more lines than one too, none of them empty. `[TODO]: buy the tea` is words.
 */
const DEFINITION =
  /^(?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*\[(?!\^)((?:\\.|[^\\[\]]){1,999})\]:[ \t]*(?:\n[ \t>]*)?(?:<[^<>\n]*>|[^\s<>]\S*)[ \t]*(?:[ \t](?:"(?:\\(?:.|(?=\n))|[^"\\\n]|\n(?![ \t>]*$))*"|'(?:\\(?:.|(?=\n))|[^'\\\n]|\n(?![ \t>]*$))*'|\((?:\\(?:.|(?=\n))|[^()\\\n]|\n(?![ \t>]*$))*\))[ \t]*)?$/gm;

/** Names are the same whatever their case and spaces, a quote's marks on a later line left out. */
const nameOf = (label: string) =>
  label
    .replace(/\n[ \t>]*/g, " ")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase()
    .toUpperCase();

/** Each name and where it looks defined: read once for each text, when a note shows a `[name]`. */
const read = new WeakMap<Text, Map<string, number[]>>();

function definitions(doc: Text): Map<string, number[]> {
  let names = read.get(doc);
  if (!names) {
    names = new Map();
    const text = doc.toString();
    if (text.includes("]:"))
      for (const m of text.matchAll(DEFINITION)) {
        const name = nameOf(m[1] as string);
        const at = m.index + m[0].indexOf("[");
        const places = names.get(name);
        if (places) places.push(at);
        else names.set(name, [at]);
      }
    read.set(doc, names);
  }
  return names;
}

/** Whether the note defines a name: not in code, nor in a paragraph's middle, where the parser has read. */
function isDefined(state: EditorState, name: string): boolean {
  const tree = syntaxTree(state);
  return (definitions(state.doc).get(name) ?? []).some((at) => {
    if (at >= tree.length) return true;
    for (let n: SyntaxNode | null = tree.resolveInner(at, 1); n; n = n.parent)
      if (n.name === "LinkReference") return true;
    return false;
  });
}

/**
 * Whether a drawn `[name]` may rest on a definition the parser has not reached: it can turn out to be
 * code, so the note is drawn again as the parser goes on. Asks nothing of a note with no `[name]` shown.
 */
export function restsOnUnread(state: EditorState): boolean {
  const end = syntaxTree(state).length;
  for (const places of read.get(state.doc)?.values() ?? [])
    if (places.some((at) => at >= end)) return true;
  return false;
}

/** The address of `[words](address)`; null for a name's link, or an address among the words. */
export function addressOf(link: SyntaxNode): SyntaxNode | null {
  const opening = link.getChildren("LinkMark")[2];
  return (opening && link.getChildren("URL").find((u) => u.from >= opening.to)) ?? null;
}

/** Whether a link is `[words]()`, its address not written yet. */
export const unaddressed = (link: SyntaxNode) =>
  link.getChildren("LinkMark").length > 2 && !addressOf(link);

/** Whether a `Link` of the editor's tree is one in Markdown, rather than words in brackets. */
export function isLink(state: EditorState, link: SyntaxNode): boolean {
  const marks = link.getChildren("LinkMark");
  // `[words](`, with an address or none.
  if (marks.length > 2) return true;
  const open = marks[0];
  const close = marks[1];
  if (!open || !close) return false;
  const label = link.getChild("LinkLabel");
  const named = label ? state.sliceDoc(label.from + 1, label.to - 1) : "";
  const name = nameOf(named) || nameOf(state.sliceDoc(open.to, close.from));
  return name !== "" && isDefined(state, name);
}
