import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { tagWord } from "@pompom/core/tag-word";

// Where a tag stands in the editor's source, as the parser reads it (core's tag-word.ts), with the
// editor's own Markdown tree for what the parser has already taken off: emphasis that opens right
// before the `#` (`**#tag**`, `_#em_`, across lines too) and closing marks after the word. Marks
// that open nothing (`**#tag` being typed, `**#todo **`, a `**` inside code) leave no tag.

const EMPHASIS = new Set(["Emphasis", "StrongEmphasis", "Strikethrough"]);
const MARK = /Mark$/;

/**
 * The tag a TAG_IN_SOURCE match stands for: where its `#` is in the document and its word, or null.
 * `base` is where the matched text starts in the document.
 */
export function tagAt(
  state: EditorState,
  base: number,
  m: RegExpMatchArray,
): { from: number; word: string } | null {
  const lead = m[1] ?? "";
  const marks = /[*_~]*$/.exec(lead)?.[0].length ?? 0;
  const from = base + (m.index ?? 0) + lead.length;
  const tree = syntaxTree(state);
  if (marks) {
    // Every mark before the `#` opens emphasis that holds it: a mark node of the editor's tree
    // (`**~#todo**`: the `~` is a letter, not a mark, so no tag), or a single `~`, which core reads
    // as strikethrough and the editor's tree does not, closed later on the line after a non-space.
    const line = state.doc.lineAt(from);
    for (let p = from - marks; p < from; p++) {
      const n = tree.resolveInner(p, 1);
      if (MARK.test(n.name) && n.parent && EMPHASIS.has(n.parent.name) && n.parent.to > from)
        continue;
      const text = line.text;
      const i = p - line.from;
      if (text[i] === "~" && text[i - 1] !== "~" && text[i + 1] !== "~") {
        const rest = text.slice(from - line.from + 1);
        if (/[^\s~]~(?!~)/.test(rest)) continue;
      }
      return null;
    }
  }
  // The word ends where a mark begins (`_#em_`: the closing `_` is the emphasis's).
  let raw = m[2] ?? "";
  for (let i = 0; i < raw.length; i++) {
    const n = tree.resolveInner(from + 1 + i, 1);
    if (MARK.test(n.name) && n.from === from + 1 + i) {
      raw = raw.slice(0, i);
      break;
    }
  }
  const word = tagWord(raw);
  return word ? { from, word } : null;
}
