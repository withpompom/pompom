// A file that starts with a byte order mark (U+FEFF, as some Windows tools write): the mark stays
// in the text, untouched, and saves keep it; but the markdown parser would not see a heading on the
// first line behind it, so the note's title line showed as words with its #. This block parser
// reads that one line as the heading it is (the messy-notes sweep, docs/one-page-plan.md, step 6).
import type { markdown } from "@codemirror/lang-markdown";

/** The parser's own types, as the markdown language takes its extensions. */
type Extension = NonNullable<NonNullable<Parameters<typeof markdown>[0]>["extensions"]>;
interface Cx {
  lineStart: number;
  elt(type: string, from: number, to: number, children?: unknown[]): unknown;
  parser: { parseInline(text: string, offset: number): unknown[] };
  nextLine(): boolean;
  addElement(e: unknown): void;
}

export const bomHeading = {
  parseBlock: [
    {
      name: "MarkedHeading",
      before: "ATXHeading",
      parse(cx: Cx, line: { text: string }) {
        if (cx.lineStart !== 0 || line.text.charCodeAt(0) !== 0xfeff) return false;
        const m = /^﻿(#{1,6})(?=[ \t]|$)([ \t]*)/.exec(line.text);
        if (!m?.[1]) return false;
        const level = m[1].length;
        const markEnd = 1 + level;
        const textFrom = markEnd + (m[2]?.length ?? 0);
        const end = line.text.length;
        const node = cx.elt(`ATXHeading${level}`, 0, end, [
          cx.elt("HeaderMark", 1, markEnd),
          ...cx.parser.parseInline(line.text.slice(textFrom), textFrom),
        ]);
        cx.nextLine();
        cx.addElement(node);
        return true;
      },
    },
  ],
} as unknown as Extension;
