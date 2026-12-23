// The Echoes section of a note is one read-only piece (29 November 2026; docs/decisions.md,
// "Echoes as one read-only piece"): nothing written in the editor changes its heading, its days or
// its passages, no word is lost for it, and words of yours between or after them stay yours.
import { deleteCharBackward, history, isolateHistory, undo } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import {
  Annotation,
  EditorSelection,
  EditorState,
  type Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { daysSection, endOfOwnWords, monthsIn, placeBeside } from "./daysSection.ts";
import { focusIn, writing } from "./focus.ts";
import { gapTarget } from "./gapCursor.ts";
import { endBreaks } from "./resting.ts";
import { chosen, gapAt, inEchoes, openBlock, openedBlock } from "./stay.ts";
import { ownWordsSelected, stayDrawn } from "./stayKeys.ts";

const PROPS = "---\ndays_section: Echoes from your daily notes\n---\n";
const OWN = "# Gripper\n\nMy last words.";
const SECTION =
  "## Echoes from your daily notes\n\n### Friday, 2 October 2026\n\n![[Daily/2026-10-02#^a1]]\n\n![[Daily/2026-10-02#^a2]]\n";
const NOTE = `${PROPS}\n${OWN}\n\n${SECTION}`;
const own = Annotation.define<boolean>();

function open(doc: string, more: Parameters<typeof EditorState.create>[0] = {}): EditorState {
  const s = EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage }),
      writing,
      history(),
      EditorState.allowMultipleSelections.of(true),
      chosen,
      openedBlock,
      daysSection(
        "Gripper.md",
        () => new Date(2026, 9, 2),
        (tr) => !!tr.annotation(own),
      ),
      stayDrawn(true),
      ...(more.extensions ? [more.extensions] : []),
    ],
  });
  ensureSyntaxTree(s, s.doc.length, 5000);
  return s.update({ effects: focusIn.of(true) }).state;
}
/** The text as the file has it. */
const text = (s: EditorState) => s.sliceDoc();
const after = (s: EditorState, spec: TransactionSpec) => s.update(spec).state;
const endOf = (doc: string, words: string) => doc.indexOf(words) + words.length;
const caret = (s: EditorState) => s.selection.main.head;

describe("words written at the Echoes section", () => {
  const end = endOf(NOTE, "My last words.");
  const passage = "![[Daily/2026-10-02#^a1]]";
  const p = NOTE.indexOf(passage);

  it.each([
    ["in the section's heading", NOTE.indexOf("Echoes from your daily notes\n\n###")],
    ["at the end of the heading", endOf(NOTE, "## Echoes from your daily notes")],
    ["in a day's heading", NOTE.indexOf("October")],
    ["at the end of a passage", p + passage.length],
    ["between two passages", p + passage.length + 1],
    ["at the end of the note", NOTE.length],
  ])("typed %s go above it, as a paragraph of their own", (_, at) => {
    const s = after(open(NOTE), {
      changes: { from: at, insert: "new" },
      selection: { anchor: at + 3 },
      userEvent: "input.type",
    });
    expect(text(s)).toBe(`${PROPS}\n${OWN}\n\nnew\n\n${SECTION}`);
    expect(caret(s)).toBe(endOf(text(s), "\n\nnew"));
  });

  it("pasted over a chosen passage go above it, and the passage stays", () => {
    const s = after(open(NOTE), {
      changes: { from: p, to: p + passage.length, insert: "one\n\ntwo" },
      userEvent: "input.paste",
    });
    expect(text(s)).toBe(`${PROPS}\n${OWN}\n\none\n\ntwo\n\n${SECTION}`);
    expect(caret(s)).toBe(endOf(text(s), "two"));
  });

  it("typed with everything selected take the place of your words; the section stays", () => {
    const body = PROPS.length + 1;
    const s = after(open(NOTE), {
      changes: { from: body, to: NOTE.length, insert: "x" },
      userEvent: "input.type",
    });
    expect(text(s)).toBe(`${PROPS}\nx\n\n${SECTION}`);
    expect(caret(s)).toBe(body + 1);
  });

  it("at the end of your own words go in there, and the section is as it was", () => {
    const s = after(open(NOTE), {
      changes: { from: end, insert: " More." },
      userEvent: "input.type",
    });
    expect(text(s)).toBe(NOTE.replace("last words.", "last words. More."));
  });

  it("with no words of yours, go before the section", () => {
    for (const doc of [PROPS + SECTION, `${PROPS}\n${SECTION}`]) {
      const s = after(open(doc), {
        changes: { from: doc.length, insert: "new" },
        userEvent: "input.type",
      });
      expect(text(s).startsWith(PROPS)).toBe(true);
      expect(text(s).indexOf("new")).toBeLessThan(text(s).indexOf("## Echoes"));
      expect(text(s).endsWith(`\n${SECTION}`)).toBe(true);
    }
  });

  it("with no words of yours and a blank line before it, go on that line as a paragraph of their own (fails without)", () => {
    const doc = `${PROPS}\n${SECTION}`;
    const at = doc.indexOf("## Echoes");
    let s = after(open(doc), {
      changes: { from: at, insert: "Z" },
      selection: { anchor: at + 1 },
      userEvent: "input.type",
    });
    s = after(s, {
      changes: { from: caret(s), insert: "q" },
      selection: { anchor: caret(s) + 1 },
      userEvent: "input.type",
    });
    expect(text(s)).toBe(`${PROPS}\nZq\n\n${SECTION}`);
    expect(caret(s)).toBe(endOf(text(s), "Zq"));
  });

  it("come to from the note's start with no words of its own, the cursor stands above the heading, and typing there writes before it (fails without)", () => {
    // Cmd-Up, or a click in the space above the first line: the cursor to the start, kept where
    // something is drawn. Seen in whiskers first-block-top: it went past the section instead.
    const section =
      "## Echoes from your daily notes\n\n### Wednesday, 2 December 2026\n\n![[Daily/2026-09-28]]\n";
    for (const doc of [`${PROPS}\n${section}`, PROPS + section]) {
      const at = doc.indexOf("## Echoes");
      let s = after(open(doc), { selection: { anchor: at }, userEvent: "select" });
      expect(caret(s)).toBe(at);
      expect(s.field(gapAt, false)).toBe(at);
      s = after(s, {
        changes: { from: at, insert: "Z" },
        selection: { anchor: at + 1 },
        userEvent: "input.type",
      });
      s = after(s, {
        changes: { from: caret(s), insert: "q" },
        selection: { anchor: caret(s) + 1 },
        userEvent: "input.type",
      });
      expect(text(s)).toBe(`${doc.slice(0, at)}Zq\n\n${doc.slice(at)}`);
      // Words of your own above it: the key goes past the section, as before.
      const mine = `${PROPS}\nMine.\n\n${section}`;
      const on = mine.indexOf("## Echoes");
      const t = after(open(mine), { selection: { anchor: on }, userEvent: "select" });
      expect(t.field(gapAt, false)).not.toBe(on);
    }
  });

  it("with several cursors: the one in the section is left out of the caret's places", () => {
    const s = after(open(NOTE), {
      selection: EditorSelection.create([EditorSelection.cursor(end), EditorSelection.cursor(p)]),
      userEvent: "select.pointer",
    });
    expect(s.selection.ranges.map((r) => r.head)).toEqual([end]);
  });

  it("in a file with Windows line ends keep them", () => {
    const crlf = NOTE.replaceAll("\n", "\r\n");
    const s = open(crlf, { extensions: EditorState.lineSeparator.of("\r\n") });
    const t = after(s, {
      changes: { from: s.doc.length, insert: "new" },
      userEvent: "input.type",
    });
    expect(text(t)).toBe(`${PROPS}\n${OWN}\n\nnew\n\n${SECTION}`.replaceAll("\n", "\r\n"));
  });
});

describe("what is taken away beside or across the Echoes section", () => {
  const end = endOf(NOTE, "My last words.");
  const head = NOTE.indexOf("## Echoes");

  it("Delete at the end of your words, and at each line break down to the heading, leaves it whole", () => {
    const s = after(open(NOTE), {
      changes: { from: end, to: end + 1 },
      userEvent: "delete.forward",
    });
    expect(text(s).endsWith(`\n${SECTION}`)).toBe(true);
    expect(text(s)).toContain("My last words.");
    const joined = after(open(NOTE), {
      changes: { from: end, to: head },
      userEvent: "delete.forward",
    });
    expect(text(joined)).toMatch(/My last words\.\n+## Echoes/);
  });

  it("Backspace from words after it does not reach into it", () => {
    const doc = `${NOTE}\nMine after.\n`;
    const at = doc.indexOf("Mine after.");
    let s = after(open(doc), { selection: { anchor: at } });
    expect(caret(s)).toBe(at);
    for (let i = 0; i < 4; i++)
      deleteCharBackward({
        state: s,
        dispatch: (tr: Transaction) => {
          s = tr.state;
        },
      } as unknown as EditorView);
    const t = text(s);
    expect(t).toContain(SECTION.trimEnd());
    expect(t).toMatch(/#\^a2\]\]\n\n+Mine after\.\n$/);
  });

  it("a cut or a deletion across it takes your words and leaves the section", () => {
    const doc = `${NOTE}\nMine after.\n`;
    for (const userEvent of ["delete.cut", "delete.selection"]) {
      const s = after(open(doc), {
        changes: { from: doc.indexOf("My last"), to: endOf(doc, "Mine af") },
        userEvent,
      });
      const t = text(s);
      expect(t).toContain(SECTION.trimEnd());
      expect(t).not.toContain("My last words.");
      expect(t).toContain("ter.");
      expect(t).not.toContain("Mine af");
    }
  });

  it("a deletion of a passage alone, or of the whole section, does nothing", () => {
    const p = NOTE.indexOf("![[Daily");
    for (const [from, to] of [
      [p, p + 25],
      [head, NOTE.length],
    ] as const) {
      const s = after(open(NOTE), { changes: { from, to }, userEvent: "delete.block" });
      expect(text(s)).toBe(NOTE);
    }
  });

  it("replace all changes your words and none of the section's", () => {
    const doc = `${PROPS}\nMy daily notes.\n\n${SECTION}\nMore daily notes.\n`;
    const changes = [...doc.matchAll(/daily notes/g)]
      .filter((m) => m.index >= PROPS.length)
      .map((m) => ({ from: m.index, to: m.index + m[0].length, insert: "logs" }));
    expect(changes).toHaveLength(3);
    const s = after(open(doc), { changes, userEvent: "input.replace.all" });
    expect(text(s)).toBe(`${PROPS}\nMy logs.\n\n${SECTION}\nMore logs.\n`);
  });

  it("a block moved across it, or a passage moved, stays where it was", () => {
    const para = "My last words.\n\n";
    const s = after(open(NOTE), {
      changes: [
        { from: NOTE.indexOf(para), to: NOTE.indexOf(para) + para.length },
        { from: NOTE.length, insert: "\nMy last words.\n" },
      ],
      userEvent: "move",
    });
    expect(text(s)).toBe(NOTE);
  });

  it("a section of yours just above it goes when deleted, though its ## is the Echoes heading's too", () => {
    const doc = `${PROPS}\nOne.\n\n## Mine\n\nWords.\n\n${SECTION}`;
    const from = doc.indexOf("## Mine") + 3;
    const s = after(open(doc), {
      changes: { from, to: doc.indexOf("## Echoes") + 3 },
      userEvent: "delete.block",
    });
    expect(text(s)).toBe(`${PROPS}\nOne.\n\n${SECTION}`);
  });

  it("words of yours after it go when deleted", () => {
    const doc = `${NOTE}\n## Later\n\nMine.\n`;
    const s = after(open(doc), {
      changes: { from: doc.indexOf("## Later"), to: doc.length },
      userEvent: "delete.block",
    });
    expect(text(s)).toBe(`${NOTE}\n`);
  });

  it("a block moved among your own words above it moves as asked", () => {
    const doc = `${PROPS}\nOne.\n\nTwo.\n\n${SECTION}`;
    const s = after(open(doc), {
      changes: [
        { from: doc.indexOf("One."), to: doc.indexOf("Two.") },
        { from: doc.indexOf("## Echoes"), insert: "One.\n\n" },
      ],
      userEvent: "move",
    });
    expect(text(s)).toBe(`${PROPS}\nTwo.\n\nOne.\n\n${SECTION}`);
  });
});

describe("your words between and after the passages", () => {
  const a1 = "![[Daily/2026-10-02#^a1]]";
  const doc = NOTE.replace(a1, `${a1}\n\nWritten in another editor.`).concat(
    "\n## Later\n\nMine.\n",
  );

  it.each(["Written in another editor.", "Mine."])("%s can be changed where it stands", (words) => {
    const at = endOf(doc, words);
    const s = after(open(doc), { selection: { anchor: at } });
    expect(caret(s)).toBe(at);
    const t = after(s, { changes: { from: at, insert: " Yes." }, userEvent: "input.type" });
    expect(text(t)).toBe(doc.replace(words, `${words} Yes.`));
  });

  it("an ordinary heading under the section's name in a note that does not own it is yours", () => {
    const plain = doc.replace("days_section: Echoes from your daily notes", "kind: note");
    const at = endOf(plain, "## Echoes from");
    const s = after(open(plain), { changes: { from: at, insert: "x" }, userEvent: "input.type" });
    expect(text(s)).toBe(`${plain.slice(0, at)}x${plain.slice(at)}`);
  });
});

describe("an input method over a selection that reaches into the echoes", () => {
  const a1 = "![[Daily/2026-10-02#^a1]]";
  const BETWEEN = "Written in another editor.";
  const doc = NOTE.replace(a1, `${a1}\n\n${BETWEEN}`).concat("\n## Later\n\nMine.\n");
  const over = (from: number, to: number) => {
    const s = after(open(doc), { selection: { anchor: from, head: to } });
    const words = ownWordsSelected(s);
    return words && s.sliceDoc(words.from, words.to);
  };

  it("composes over the words after it, when it starts in an echo and ends in them", () => {
    expect(over(doc.indexOf("#^a2"), endOf(doc, "Mine"))).toBe("## Later\n\nMine");
    expect(over(doc.indexOf("#^a1"), endOf(doc, "Written in"))).toBe("Written in");
  });
  it("composes over the words among the echoes, when it starts and ends in echoes", () => {
    expect(over(doc.indexOf("#^a1"), doc.indexOf("#^a2"))).toBe(BETWEEN);
  });
  it("composes over the words above it first, and above it when no word of yours is in it", () => {
    expect(over(doc.indexOf("last words"), endOf(doc, "Mine"))).toBe("last words.");
    expect(over(doc.indexOf("Echoes from your daily notes\n\n###"), endOf(doc, a1))).toBe(null);
  });
  it("takes the words typing there takes", () => {
    const [from, to] = [doc.indexOf("#^a2"), endOf(doc, "Mine")];
    const s = after(open(doc), { selection: { anchor: from, head: to } });
    const words = ownWordsSelected(s);
    const t = after(s, { changes: { from, to, insert: "new" }, userEvent: "input.type" });
    expect(text(t)).toBe(`${doc.slice(0, words?.from)}new${doc.slice(words?.to)}`);
  });
});

describe("a click below the last echo", () => {
  it("puts no line in after the echoes, so the cursor goes to the end of your own words (fails without)", () => {
    for (const doc of [NOTE, NOTE.trimEnd()]) {
      const s = after(open(doc), { selection: { anchor: doc.indexOf("My last") } });
      expect(endBreaks(s)).toBe(0);
      const t = after(s, { selection: { anchor: doc.length }, userEvent: "select.pointer" });
      expect(caret(t)).toBe(endOf(doc, "My last words."));
    }
    // A picture of your own after them still has its line to write on.
    expect(endBreaks(open(`${NOTE}\n## Later\n\n![[Pic.png]]\n`))).toBe(1);
  });
});

describe("the key for the note's end", () => {
  const press = (s: EditorState) => {
    let now = s;
    const took = endOfOwnWords({
      state: s,
      dispatch: (tr) => {
        now = tr.state;
      },
    });
    return { took, now };
  };
  const a1 = NOTE.indexOf("![[Daily/2026-10-02#^a1]]");

  it("goes to the end of your own words with an echo selected, and from above", () => {
    for (const selection of [
      { anchor: a1, head: a1 + "![[Daily/2026-10-02#^a1]]".length },
      { anchor: NOTE.indexOf("My last") },
    ]) {
      const { took, now } = press(after(open(NOTE), { selection }));
      expect(took).toBe(true);
      expect(now.selection.main.empty).toBe(true);
      expect(caret(now)).toBe(endOf(NOTE, "My last words."));
    }
  });
  it("is the editor's own where words of yours end the note", () => {
    const s = open(`${NOTE}\n## Later\n\nMine.\n`);
    expect(press(s)).toEqual({ took: false, now: s });
  });
});

describe("what still reaches the section", () => {
  it("a change that asks for an undo step of its own has one, put above the section too", () => {
    let s = open(NOTE);
    const type = (insert: string, alone: boolean) => {
      s = after(s, {
        changes: { from: s.doc.length, insert },
        userEvent: "input.type",
        ...(alone ? { annotations: isolateHistory.of("full") } : {}),
      });
    };
    type("one", false);
    const one = text(s);
    type("two", true);
    expect(text(s)).not.toBe(one);
    undo({
      state: s,
      dispatch: (tr) => {
        s = tr.state;
      },
    });
    expect(text(s)).toBe(one);
  });

  it("a change from the file or Pompom's own, and its undo", () => {
    const at = NOTE.length;
    const add = "\n![[Daily/2026-10-02#^a3]]\n";
    let s = after(open(NOTE), { changes: { from: at, insert: add }, annotations: own.of(true) });
    expect(text(s)).toBe(NOTE + add);
    undo({
      state: s,
      dispatch: (tr) => {
        s = tr.state;
      },
    });
    expect(text(s)).toBe(NOTE);
  });

  it("undo of words put above it gives back the bytes", () => {
    let s = after(open(NOTE), {
      changes: { from: NOTE.length, insert: "new" },
      userEvent: "input.type",
    });
    undo({
      state: s,
      dispatch: (tr) => {
        s = tr.state;
      },
    });
    expect(text(s)).toBe(NOTE);
  });
});

describe("no source on an echo", () => {
  const passage = "![[Daily/2026-10-02#^a1]]";
  const from = NOTE.indexOf(passage);
  const span = { from, to: from + passage.length };

  it("never opens to its source, whatever asks; an embed of yours does", () => {
    const s = after(open(NOTE), {
      selection: { anchor: from },
      effects: openBlock.of(span),
      userEvent: "select",
    });
    expect(inEchoes(s, span.from, span.to)).toBe(true);
    expect(s.field(openedBlock)).toBeNull();
    expect(s.field(gapAt)).toBeNull();
    expect(inEchoes(s, caret(s))).toBe(false);
    const mine = `${PROPS}\n${passage}\n\n${SECTION}`;
    const at = { from: PROPS.length + 1, to: PROPS.length + 1 + passage.length };
    const t = after(open(mine), { selection: { anchor: at.from }, effects: openBlock.of(at) });
    expect(t.field(openedBlock)).toEqual(at);
  });
});

// Codex's review of the read-only section (12 December 2026).
describe("the section's edges", () => {
  const a1 = "![[Daily/2026-10-02#^a1]]";
  const a2 = "![[Daily/2026-10-02#^a2]]";
  const typing = (from: number, to: number, insert: string): TransactionSpec => ({
    changes: { from, to, insert },
    selection: { anchor: from + insert.length },
    userEvent: "input.type",
  });

  it("is held from the first moment of a long note, however far its parse has reached", () => {
    const long = `${PROPS}\n${"A line of words.\n\n".repeat(4000)}${SECTION}`;
    const s = EditorState.create({
      doc: long,
      extensions: [markdown({ base: markdownLanguage }), writing, daysSection("Long.md")],
    });
    const at = long.indexOf(a2);
    expect(inEchoes(s, at, at + a2.length)).toBe(true);
    const t = after(s, typing(at, at + a2.length, "new"));
    expect(text(t).endsWith(SECTION)).toBe(true);
  });

  it("is held when its property is far down the properties", () => {
    const many = Array.from({ length: 400 }, (_, i) => `p${i}: ${i}`).join("\n");
    const doc = NOTE.replace("---\n", `---\n${many}\n`);
    expect(inEchoes(open(doc), doc.indexOf(a1))).toBe(true);
  });

  it("is not read inside a code block that shows one", () => {
    const doc = `${PROPS}\n\`\`\`md\n${SECTION}\`\`\`\n\nMine.\n`;
    expect(inEchoes(open(doc), doc.indexOf(a1))).toBe(false);
  });

  it("stays held after typing above it, its place moved with the words", () => {
    let s = open(NOTE);
    for (const c of "More words. ")
      s = after(s, typing(endOf(text(s), "# Gripper"), endOf(text(s), "# Gripper"), c));
    const at = text(s).indexOf(a1);
    expect(inEchoes(s, at, at + a1.length)).toBe(true);
    expect(inEchoes(s, text(s).indexOf("My last words."))).toBe(false);
    expect(text(after(s, typing(at, at + a1.length, "new"))).endsWith(SECTION)).toBe(true);
  });

  it("an entry with a line of yours right under it stays held, and the line is yours", () => {
    const doc = NOTE.replace(a1, `${a1}\nA synced line.`);
    const s = open(doc);
    expect(inEchoes(s, doc.indexOf(a1), doc.indexOf(a1) + a1.length)).toBe(true);
    const at = endOf(doc, "A synced line.");
    expect(text(after(s, typing(at, at, " Yes.")))).toBe(
      doc.replace("synced line.", "synced line. Yes."),
    );
  });

  it("a heading of yours that ends in a date is yours", () => {
    const doc = NOTE.replace(a2, "### My review on 2 October 2026");
    const at = doc.indexOf("review");
    expect(text(after(open(doc), typing(at, at + 6, "notes")))).toBe(
      doc.replace("review", "notes"),
    );
  });

  it("words typed on an echo go above the heading, even with words of yours among the echoes", () => {
    const doc = NOTE.replace(a1, `${a1}\n\nWritten elsewhere.`);
    const at = doc.indexOf(a2);
    const s = after(open(doc), typing(at, at + a2.length, "new"));
    expect(text(s)).toBe(doc.replace("## Echoes", "new\n\n## Echoes"));
  });

  it("text pasted on an echo keeps its own blank lines and spaces", () => {
    const at = NOTE.indexOf(a1);
    const s = after(open(NOTE), {
      changes: { from: at, to: at + a1.length, insert: "\n  \n  foo" },
      userEvent: "input.paste",
    });
    expect(text(s)).toBe(`${PROPS}\n${OWN}\n\n\n  \n  foo\n\n${SECTION}`);
  });

  it("a bracket typed over an echo goes above it alone, so ( x ) typed on reads (x)", () => {
    const at = NOTE.indexOf(a1);
    let s = after(open(NOTE), { selection: { anchor: at, head: at + a1.length } });
    s = after(s, {
      changes: [
        { from: at, insert: "(" },
        { from: at + a1.length, insert: ")" },
      ],
      selection: { anchor: at + 1 },
      userEvent: "input.type",
    });
    for (const key of ["x", ")"])
      s = after(s, { ...s.replaceSelection(key), userEvent: "input.type" });
    expect(text(s)).toBe(`${PROPS}\n${OWN}\n\n(x)\n\n${SECTION}`);
  });

  const typedOn = (from: EditorState, ...keys: string[]) =>
    keys.reduce(
      (s, key) => after(s, { ...s.replaceSelection(key), userEvent: "input.type" }),
      from,
    );
  const echoAt = (passage: string) => {
    const at = NOTE.indexOf(passage);
    return EditorSelection.range(at, at + passage.length);
  };

  it.each([0, 1])(
    "several cursors: those in your words write, one on an echo is let go (main %i)",
    (main) => {
      for (const [words, want] of [
        ["# Grip", "# GripXYper\n\nMy last words."],
        ["My last words.", "# Gripper\n\nMy last words.XY"],
      ] as const) {
        const s = typedOn(
          after(open(NOTE), {
            selection: EditorSelection.create(
              [EditorSelection.cursor(endOf(NOTE, words)), echoAt(a1)],
              main,
            ),
          }),
          "X",
          "Y",
        );
        expect(text(s)).toBe(`${PROPS}\n${want}\n\n${SECTION}`);
      }
    },
  );

  it("several cursors in your words all go on, one selection reaching into the echoes", () => {
    const s = typedOn(
      after(open(NOTE), {
        selection: EditorSelection.create([
          EditorSelection.cursor(endOf(NOTE, "# Grip")),
          EditorSelection.range(endOf(NOTE, "My last"), echoAt(a1).to),
        ]),
      }),
      "X",
      "Y",
    );
    expect(text(s)).toBe(`${PROPS}\n# GripXYper\n\nMy lastXY\n\n${SECTION}`);
  });

  it("two echoes selected at once: each key goes in once, above", () => {
    for (const main of [0, 1]) {
      const s = typedOn(
        after(open(NOTE), { selection: EditorSelection.create([echoAt(a1), echoAt(a2)], main) }),
        "X",
        "Y",
      );
      expect(text(s)).toBe(`${PROPS}\n${OWN}\n\nXY\n\n${SECTION}`);
    }
  });

  it("a divider after a quote, a code block, a table or another divider does not end it", () => {
    for (const among of [
      "> quote\n---",
      "Text:\n```\nx\n```\n---",
      "***\n---",
      "| a |\n| - |\n| b |\n---",
    ]) {
      const doc = NOTE.replace(a1, `${a1}\n\n${among}`);
      expect(inEchoes(open(doc), doc.indexOf(a2)), among).toBe(true);
    }
  });

  it("is held when its property is past line 5,000 of the properties", () => {
    const many = Array.from({ length: 5200 }, (_, i) => `p${i}: ${i}`).join("\n");
    const doc = NOTE.replace("---\n", `---\n${many}\n`);
    const s = after(open(doc), {
      changes: { from: endOf(doc, "# Gripper"), insert: "!" },
      userEvent: "input.type",
    });
    expect(inEchoes(s, text(s).indexOf(a1))).toBe(true);
  });

  it("is read again when a fence put in above takes it in, as a fresh opening reads it", () => {
    const at = endOf(NOTE, "# Gripper\n");
    const s = after(open(NOTE), {
      changes: { from: at, insert: "\n```\n" },
      userEvent: "input.paste",
    });
    expect(inEchoes(s, text(s).indexOf(a1))).toBe(false);
    expect(inEchoes(open(text(s)), text(s).indexOf(a1))).toBe(false);
    const back = after(s, { changes: { from: at, to: at + 5 }, userEvent: "delete" });
    expect(inEchoes(back, text(back).indexOf(a1))).toBe(true);
  });

  it("a heading in a list or a comment among the echoes does not end it; an underlined one of yours does", () => {
    for (const among of ["- a list\n\n  ## Personal", "<!--\n## Personal\n-->"]) {
      const doc = NOTE.replace(a1, `${a1}\n\n${among}`);
      expect(inEchoes(open(doc), doc.indexOf(a2)), among).toBe(true);
    }
    const doc = NOTE.replace(a2, `Personal\n---\n\n${a2}`);
    expect(inEchoes(open(doc), doc.indexOf(a2))).toBe(false);
  });

  it("a heading of yours that ends in a date starts no month and shows as written", () => {
    const doc = NOTE.replace(a2, `### My review on 2 September 2026\n\n${a2}`);
    expect(monthsIn(open(doc)).map((m) => m.month)).toEqual(["2026-10"]);
  });

  it("the cursor above stands over its heading only, never between its lines", () => {
    const doc = PROPS + SECTION;
    const s = open(doc);
    expect(gapTarget(s, PROPS.length)?.kind).toBe("line");
    expect(gapTarget(s, doc.indexOf(a2))).toBeNull();
  });

  it("a picture dropped on it goes above it", () => {
    const s = open(NOTE);
    expect(placeBeside(s, NOTE.indexOf(a2), "![[p.png]]")).toEqual({
      from: endOf(NOTE, "My last words."),
      insert: "\n\n![[p.png]]",
    });
    expect(placeBeside(s, 4, "x")).toEqual({ from: 4, insert: "x" });
  });

  it("a folded month hides its own lines only, never words of yours", () => {
    const doc = NOTE.replace(a1, `${a1}\n\nAmong them.`).concat("\nAfter them.\n");
    const s = EditorState.create({
      doc,
      extensions: [
        markdown({ base: markdownLanguage }),
        writing,
        daysSection("Folded.md", () => new Date(2026, 11, 12)),
      ],
    });
    ensureSyntaxTree(s, s.doc.length, 5000);
    const t = after(s, { changes: { from: NOTE.indexOf("My last"), insert: "" } });
    expect(monthsIn(t).length).toBe(1);
    const hidden: string[] = [];
    for (const set of t.facet(EditorView.decorations)) {
      if (typeof set === "function") continue;
      set.between(0, t.doc.length, (from, to, d) => {
        if (to > from && d.spec.block) hidden.push(t.sliceDoc(from, to));
      });
    }
    expect(hidden.join("")).toContain(a1);
    expect(hidden.join("")).toContain(a2);
    expect(hidden.join("")).not.toContain("them.");
  });

  it("finds whether a block is one of its own among thousands of runs", () => {
    const many = Array.from(
      { length: 2400 },
      (_, i) => `![[Daily/2026-10-02#^b${i}]]\n\nMine ${i}.`,
    ).join("\n\n");
    const doc = NOTE.replace(a1, many);
    const s = open(doc);
    for (const i of [0, 1, 1200, 2399]) {
      expect(inEchoes(s, doc.indexOf(`![[Daily/2026-10-02#^b${i}]]`))).toBe(true);
      expect(inEchoes(s, doc.indexOf(`Mine ${i}.`))).toBe(false);
    }
  });

  it("costs a key near nothing, however long the section and the blank lines after it", () => {
    const many = Array.from({ length: 1800 }, (_, i) => `![[Daily/2026-10-02#^b${i}]]`).join(
      "\n\n",
    );
    const doc = NOTE.replace(a1, many).concat("\n".repeat(44_000));
    const s = open(doc);
    const at = endOf(doc, "# Gripper");
    const took: number[] = [];
    for (let i = 0; i < 40; i++) {
      const from = performance.now();
      void s.update(typing(at, at, "x")).newDoc;
      took.push(performance.now() - from);
    }
    // The filter alone was 230 ms before (Codex's review); the rest is the parse's own few.
    expect(took.sort((a, b) => a - b)[20]).toBeLessThan(100);
  });
});
