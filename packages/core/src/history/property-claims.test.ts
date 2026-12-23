import { describe, expect, it } from "vitest";
import { claimProperties, GAP, type PropertyMap, type PropertyStep } from "./property-claims.ts";

const codex = { agent: "Codex" } as const;
const claude = { agent: "Claude" } as const;
let n = 0;
const step = (before: PropertyMap, after: PropertyMap, by: PropertyStep["by"]): PropertyStep => ({
  before,
  after,
  by,
  source: `v${n++}`,
});

describe("claimProperties", () => {
  it("names an agent's change with the value before it", () => {
    const got = claimProperties([step({ status: "draft" }, { status: "done" }, codex)], {
      status: "done",
    });
    expect(got).toMatchObject([
      { field: "status", agents: ["Codex"], kind: "changed", now: "done", back: "draft" },
    ]);
  });

  it("gives back your value, not the checkpoint's, when you changed it before the agent", () => {
    const got = claimProperties(
      [
        step({ status: "draft" }, { status: "review" }, "you"),
        step({ status: "review" }, { status: "done" }, codex),
      ],
      { status: "done" },
    );
    expect(got[0]?.back).toBe("review");
  });

  it("shows a value you changed that an agent set back to the checkpoint's", () => {
    const got = claimProperties(
      [
        step({ status: "draft" }, { status: "done" }, "you"),
        step({ status: "done" }, { status: "draft" }, codex),
      ],
      { status: "draft" },
    );
    expect(got).toMatchObject([{ field: "status", now: "draft", back: "done" }]);
  });

  it("lets a later change of yours take the field back from the agent", () => {
    const got = claimProperties(
      [
        step({ status: "draft" }, { status: "done" }, codex),
        step({ status: "done" }, { status: "parked" }, "you"),
      ],
      { status: "parked" },
    );
    expect(got).toEqual([]);
  });

  it("claims list values one by one: your tag stays, the agent's goes, a taken-out one comes back in place", () => {
    const got = claimProperties(
      [
        step({ tags: ["a", "b", "c"] }, { tags: ["a", "c", "review"] }, codex),
        step({ tags: ["a", "c", "review"] }, { tags: ["a", "c", "review", "mine"] }, "you"),
      ],
      { tags: ["a", "c", "review", "mine"] },
    );
    expect(got).toMatchObject([
      { field: "tags", added: ["review"], removed: ["b"], back: ["a", "b", "c", "mine"] },
    ]);
  });

  it("two agents and you on one list: a value taken out and added again is yours", () => {
    const got = claimProperties(
      [
        step({ tags: ["a"] }, { tags: ["a", "x"] }, codex),
        step({ tags: ["a", "x"] }, { tags: ["a", "x", "y"] }, claude),
        step({ tags: ["a", "x", "y"] }, { tags: ["a", "y"] }, "you"),
        step({ tags: ["a", "y"] }, { tags: ["a", "y", "x"] }, "you"),
      ],
      { tags: ["a", "y", "x"] },
    );
    expect(got).toMatchObject([{ field: "tags", agents: ["Claude"], added: ["y"], removed: [] }]);
  });

  it("an agent's change opposite to an agent's earlier one ends it (12 December 2026)", () => {
    // Your tag taken out and put back, by one agent or by two: it stays, and nothing is drawn.
    for (const second of [codex, claude])
      expect(
        claimProperties(
          [
            step({ tags: ["a", "b"] }, { tags: ["b"] }, codex),
            step({ tags: ["b"] }, { tags: ["b", "a"] }, second),
          ],
          { tags: ["b", "a"] },
        ),
      ).toEqual([]);
    // A tag an agent added and took out: it does not come back.
    expect(
      claimProperties(
        [
          step({ tags: ["a"] }, { tags: ["a", "x"] }, codex),
          step({ tags: ["a", "x"] }, { tags: ["a"] }, codex),
        ],
        { tags: ["a"] },
      ),
    ).toEqual([]);
    // Beside another change of the agent's, only that one is undone, and a tag you added stays.
    expect(
      claimProperties(
        [
          step({ tags: ["a"] }, { tags: ["a", "mine"] }, "you"),
          step({ tags: ["a", "mine"] }, { tags: ["x"] }, codex),
          step({ tags: ["x"] }, { tags: ["a", "mine", "y"] }, codex),
        ],
        { tags: ["a", "mine", "y"] },
      ),
    ).toMatchObject([{ field: "tags", added: ["y"], removed: [], back: ["a", "mine"] }]);
    // Taken out, put back and taken out again: the last one stands, and Undo gives the tag back.
    expect(
      claimProperties(
        [
          step({ tags: ["a", "b"] }, { tags: ["b"] }, codex),
          step({ tags: ["b"] }, { tags: ["a", "b"] }, codex),
          step({ tags: ["a", "b"] }, { tags: ["b"] }, codex),
        ],
        { tags: ["b"] },
      ),
    ).toMatchObject([{ field: "tags", added: [], removed: ["a"], back: ["a", "b"] }]);
  });

  it("a value you added once more is yours, though the list held an agent's (Codex, 12 December 2026)", () => {
    const steps = [
      step({ tags: ["b"] }, { tags: ["x", "b"] }, codex),
      step({ tags: ["x", "b"] }, { tags: ["x", "b", "x"] }, "you"),
      step({ tags: ["x", "b", "x"] }, { tags: ["b", "x"] }, "you"),
    ];
    expect(claimProperties(steps, { tags: ["b", "x"] })).toEqual([]);
    expect(
      claimProperties([...steps, step({ tags: ["b", "x"] }, { tags: ["b"] }, codex)], {
        tags: ["b"],
      }),
    ).toMatchObject([{ field: "tags", added: [], removed: ["x"], back: ["b", "x"] }]);
  });

  it("a gap in the history withdraws the claims before it", () => {
    const got = claimProperties([step({ status: "draft" }, { status: "done" }, codex), GAP], {
      status: "done",
    });
    expect(got).toEqual([]);
  });

  it("leaves bookkeeping out, but names a changed id or created_by", () => {
    const got = claimProperties(
      [
        step(
          { id: "a1", created_by: "you", updated: "1" },
          { id: "b2", created_by: "Codex", updated: "2" },
          codex,
        ),
      ],
      { id: "b2", created_by: "Codex", updated: "2" },
    );
    expect(got.map((p) => p.field)).toEqual(["created_by", "id"]);
  });

  it("an added field is taken out by Undo; a list an agent brought in keeps its values the agent's after you add one", () => {
    const got = claimProperties(
      [
        step({}, { tags: ["x"], due: "today" }, codex),
        step({ tags: ["x"], due: "today" }, { tags: ["x", "mine"], due: "today" }, "you"),
      ],
      { tags: ["x", "mine"], due: "today" },
    );
    expect(got).toMatchObject([
      { field: "due", kind: "added", sources: [] },
      { field: "tags", added: ["x"], back: ["mine"] },
    ]);
    expect(Object.hasOwn(got[0] ?? {}, "back")).toBe(false);
  });

  it("a value an agent wrote twice counts once: your tag stays, one never there is not put in", () => {
    const steps = (...lists: string[][]) =>
      lists.slice(1).map((l, i) => step({ tags: lists[i] }, { tags: l }, codex));
    // Yours taken out, then put back twice.
    expect(
      claimProperties(steps(["a", "b"], ["b"], ["b", "a", "a"]), { tags: ["b", "a", "a"] }),
    ).toEqual([]);
    // One of its own put in twice, then taken out.
    expect(claimProperties(steps(["b"], ["b", "a", "a"], ["b"]), { tags: ["b"] })).toEqual([]);
  });

  it("names every agent in the run, and keeps the value given back's source", () => {
    const first = step({ status: "draft" }, { status: "done" }, codex);
    const got = claimProperties([first, step({ status: "done" }, { status: "shipped" }, claude)], {
      status: "shipped",
    });
    expect(got).toMatchObject([
      { agents: ["Codex", "Claude"], back: "draft", sources: [first.source] },
    ]);
  });
});
