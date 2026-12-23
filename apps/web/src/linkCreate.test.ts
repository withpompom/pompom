// Links to notes not written yet (25 November 2026, "a, make it right away"): the `[[` list's
// Create row, what choosing it writes and makes, and the trash card's words when a link's note is
// in the trash (docs/trash-plan.md, 4.6).
import type { Completion } from "@codemirror/autocomplete";
import { history, undo } from "@codemirror/commands";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { createName, createRow, type LinkTarget } from "./editor.ts";
import { linkNoteName } from "./live/linkMake.ts";
import { focusFree, trashMatches, trashWords } from "./live/trashCard.ts";

const found = (...targets: string[]): LinkTarget[] => targets.map((target) => ({ target }));

/** Choose the row in a note holding `doc`, the query typed from `from` to `to`. */
function choose(row: Completion, doc: string, from: number, to: number) {
  let state = EditorState.create({ doc });
  const view = {
    get state() {
      return state;
    },
    dispatch: (spec: TransactionSpec) => {
      state = state.update(spec).state;
    },
  } as unknown as EditorView;
  (row.apply as (v: EditorView, c: Completion, f: number, t: number) => void)(view, row, from, to);
  return { text: state.doc.toString(), caret: state.selection.main.head };
}

describe("the [[ list's Create row", () => {
  it("is offered when no note found has exactly the name typed", () => {
    const row = createRow("Gripper plan", found("Gripper", "Gripper plans 2"), () => {});
    expect(row?.label).toBe('Create "Gripper plan"');
    expect(row?.type).toBe("pp-note-new");
  });

  it("is not offered when a note has that name, its case or a path's end aside", () => {
    expect(createRow("gripper plan", found("Gripper Plan"), () => {})).toBeNull();
    expect(createRow("Plan", found("Projects/Plan"), () => {})).toBeNull();
    expect(
      createRow("Projects/Plan", [{ target: "Plan", detail: "Projects" }], () => {}),
    ).toBeNull();
    // Composed and decomposed forms of one name are one name, as core compares them.
    expect(createRow("Cafe\u0301", found("Caf\u00e9"), () => {})).toBeNull();
  });

  it("is offered for a folder's note when only another folder has that name", () => {
    expect(
      createRow("Projects/Plan", [{ target: "Plan", detail: "Archive" }], () => {})?.label,
    ).toBe('Create "Projects/Plan"');
  });

  it("is not offered for nothing typed, or a name a file cannot have", () => {
    expect(createRow("  ", [], () => {})).toBeNull();
    expect(createRow("a:b", [], () => {})).toBeNull();
    expect(createRow(".hidden", [], () => {})).toBeNull();
    expect(createRow("Projects/", [], () => {})).toBeNull();
  });

  it("works for Chinese and mixed names", () => {
    expect(createRow("机器人 plan", found("机器人"), () => {})?.label).toBe('Create "机器人 plan"');
  });

  it("comes last in the list", () => {
    expect(createRow("New", [], () => {})?.boost).toBeLessThan(0);
  });

  it("writes the closed link, the caret after it, and makes the note once", () => {
    const made: string[] = [];
    const row = createRow("Gripper plan", [], (t) => made.push(t)) as Completion;
    // Typed: "See [[Gripper plan", the query after the brackets.
    const r = choose(row, "See [[Gripper plan", 6, 18);
    expect(r.text).toBe("See [[Gripper plan]]");
    expect(r.caret).toBe(r.text.length);
    expect(made).toEqual(["Gripper plan"]);
  });

  it("uses the closing brackets already there", () => {
    const row = createRow("Plan", [], () => {}) as Completion;
    const r = choose(row, "[[Pl]] and on", 2, 4);
    expect(r.text).toBe("[[Plan]] and on");
    expect(r.caret).toBe(8);
  });

  it("only moves the caret when the words typed are the name and its ]] is there", () => {
    const row = createRow("Plan", [], () => {}) as Completion;
    let changes = 0;
    let state = EditorState.create({ doc: "[[Plan]] on" });
    const view = {
      get state() {
        return state;
      },
      dispatch: (spec: TransactionSpec) => {
        const tr = state.update(spec);
        if (tr.docChanged) changes++;
        state = tr.state;
      },
    } as unknown as EditorView;
    (row.apply as (v: EditorView, c: Completion, f: number, t: number) => void)(view, row, 2, 6);
    expect(state.doc.toString()).toBe("[[Plan]] on");
    expect(state.selection.main.head).toBe(8);
    // No change that changes nothing: Cmd-Z after it takes the link back at once.
    expect(changes).toBe(0);
  });

  it("reads a closing .md as a link does: no row when that note is found, else the note by its name", () => {
    expect(createRow("Plan.md", found("Plan"), () => {})).toBeNull();
    const made: string[] = [];
    const row = createRow("Plan.md", [], (t) => made.push(t)) as Completion;
    expect(row.label).toBe('Create "Plan"');
    expect(choose(row, "[[Plan.md", 2, 9).text).toBe("[[Plan.md]]");
    expect(made).toEqual(["Plan"]);
  });

  it("is not offered for a file of another kind, which would make photo.png.md", () => {
    expect(createRow("photo.png", [], () => {})).toBeNull();
    expect(createName("Scan 2026.pdf")).toBeNull();
    expect(createName("机器人 plan")).toBe("机器人 plan");
  });

  it("is its own Cmd-Z: the words typed before it stay", () => {
    let state = EditorState.create({ doc: "", extensions: [history()] });
    const view = {
      get state() {
        return state;
      },
      dispatch: (spec: TransactionSpec) => {
        state = state.update(spec).state;
      },
    } as unknown as EditorView;
    // Typed key by key, as one undo step of typing.
    for (const ch of "See [[Pla")
      view.dispatch({
        changes: { from: state.doc.length, insert: ch },
        selection: { anchor: state.doc.length + 1 },
        userEvent: "input.type",
      });
    const row = createRow("Pla", [], () => {}) as Completion;
    (row.apply as (v: EditorView, c: Completion, f: number, t: number) => void)(view, row, 6, 9);
    expect(state.doc.toString()).toBe("See [[Pla]]");
    undo({ state, dispatch: (tr) => (state = tr.state) });
    expect(state.doc.toString()).toBe("See [[Pla");
  });

  it("offers a day as a link to its note's place, and makes nothing", () => {
    const made: string[] = [];
    const row = createRow("2033-02-03", [], (t) => made.push(t)) as Completion;
    expect(row.label).toBe("2033-02-03");
    expect(choose(row, "[[2033-02-03", 2, 12).text).toBe("[[Daily/2033-02-03]]");
    expect(made).toEqual([]);
    expect(createRow("2033-02-30", [], () => {})?.label).toBe('Create "2033-02-30"');
  });

  it("trims the name it writes and makes", () => {
    const made: string[] = [];
    const row = createRow("  Plan ", [], (t) => made.push(t)) as Completion;
    expect(choose(row, "[[  Plan ", 2, 9).text).toBe("[[Plan]]");
    expect(made).toEqual(["Plan"]);
  });
});

describe("the note a link names", () => {
  it("is made at the top, or in the link's own folder, without a heading's part", () => {
    expect(linkNoteName("Plan")).toEqual({ name: "Plan", folder: "" });
    expect(linkNoteName("Projects/Robots/Plan#Goals")).toEqual({
      name: "Plan",
      folder: "Projects/Robots",
    });
    expect(linkNoteName("Notes/a#b/c")).toEqual({ name: "a", folder: "Notes" });
  });

  it("carries a draft's words even before it has a path", () => {
    expect(linkNoteName("Dr Lee", "", "#health [[Dr Lee")).toEqual({
      name: "Dr Lee",
      folder: "",
      fromText: "#health [[Dr Lee",
    });
  });

  it("carries the note's words as they are now, saved or not", () => {
    expect(linkNoteName("Dr Lee", "Notes/Open.md", "#health [[Dr Lee")).toEqual({
      name: "Dr Lee",
      folder: "",
      from: "Notes/Open.md",
      fromText: "#health [[Dr Lee",
    });
  });

  it("carries the note the link is in, for core to judge its privacy", () => {
    expect(linkNoteName("Secret plan", "Notes/Health.md")).toEqual({
      name: "Secret plan",
      folder: "",
      from: "Notes/Health.md",
    });
    expect(linkNoteName("Projects/Plan", "private/Work/b.md")).toEqual({
      name: "Plan",
      folder: "Projects",
      from: "private/Work/b.md",
    });
  });
});

describe("the trash card (a link whose note is in the trash)", () => {
  const day = 86_400_000;
  const now = new Date(2026, 10, 29, 12).getTime();
  const one = {
    id: "d1",
    path: "Gripper plan.md",
    title: "Gripper plan",
    private: false,
    deletedAt: now - day,
  };

  it("says what is in the trash and since when", () => {
    expect(trashWords([one], now)).toBe("Gripper plan is in the trash, removed yesterday.");
    expect(trashWords([{ ...one, deletedAt: now - 5 * day }], now)).toBe(
      "Gripper plan is in the trash, removed 5 days ago.",
    );
  });

  it("counts several of that name", () => {
    expect(trashWords([one, { ...one, id: "d2", path: "Old/Gripper plan.md" }], now)).toBe(
      "2 notes of that name are in the trash.",
    );
  });

  it("reads the matches the refusal carries, and nothing from what it cannot read", () => {
    expect(trashMatches({ deletions: JSON.stringify([one]) })).toEqual([one]);
    expect(trashMatches({ deletions: "not json" })).toEqual([]);
    expect(trashMatches({ deletions: JSON.stringify({ id: "x" }) })).toEqual([]);
    expect(trashMatches(undefined)).toEqual([]);
  });
});

describe("Look at it takes the focus only while it is free (rule 15)", () => {
  const body = { closest: () => null };
  const at = (inCard: boolean) => ({
    closest: (s: string) => (inCard && s === ".trash-card" ? {} : null),
  });
  it("on the body, nowhere, or the card: the asked row may take it", () => {
    expect(focusFree(body, body)).toBe(true);
    expect(focusFree(null, body)).toBe(true);
    expect(focusFree(at(true), body)).toBe(true);
  });
  it("anywhere else, as the editor or the search box: it stays", () => {
    expect(focusFree(at(false), body)).toBe(false);
  });
});
