// A link's note made, or its trash card shown, by `makeLinked` (live/linkMake.ts), with `note new`
// answered here: the card opens in an editor that has it (Codex's review of a-link-unwritten,
// 4 December 2026), and the note the link is in goes to core, which judges its privacy.
import { EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: Array<[string, Record<string, unknown>]> = [];
let answer: (name: string) => Promise<unknown> = () => Promise.resolve({});

vi.mock("./api.ts", async (actual) => ({
  ...(await actual<typeof import("./api.ts")>()),
  call: (name: string, input: Record<string, unknown>) => {
    calls.push([name, input]);
    return answer(name);
  },
}));
vi.mock("./route.ts", async (real) => ({
  ...(await real<typeof import("./route.ts")>()),
  leaveTo: vi.fn(),
  noteHref: (p: string) => `#/note/${p}`,
}));
vi.mock("./pinNotice.ts", () => ({ sayPinLine: vi.fn() }));

const { CommandFailed } = await import("./api.ts");
const { linkSource, makeLinked } = await import("./live/linkMake.ts");
const { trashCard } = await import("./live/trashCard.ts");

const deletion = {
  id: "d1",
  path: "Plan.md",
  title: "Plan",
  private: false,
  deletedAt: Date.UTC(2026, 11, 3),
};
const inTrash = () =>
  Promise.reject(
    new CommandFailed({
      code: "in_trash",
      message: "Plan is in the trash. Put it back, or make a new note.",
      data: { deletions: JSON.stringify([deletion]) },
    }),
  );

/** An editor holding `doc`, its card field installed, written at `source`. */
function editor(doc: string, source = "Notes/a.md") {
  let state = EditorState.create({
    doc,
    extensions: [trashCard, linkSource.of(() => source)],
  });
  return {
    get state() {
      return state;
    },
    dom: { isConnected: true },
    dispatch: (spec: TransactionSpec) => {
      state = state.update(spec).state;
    },
  } as unknown as EditorView;
}

beforeEach(() => {
  calls.length = 0;
  answer = () => Promise.resolve({ path: "Plan.md" });
});

describe("a link to a note not made yet", () => {
  it("sends the note it is written in, for core to judge its privacy", async () => {
    const view = editor("See [[Secret plan]]", "Notes/Health.md");
    await makeLinked(view, "Secret plan", { from: 4, to: 19 }, vi.fn());
    expect(calls).toEqual([
      [
        "note new",
        {
          name: "Secret plan",
          folder: "",
          from: "Notes/Health.md",
          // Its words as they are now, saved or not: a tag typed a moment ago counts in core.
          fromText: "See [[Secret plan]]",
          unlessTrashed: true,
        },
      ],
    ]);
  });

  it("opens the note made, as a move the user makes", async () => {
    answer = () => Promise.resolve({ path: "Plan.md" });
    const failed = vi.fn();
    await makeLinked(editor("See [[Plan]]"), "Plan", { from: 4, to: 12 }, failed);
    const { leaveTo } = await import("./route.ts");
    expect(failed).not.toHaveBeenCalled();
    expect(leaveTo).toHaveBeenLastCalledWith("#/note/Plan.md");
  });
});

describe("a link to a day not written yet", () => {
  it.each(["2033-02-03", "2033-02-03#Morning", "Daily/2033-02-03"])(
    "%s opens the day's page and makes nothing, from a private note too",
    async (target) => {
      await makeLinked(editor(`See [[${target}]]`, "Private/Plan.md"), target, undefined, vi.fn());
      const { leaveTo } = await import("./route.ts");
      expect(calls).toEqual([]);
      expect(leaveTo).toHaveBeenLastCalledWith("#/day/2033-02-03");
    },
  );

  it.each(["2026-02-30", "0099-12-23", "Notes/2033-02-03", "2033-02-03 plan"])(
    "%s is no day: a note, as before",
    async (target) => {
      await makeLinked(editor(`See [[${target}]]`), target, undefined, vi.fn());
      expect(calls.map((c) => c[0])).toEqual(["note new"]);
    },
  );
});

describe("a link whose note is in the trash", () => {
  it("shows its card in an editor whose card is installed and closed, without failing", async () => {
    answer = inTrash;
    const view = editor("See [[Plan]] here");
    expect(view.state.field(trashCard)).toBeNull();
    const failed = vi.fn();
    await makeLinked(view, "Plan", { from: 4, to: 12 }, failed);
    expect(failed).not.toHaveBeenCalled();
    expect(view.state.field(trashCard)?.spec.found).toEqual([deletion]);
  });

  it("words typed before the link while the answer is awaited move the card with it; an edit to the link loses it", async () => {
    let answerNow: () => void = () => {};
    answer = () => new Promise((_, no) => (answerNow = () => void inTrash().catch(no)));
    const view = editor("Home.\n\nSee [[Plan]] here");
    const failed = vi.fn();
    const asked = makeLinked(view, "Plan", { from: 11, to: 19 }, failed);
    // Writing on above the link, before the answer comes (a loaded machine, 6 December 2026).
    view.dispatch({ changes: { from: 5, insert: " ok" } });
    answerNow();
    await asked;
    expect(failed).not.toHaveBeenCalled();
    const card = view.state.field(trashCard)?.spec;
    expect(card && view.state.sliceDoc(card.from, card.to)).toBe("[[Plan]]");

    const edited = editor("See [[Plan]] here");
    const lost = vi.fn();
    const again = makeLinked(edited, "Plan", { from: 4, to: 12 }, lost);
    // The link's own words changed: no card for a note it may no longer name.
    edited.dispatch({ changes: { from: 7, to: 9, insert: "ro" } });
    answerNow();
    await again;
    expect(edited.state.field(trashCard)).toBeNull();
    expect(lost).toHaveBeenCalled();
  });

  it("words typed right against the link, after `]]` or before `[[`, while the answer is awaited keep its card; an edit across `]]` or `[[` does not", async () => {
    /** Follow the link in "See [[Plan]] here", make `change` before the answer, and say what came. */
    const follow = async (change: { from: number; to?: number; insert?: string }) => {
      let answerNow: () => void = () => {};
      answer = () => new Promise((_, no) => (answerNow = () => void inTrash().catch(no)));
      const view = editor("See [[Plan]] here");
      const failed = vi.fn();
      const asked = makeLinked(view, "Plan", { from: 4, to: 12 }, failed);
      view.dispatch({ changes: change });
      answerNow();
      await asked;
      const card = view.state.field(trashCard)?.spec;
      return { failed, on: card ? view.state.sliceDoc(card.from, card.to) : null };
    };
    // Writing on after `]]`, the caret where the link was just written.
    const after = await follow({ from: 12, insert: " and" });
    expect(after.failed).not.toHaveBeenCalled();
    expect(after.on).toBe("[[Plan]]");
    // Words put right before `[[`.
    const before = await follow({ from: 4, insert: "my " });
    expect(before.failed).not.toHaveBeenCalled();
    expect(before.on).toBe("[[Plan]]");
    // Across `]]`, and across `[[`: the link is not as it was clicked.
    for (const change of [
      { from: 11, to: 13, insert: "" },
      { from: 3, to: 5, insert: "" },
    ]) {
      const crossed = await follow(change);
      expect(crossed.on).toBeNull();
      expect(crossed.failed).toHaveBeenCalled();
    }
  });

  it("a shown card stays through words typed right against its link, and goes with an edit across `]]`", async () => {
    answer = inTrash;
    const view = editor("See [[Plan]] here");
    await makeLinked(view, "Plan", { from: 4, to: 12 }, vi.fn());
    view.dispatch({ changes: { from: 12, insert: " and" } });
    view.dispatch({ changes: { from: 4, insert: "my " } });
    const card = view.state.field(trashCard)?.spec;
    expect(card && view.state.sliceDoc(card.from, card.to)).toBe("[[Plan]]");
    if (!card) return;
    view.dispatch({ changes: { from: card.to - 1, to: card.to + 1 } });
    expect(view.state.field(trashCard)).toBeNull();
  });

  it("Put back into Private where it was says it is private there", async () => {
    answer = (name) =>
      name === "note new"
        ? inTrash()
        : Promise.resolve({
            path: "Private/Plan.md",
            placed: [],
            made: [],
            change: 1,
            privateThere: 1,
          });
    const view = editor("See [[Plan]] here", "Private/a.md");
    await makeLinked(view, "Plan", { from: 4, to: 12 }, vi.fn());
    const card = view.state.field(trashCard);
    await card?.spec.actions.putBack({ ...deletion, path: "Private/Plan.md", private: true });
    const { sayPinLine } = await import("./pinNotice.ts");
    expect(sayPinLine).toHaveBeenCalledWith({
      words: "Put back. It is private there: kept out of Ask Pompom and notifications.",
    });
    // Opened by Pompom after the put-back, the line handed over beside it: marked in place once the
    // page may go, however long its save takes (docs/stale-page-plan.md, 3).
    const { leaveTo } = await import("./route.ts");
    expect(leaveTo).toHaveBeenLastCalledWith("#/note/Private/Plan.md", { inPlace: true });
  });

  it("says why, with no card, in an editor without one", async () => {
    answer = inTrash;
    let state = EditorState.create({ doc: "See [[Plan]] here" });
    const view = {
      get state() {
        return state;
      },
      dom: { isConnected: true },
      dispatch: (spec: TransactionSpec) => {
        state = state.update(spec).state;
      },
    } as unknown as EditorView;
    const failed = vi.fn();
    await makeLinked(view, "Plan", { from: 4, to: 12 }, failed);
    expect(failed).toHaveBeenCalledWith("Plan is in the trash. Put it back, or make a new note.");
  });
});
