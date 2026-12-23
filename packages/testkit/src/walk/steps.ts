import fc from "fast-check";
import { edgesOf } from "../edge/catalogue.ts";
import { EN_WORDS, ZH_WORDS } from "../words.ts";
import type { Note, Pos } from "./note.ts";

export type Step = (
  | { kind: "type"; at: Pos; text: string }
  | { kind: "ime"; at: Pos; composing: string[]; commit: string }
  | { kind: "key"; at?: Pos; key: string }
  | { kind: "select"; anchor: Pos; head: Pos }
  | { kind: "paste"; at: Pos; text: string; html?: string }
  | { kind: "undo" }
  | { kind: "redo" }
  | {
      kind: "lineStart";
      mark: "---" | "# " | "## " | "- " | "1. " | "- [ ] " | "> " | "```" | "|";
      op: "type" | "delete";
    }
) & { line: number };
export const STEP_KINDS = [
  "type",
  "ime",
  "key",
  "select",
  "paste",
  "undo",
  "redo",
  "lineStart",
] as const;
// Only names explicitly listed at the agreed seam. More keys can be added when A names them.
export const KEYS = [
  "Enter",
  "Backspace",
  "Delete",
  "Tab",
  "Shift+Tab",
  "ArrowUp",
  "Meta+ArrowDown",
  "Shift+ArrowLeft",
] as const;
export const MARKS = ["---", "# ", "## ", "- ", "1. ", "- [ ] ", "> ", "```", "|"] as const;
export type StepsOptions = { max?: number; kinds?: Step["kind"][] };
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function clamp(n: number, low: number, high: number): number {
  return Number.isNaN(n) ? low : Math.max(low, Math.min(high, Math.trunc(n)));
}

/** Clamp the line and UTF-16 column, then move down to a grapheme boundary. CRLF is one break. */
export function snapPos(doc: string, pos: Pos): Pos {
  const lines = doc.split(/\r\n|\n|\r/);
  const line = clamp(pos.line, 1, lines.length);
  const text = lines[line - 1] as string;
  const ch = clamp(pos.ch, 0, text.length);
  if (ch === text.length) return { line, ch };
  let boundary = 0;
  for (const s of segmenter.segment(text)) {
    if (s.index > ch) break;
    boundary = s.index;
  }
  return { line, ch: boundary };
}

const typed = fc
  .array(fc.constantFrom(...EN_WORDS, ...ZH_WORDS), { minLength: 1, maxLength: 5 })
  .map((w) => w.join(" "));
// The catalogue's strings up to 4 KB: its 1 MB line and the typing-budget note would make every
// walk slow, and the walker's large notes come from arbNote's byte budget instead.
const pasted = fc.oneof(
  typed,
  fc.constantFrom(
    ...edgesOf("text").flatMap((e) =>
      typeof e.value === "string" && e.value.length <= 4096 ? [e.value] : [],
    ),
  ),
);
const compositions = fc.constantFrom(
  { composing: ["n", "ni", "ni h", "ni hao"], commit: "你好" },
  { composing: ["m", "mo", "mo x", "mo xing"], commit: "模型" },
  { composing: ["s", "shi", "shi j", "shi jie"], commit: "世界" },
);

function steps(pos: fc.Arbitrary<Pos>, opts: StepsOptions): fc.Arbitrary<Step[]> {
  const max = opts.max ?? 40;
  if (!Number.isSafeInteger(max) || max < 0)
    throw new RangeError("max must be a non-negative safe integer");
  const kinds = [...new Set(opts.kinds ?? STEP_KINDS)];
  if (!kinds.length) return fc.constant([]);
  const one = fc.constantFrom(...kinds).chain((kind): fc.Arbitrary<Step> => {
    switch (kind) {
      case "type":
        return fc.tuple(pos, typed).map(([at, text]) => ({ kind, at, text, line: at.line }));
      case "paste":
        return fc.tuple(pos, pasted).map(([at, text]) => ({ kind, at, text, line: at.line }));
      case "ime":
        return fc.tuple(pos, compositions).map(([at, c]) => ({
          kind,
          at,
          composing: [...c.composing],
          commit: c.commit,
          line: at.line,
        }));
      case "key":
        return fc
          .tuple(pos, fc.constantFrom(...KEYS), fc.boolean())
          .map(([at, key, positioned]) =>
            positioned ? { kind, at, key, line: at.line } : { kind, key, line: at.line },
          );
      case "select":
        return fc
          .tuple(pos, pos)
          .map(([anchor, head]) => ({ kind, anchor, head, line: head.line }));
      case "undo":
      case "redo":
        return pos.map((at) => ({ kind, line: at.line }));
      case "lineStart":
        return fc
          .tuple(pos, fc.constantFrom(...MARKS), fc.constantFrom("type", "delete"))
          .map(([at, mark, op]) => ({ kind, line: at.line, mark, op }));
    }
  });
  return fc.array(one, { maxLength: max });
}

/** Positions refer to the original note. The driver snaps them again after every change. */
export function arbSteps(note: Note, opts: StepsOptions = {}): fc.Arbitrary<Step[]> {
  const lines = note.text.split(/\r\n|\n|\r/);
  const pos = fc
    .integer({ min: 1, max: lines.length })
    .chain((line) =>
      fc
        .integer({ min: 0, max: (lines[line - 1] as string).length })
        .map((ch) => snapPos(note.text, { line, ch })),
    );
  return steps(pos, opts);
}

/** Independent numbers let fc.tuple(arbNote(), arbStepsFree()) shrink both sides. */
export function arbStepsFree(opts: StepsOptions = {}): fc.Arbitrary<Step[]> {
  // Mostly within a note's first lines and columns, so a snapped position lands mid-note; now and
  // then far past the end, so clamping is walked too (Claude review: uniform numbers up to 4096
  // and 100 KB snapped nearly every step to the last line's end).
  return steps(
    fc.record({
      line: fc.oneof(
        { arbitrary: fc.integer({ min: 1, max: 32 }), weight: 6 },
        { arbitrary: fc.integer({ min: 1, max: 4096 }), weight: 1 },
      ),
      ch: fc.oneof(
        { arbitrary: fc.nat({ max: 40 }), weight: 6 },
        { arbitrary: fc.nat({ max: 200 }), weight: 3 },
        { arbitrary: fc.nat({ max: 100 * 1024 }), weight: 1 },
      ),
    }),
    opts,
  );
}
