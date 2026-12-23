import { describe, expect, it } from "vitest";
import { propertiesOf } from "./diff.ts";
import { type PropStep, partWords, propertyBack } from "./property-back.ts";

const BODY = "# TCD\n\nOpen Day in March.\n";
const note = (yaml: string) => (yaml === "" ? BODY : `---\n${yaml}\n---\n\n${BODY}`);
/** Steps from a story of versions; `chosen` names the steps (by index) chosen to put back. */
function story(versions: string[], chosen: number[]): PropStep[] {
  return versions.slice(1).map((v, k) => {
    const before = versions[k] as string;
    return {
      before: propertiesOf(before) ?? null,
      after: propertiesOf(v) ?? null,
      chosen: chosen.includes(k),
      burst: k + 1,
      beforeText: before,
      source: `save:${k + 1}`,
    };
  });
}
const back = (versions: string[], chosen: number[], also?: Set<number>) =>
  propertyBack(story(versions, chosen), versions[versions.length - 1] as string, also);

describe("putting back properties (docs/history-props-plan.md, section 2)", () => {
  it("A reported case: a removed alias comes back in its place, in one click", () => {
    const v0 = note('aliases:\n  - "Trinity College Dublin" # the full name\n  - TCD');
    const v1 = note("aliases:\n  - TCD");
    const r = back([v0, v1], [0]);
    expect(r.exact).toBe(true);
    expect(r.text).toBe(v0);
    expect(r.parts.map((p) => [p.outcome, partWords(p)])).toEqual([
      ["back", "the alias Trinity College Dublin"],
    ]);
    // One edit, inside the front matter: the body is byte for byte.
    expect(r.edit && r.edit.from >= 4 && r.edit.to <= v1.indexOf("\n---\n") + 1).toBe(true);
  });

  it("properties that cannot be read get nothing written above them, so a private tag there stays one (rule 8)", () => {
    const v0 = note("aliases:\n  - TCD");
    for (const now of [
      // Never closed.
      `---\ntags: [private]\n\n${BODY}`,
      `\uFEFF---\ntags: [private]\n\n${BODY}`,
      // Line endings the YAML reader does not know.
      note("tags: [private]").replace(/\n/g, "\r"),
      note("status: done # mine\rtags: [private]"),
    ]) {
      for (const all of [false, true]) {
        const r = propertyBack(story([v0, now], [0]), now, undefined, all);
        expect(r.text).toBe(now);
        expect(r.edit).toBeNull();
        expect(r.parts.every((p) => p.outcome === "left" || !p.included)).toBe(true);
      }
    }
  });

  it("the other fields keep their own spacing, comments and list style (review, 22 November 2026)", () => {
    const rest = "title:   My   note  # mine\ntags: [ a, b ]\nstatus:  draft";
    const v0 = note(`${rest}\naliases:\n- TCD\n- Trinity College Dublin`);
    const v1 = note(`${rest}\naliases:\n- TCD`);
    const r = back([v0, v1], [0]);
    expect(r.text).toBe(v0);
    // A field put back whole, among fields written by hand.
    const w0 = note("title:   My   note  # mine\nstatus: draft\ntags: [ a, b ]");
    const w1 = note("title:   My   note  # mine\ntags: [ a, b ]");
    expect(back([w0, w1], [0]).text).toBe(w0);
  });

  it("Codex review: a comment above an untouched field stays, an indented map stays valid, a number key keeps its bytes", () => {
    const v0 = note("aliases:\n  - TCD\n  - Trinity\n# where it stands\nstatus:   draft\n1:   one");
    const v1 = note("aliases:\n  - TCD\n# where it stands\nstatus:   draft\n1:   one");
    expect(back([v0, v1], [0]).text).toBe(v0);
    const w0 = note("  title: T\n  aliases:\n    - TCD\n    - Trinity");
    const w1 = note("  title: T\n  aliases:\n    - TCD");
    const r = back([w0, w1], [0]);
    expect(propertiesOf(r.text)).toEqual({ title: "T", aliases: ["TCD", "Trinity"] });
    expect(r.text.startsWith("---\n  title: T\n")).toBe(true);
  });

  it("Codex recheck: a block scalar's own '#' line stays in it when a field comes back below it", () => {
    const v0 = note("summary: |\n  hello\n  #literal\naliases: [a]\nstatus: done");
    const v1 = note("summary: |\n  hello\n  #literal\nstatus: done");
    const r = back([v0, v1], [0]);
    expect(propertiesOf(r.text)).toEqual({
      summary: "hello\n#literal\n",
      aliases: ["a"],
      status: "done",
    });
    expect(r.text.includes("  #literal\n")).toBe(true);
  });

  it("Codex review: values only moved in a list are never removed; a removal read among moves is shown first", () => {
    const moved = back([note("tags: [a, b]"), note("tags: [b, a]")], [0]);
    expect(moved.edit).toBeNull();
    expect(moved.parts).toEqual([]);
    const r = back([note("tags: [a, b, c]"), note("tags: [c, a]")], [0]);
    expect(r.parts.map((p) => p.value)).toEqual(["b"]);
    expect(propertiesOf(r.text)?.tags).toHaveLength(3);
    expect(r.exact).toBe(false);
  });

  it("[A, A] to [A] gives back one A", () => {
    const r = back([note("aliases: [A, A, B]"), note("aliases: [A, B]")], [0]);
    expect(r.text).toBe(note("aliases: [A, A, B]"));
    expect(r.parts).toHaveLength(1);
  });

  it("removed, added again, removed again: the first removal is not put back", () => {
    const r = back(
      [
        note("tags: [travel, work]"),
        note("tags: [work]"),
        note("tags: [work, travel]"),
        note("tags: [work]"),
      ],
      [0],
    );
    expect(r.parts.map((p) => [p.outcome, p.reason])).toEqual([
      ["left", "the tag #travel was removed again since."],
    ]);
    expect(r.edit).toBeNull();
  });

  it("added again since: already in the note", () => {
    const r = back([note("tags: [a, b]"), note("tags: [b]"), note("tags: [b, a]")], [0]);
    expect(r.parts[0]?.outcome).toBe("there");
  });

  it("draft -> done -> review -> done: nothing back for the first change", () => {
    const vs = ["draft", "done", "review", "done"].map((s) => note(`status: ${s}`));
    const r = back(vs, [0]);
    expect(r.parts.map((p) => [p.outcome, p.reason])).toEqual([
      ["left", "status was set again since: status is now done."],
    ]);
  });

  it("chosen changes in a row compose: draft -> review -> done gives back draft", () => {
    const vs = ["draft", "review", "done"].map((s) => note(`status: ${s}`));
    const r = back(vs, [0, 1]);
    expect(r.text).toBe(vs[0]);
    expect(r.exact).toBe(true);
  });

  it("an unchosen change between two chosen ones leaves the field, and says so", () => {
    const vs = ["draft", "review", "final", "done"].map((s) => note(`status: ${s}`));
    const r = back(vs, [0, 2]);
    expect(r.parts.map((p) => p.outcome)).toEqual(["back", "left"]);
    expect(r.text).toBe(note("status: final"));
    expect(r.exact).toBe(false);
  });

  it("a single value given back over another names the value there now", () => {
    const r = back([note("status: draft"), note("status: done")], [0]);
    expect(partWords(r.parts[0] as never)).toBe("status draft, now done");
  });

  it("a list reordered since: placed at the end, never one click", () => {
    const r = back([note("tags: [a, b, c]"), note("tags: [b, c]"), note("tags: [c, b]")], [0]);
    expect(r.text).toBe(note("tags: [c, b, a]"));
    expect(r.parts[0]?.place).toBe("end");
    expect(r.exact).toBe(false);
  });

  it("a gap in the story leaves every property part as it is", () => {
    const steps = story([note("tags: [a, b]"), note("tags: [b]"), note("x: 1")], [0]);
    (steps[1] as PropStep).after = null;
    const r = propertyBack(steps, note("tags: [b]"));
    expect(r.parts[0]?.outcome).toBe("left");
    expect(r.edit).toBeNull();
  });

  it("a look-alike rename waits for a choice; chosen, it comes back", () => {
    const vs = [note("status: draft"), note("category: draft")];
    const r = back(vs, [0]);
    expect(r.parts.map((p) => [p.outcome, p.reason])).toEqual([
      ["choose", "category was added with the same value in that change."],
    ]);
    expect(r.edit).toBeNull();
    expect(back(vs, [0], new Set([0])).text).toBe(note("status: draft\ncategory: draft"));
  });

  it("a change of kind is never overwritten", () => {
    const r = back([note("aliases: [A, B]"), note("aliases: A")], [0]);
    expect(r.parts[0]?.outcome).toBe("left");
    expect(r.edit).toBeNull();
  });

  it("a field removed whole comes back where it was, written as it was", () => {
    const v0 = note("title: TCD\ntags:\n  - 'travel' # trips\n  - work\ndue: 2026-12-01");
    const r = back([v0, note("title: TCD\ndue: 2026-12-01")], [0]);
    expect(r.text).toBe(v0);
  });

  it("properties all gone, block and all: a new block comes back at the top", () => {
    const r = back([note("status: draft"), BODY], [0]);
    expect(r.text).toBe(`---\nstatus: draft\n---\n${BODY}`);
    expect(r.edit).toEqual({ from: 0, to: 0, insert: "---\nstatus: draft\n---\n" });
  });

  it("set where there was none is not taken out by putting back", () => {
    const r = back([note("a: 1"), note("a: 1\nb: 2")], [0]);
    expect(r.parts).toEqual([]);
  });

  it("a list value is spliced in with the other items' comments and quoting unchanged, byte for byte", () => {
    const yaml = (mid: string) =>
      `aliases:\n  - 'TCD' # short\n${mid}  - "Dublin Uni" # quoted\n  - plain # last`;
    const v0 = note(yaml("  - Trinity College # the full name\n"));
    const v1 = note(yaml(""));
    const r = back([v0, v1], [0]);
    expect(r.exact).toBe(true);
    expect(r.text).toBe(v0);
    // One edit, inside the front matter.
    expect(r.edit && r.edit.from >= 4 && r.edit.to <= v1.indexOf("\n---\n") + 1).toBe(true);
    expect(r.text.endsWith(BODY)).toBe(true);
  });

  it("a value removed in one change and set again since is not put back", () => {
    const vs = [note("status: draft"), note("title: TCD"), note("title: TCD\nstatus: done")];
    const r = back(vs, [0]);
    expect(r.parts.map((p) => [p.outcome, p.reason])).toEqual([
      ["left", "status was set again since: status is now done."],
    ]);
    expect(r.edit).toBeNull();
    expect(r.text).toBe(vs[2]);
  });

  it("front matter that is not a map: nothing of the properties changes, and the part says why", () => {
    const bad = `---\n- one\n- two\n---\n\n${BODY}`;
    const steps = story([note("tags: [a, b]"), note("tags: [b]")], [0]);
    const r = propertyBack(steps, bad);
    expect(r.edit).toBeNull();
    expect(r.text).toBe(bad);
    expect(r.parts).toHaveLength(1);
    expect(r.parts[0]).toMatchObject({
      outcome: "left",
      reason: "The note's properties cannot be read just now, so they are left as they are.",
    });
  });

  describe("Undo this change: all mode", () => {
    const undo = (versions: string[], chosen: number[]) =>
      propertyBack(
        story(versions, chosen),
        versions[versions.length - 1] as string,
        new Set<number>(),
        true,
      );

    it("each touched field goes back whole: an added value taken out, a removed one put back", () => {
      const v0 = note("aliases:\n  - TCD\n  - Trinity\nstatus: draft");
      const v1 = note("aliases:\n  - TCD\n  - Dublin\nstatus: done\nextra: 1");
      const r = undo([v0, v1], [0]);
      expect(r.text).toBe(v0);
      expect(r.parts.every((p) => p.outcome === "back" && p.included)).toBe(true);
      expect(r.parts.map((p) => p.field).sort()).toEqual(["aliases", "extra", "status"]);
    });

    it("a field changed again since by an unchosen step is left, and said", () => {
      const vs = [note("status: draft"), note("status: done"), note("status: review")];
      const r = undo(vs, [0]);
      expect(r.edit).toBeNull();
      expect(r.parts.map((p) => [p.field, p.outcome, p.reason])).toEqual([
        ["status", "left", "status was changed again since."],
      ]);
    });

    it("a field added by the change is taken out again, and a gap leaves everything", () => {
      const vs = [note("a: 1"), note("a: 1\nb: 2")];
      expect(undo(vs, [0]).text).toBe(vs[0]);
      const steps = story(vs, [0]);
      (steps[0] as PropStep).after = null;
      const r = propertyBack(steps, vs[1] as string, new Set<number>(), true);
      expect(r.edit).toBeNull();
      expect(r.text).toBe(vs[1]);
    });
  });
});
