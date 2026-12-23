import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { type ChangeSpec, EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { noteDay } from "./noteDay.ts";
import { repeatStory } from "./repeatStory.ts";
import { boxOf, repeatActions, repeatingOn, tickChanges } from "./repeatTick.ts";

const TODAY = "2026-10-31";

/** Ticks line `n` (from 1) of `text` as the editor does; the note after. */
function tick(text: string, n: number, opts: { on?: boolean; day?: string; done?: boolean } = {}) {
  const state = EditorState.create({
    doc: text,
    extensions: [
      markdown({ base: markdownLanguage }),
      repeatingOn.of(opts.on ?? true),
      ...(opts.day ? [noteDay.of(opts.day)] : []),
    ],
  });
  const box = boxOf(state.doc.line(n));
  if (box === null) throw new Error("no box");
  return state
    .update({ changes: tickChanges(state, box, opts.done ?? true, TODAY) })
    .state.doc.toString();
}

const REVIEW =
  "- [ ] 09:00 Weekly review [[Daily/2026-11-02]] 🔁 every Monday · k7q2xd · 2026-11-02";

describe("the editor's tick of a repeating task", () => {
  it("ticks and writes the next one below, its day link and date moved", () => {
    expect(tick(REVIEW, 1)).toBe(
      `${REVIEW.replace("[ ]", "[x]")}\n- [ ] 09:00 Weekly review [[Daily/2026-11-09]] 🔁 every Monday · k7q2xd · 2026-11-09`,
    );
  });

  it("the next one goes after the done line's sub-tasks, at the same indent", () => {
    const text = `- parent\n  ${REVIEW}\n    - [ ] agenda\n    more words\n  - [ ] sibling`;
    expect(tick(text, 2).split("\n")).toEqual([
      "- parent",
      `  ${REVIEW.replace("[ ]", "[x]")}`,
      "    - [ ] agenda",
      "    more words",
      "  - [ ] 09:00 Weekly review [[Daily/2026-11-09]] 🔁 every Monday · k7q2xd · 2026-11-09",
      "  - [ ] sibling",
    ]);
  });

  it("before a blank line after the item, not after it", () => {
    expect(tick(`${REVIEW}\n\nNext paragraph`, 1).split("\n")[2]).toBe("");
  });

  it("dates passed are skipped; a block anchor stays on the done line and is not copied", () => {
    const old = "- [ ] Bin 🔁 every 2 weeks on Thursday · m3ab9z · 2026-10-01 ^bin";
    expect(tick(old, 1).split("\n")).toEqual([
      "- [x] Bin 🔁 every 2 weeks on Thursday · m3ab9z · 2026-10-01 ^bin",
      "- [ ] Bin [[Daily/2026-11-12]] 🔁 every 2 weeks on Thursday · m3ab9z · 2026-11-12",
    ]);
  });

  it("Chinese stays Chinese", () => {
    expect(tick("- [ ] 交房租 [[Daily/2026-11-01]] 🔁 每月1日 · p8w4tc · 2026-11-01", 1)).toContain(
      "\n- [ ] 交房租 [[Daily/2026-12-01]] 🔁 每月1日 · p8w4tc · 2026-12-01",
    );
  });

  it("in a later daily note, never before the note's own day", () => {
    const line = "- [ ] Water 🔁 every day · w1w1w1 · 2026-10-20";
    expect(tick(line, 1, { day: "2026-11-05" })).toContain("[[Daily/2026-11-05]]");
  });

  it("ticking again with the next one already there writes nothing more", () => {
    const once = tick(REVIEW, 1);
    const unticked = once.replace("- [x]", "- [ ]");
    expect(tick(unticked, 1)).toBe(once);
  });

  it("a later occurrence above counts too, but not one in a code block", () => {
    const later =
      "- [ ] 09:00 Weekly review [[Daily/2026-11-09]] 🔁 every Monday · k7q2xd · 2026-11-09";
    expect(tick(`${later}\n${REVIEW}`, 2).split("\n")).toHaveLength(2);
    expect(tick(`\`\`\`\n${later}\n\`\`\`\n${REVIEW}`, 4).split("\n")).toHaveLength(5);
  });

  it("unticking, an ordinary task, a suffix with no identity and the piece off: one character", () => {
    expect(tick(REVIEW.replace("[ ]", "[x]"), 1, { done: false })).toBe(REVIEW);
    expect(tick("- [ ] milk", 1)).toBe("- [x] milk");
    expect(tick("- [ ] review 🔁 every Monday", 1)).toBe("- [x] review 🔁 every Monday");
    expect(tick(REVIEW, 1, { on: false })).toBe(REVIEW.replace("[ ]", "[x]"));
  });

  it("a notice bracket on the line belongs to this one: the next is written without it (A4)", () => {
    const line = `${REVIEW} (@2026-11-01 19:00)`;
    expect(tick(line, 1)).toBe(
      `${line.replace("[ ]", "[x]")}\n${REVIEW.replace(/2026-11-02/g, "2026-11-09")}`,
    );
  });

  it("a task line in a code block is not a task: one character", () => {
    expect(tick(`\`\`\`\n${REVIEW}\n\`\`\``, 2)).toBe(
      `\`\`\`\n${REVIEW.replace("[ ]", "[x]")}\n\`\`\``,
    );
  });

  it("Windows line endings are kept", () => {
    const state = EditorState.create({
      doc: REVIEW,
      extensions: [
        markdown({ base: markdownLanguage }),
        repeatingOn.of(true),
        EditorState.lineSeparator.of("\r\n"),
      ],
    });
    const out = state.update({ changes: tickChanges(state, 2, true, TODAY) }).state;
    expect(out.sliceDoc()).toContain("\r\n- [ ] 09:00 Weekly review [[Daily/2026-11-09]]");
  });
});

describe("the block menu's Skip and Stop repeating", () => {
  const actions = (text: string, n = 1, on = true) => {
    const state = EditorState.create({
      doc: text,
      extensions: [markdown({ base: markdownLanguage }), repeatingOn.of(on)],
    });
    const a = repeatActions(state, state.doc.line(n).from, TODAY);
    const apply = (c: ChangeSpec) => state.update({ changes: c }).state.doc.toString();
    return (
      a && { to: a.skip?.to, skipped: a.skip && apply(a.skip.changes), stopped: apply(a.stop) }
    );
  };

  it("skip moves the line to its next date, the anchor kept; stop takes the suffix out", () => {
    const line = `${REVIEW} ^wr`;
    expect(actions(line)).toEqual({
      to: "2026-11-09",
      skipped:
        "- [ ] 09:00 Weekly review [[Daily/2026-11-09]] 🔁 every Monday · k7q2xd · 2026-11-09 ^wr",
      stopped: "- [ ] 09:00 Weekly review [[Daily/2026-11-02]] ^wr",
    });
  });

  it("a done line, or the next one already here: stop only; a bracket skips with the line", () => {
    expect(actions(REVIEW.replace("[ ]", "[x]"))?.to).toBeUndefined();
    expect(actions(`${REVIEW} (@2026-11-01 19:00)`)).toMatchObject({
      to: "2026-11-09",
      stopped: "- [ ] 09:00 Weekly review [[Daily/2026-11-02]] (@2026-11-01 19:00)",
    });
    const next = REVIEW.replace(/2026-11-02/g, "2026-11-09");
    expect(actions(`${REVIEW}\n${next}`)?.to).toBeUndefined();
  });

  it("nothing for an ordinary task, a suffix with no identity, a code block, or the piece off", () => {
    expect(actions("- [ ] milk")).toBeNull();
    expect(actions("- [ ] review 🔁 every Monday")).toBeNull();
    expect(actions(`\`\`\`\n${REVIEW}\n\`\`\``, 2)).toBeNull();
    expect(actions("- [ ] review 🔁 every Monday", 1, false)).toBeNull();
  });

  it("with the piece off, Stop repeating only, so a line can always be made plain", () => {
    expect(actions(REVIEW, 1, false)).toEqual({
      to: undefined,
      skipped: undefined,
      stopped: "- [ ] 09:00 Weekly review [[Daily/2026-11-02]]",
    });
  });

  it("a day link written as the date alone is replaced, as task skip does with the vault", () => {
    const short = REVIEW.replace("[[Daily/2026-11-02]]", "[[2026-11-02]]");
    expect(actions(short)?.skipped).toBe(
      "- [ ] 09:00 Weekly review [[Daily/2026-11-09]] 🔁 every Monday · k7q2xd · 2026-11-09",
    );
  });

  it("each change is only what differs, so a cursor in the words keeps its place", () => {
    const state = EditorState.create({
      doc: `${REVIEW} ^wr`,
      extensions: [markdown({ base: markdownLanguage }), repeatingOn.of(true)],
      selection: { anchor: 14 },
    });
    const a = repeatActions(state, 0, TODAY);
    for (const c of [a?.stop, a?.skip?.changes]) {
      const out = state.update({ changes: c as ChangeSpec });
      expect(out.state.selection.main.head).toBe(14);
    }
  });
});

describe("B1 series ends in the editor", () => {
  it.each(["every day until 2026-11-01", "每天直到2026-11-01"])(
    "writes the included last date for %s, then only ticks it",
    (words) => {
      const line = `- [ ] Review 🔁 ${words} · k7q2xd · 2026-10-31`;
      const after = tick(line, 1);
      expect(after.split("\n")).toHaveLength(2);
      expect(after).toContain("[[Daily/2026-11-01]]");
      const final = tick(after, 2);
      expect(final.split("\n")).toHaveLength(2);
      expect(final.split("\n")[1]).toContain("[x]");
      expect(
        repeatStory({
          lines: final.split("\n"),
          line: 2,
          on: true,
          withReminder: false,
          offered: false,
        }),
      ).toBe("Series finished");
    },
  );

  it("a late tick finishes, and Skip offers the same last-occurrence reason as core", () => {
    const line = "- [ ] Review 🔁 every day until 2026-10-30 · k7q2xd · 2026-10-28";
    expect(tick(line, 1)).toBe(line.replace("[ ]", "[x]"));
    expect(
      repeatStory({
        lines: [tick(line, 1)],
        line: 1,
        on: true,
        withReminder: false,
        offered: false,
      }),
    ).toBe("Series finished");
    const state = EditorState.create({
      doc: line,
      extensions: [markdown({ base: markdownLanguage }), repeatingOn.of(true)],
    });
    expect(repeatActions(state, 0, TODAY)).toMatchObject({
      skipReason: "This is the last one: tick it or stop repeating",
    });
    expect(repeatActions(state, 0, TODAY)?.skip).toBeUndefined();
  });
});
