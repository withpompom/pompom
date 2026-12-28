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
      afterText: v,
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

  it("a comment written beside the value since stays when the old value comes back", () => {
    const v = ["status: draft", "status: done", "status: done # Call Maria first"].map(note);
    for (const all of [false, true])
      expect(propertyBack(story(v, [0]), v[2] as string, undefined, all).text).toBe(
        note("status: draft # Call Maria first"),
      );
  });

  it("a comment the change itself wrote goes with it, and the old one comes back", () => {
    for (const [was, then] of [
      ["status: draft", "status: done # new"],
      ["status: draft # old", "status: done # new"],
      ["status: draft # old", "status: done"],
      ["status: done", "status: draft # old"],
      ["about: one", "about: >- # why\n  two\n  three"],
      ["people:\n  a: 1", "people:\n  a: 2 # why"],
    ] as const)
      for (const all of [false, true]) {
        const v = [note(was), note(then)];
        const r = propertyBack(story(v, [0]), v[1] as string, undefined, all);
        expect(r.text, `${then}, ${all}`).toBe(v[0]);
        expect(r.exact).toBe(true);
      }
  });

  // Reviews of 24 December 2026: the YAML reader gives a comment to the value beside it, so a field
  // written anew may drop one or write it twice. Never in one click: shown first (fails without the
  // count: each of these was called exact).
  it.each<[string, string, string, string | undefined, "put back" | "undo"]>([
    [
      "under a field",
      "s: draft\n# ask Sam\n\nn: 1",
      "s: done\n# ask Sam\n\nn: 1",
      undefined,
      "put back",
    ],
    [
      "under a list",
      "t:\n  - x\n  - y\n  # sorted\nn: 1",
      "t:\n  - x\n  # sorted\nn: 1",
      undefined,
      "put back",
    ],
    [
      "between two items",
      "t:\n  - p\n  # k1\n  - v\nn: 1",
      "t:\n  - p\n  # k1\nn: 1",
      undefined,
      "put back",
    ],
    [
      "the same words under two items",
      "p:\n  - name: Sam\n    # ask again\n  - name: Ann\n    # ask again\nn: 1",
      "p:\n  - name: Sam\n    # ask again\nn: 1",
      undefined,
      "put back",
    ],
    [
      "written with the change",
      "a: [T, U]\nn: 1",
      "a: [U]\n  # dropped T\nn: 1",
      undefined,
      "put back",
    ],
    ["yours since, the field going", "n: 1", "n: 1\ns: W", "n: 1\ns: W\n  # mine", "undo"],
    [
      "yours since, in the change's words",
      "k: 1",
      "# check\nk: 1\ns: W",
      "# check\nk: 1\ns: W\n  # check",
      "undo",
    ],
  ])("a comment %s is never lost or doubled unseen", (_, was, then, since, how) => {
    const v = [was, then, ...(since === undefined ? [] : [since])].map(note);
    const now = v.at(-1) as string;
    const r = propertyBack(story(v, [0]), now, undefined, how === "undo");
    const lines = (t: string) =>
      t
        .split("\n")
        .filter((l) => l.trim().startsWith("#"))
        .sort();
    // Right to the line, or not in one click.
    if (r.exact) expect([lines(now), lines(note(was))]).toContainEqual(lines(r.text));
    else expect(r.parts.find((p) => p.included)?.loses).toMatch(/comment “/);
  });

  it("says which comment would be lost, or would not come back", () => {
    const said = (was: string, then: string, now: string, all: boolean) =>
      propertyBack(story([was, then, now].map(note), [0]), note(now), undefined, all).parts[0]
        ?.loses;
    const draft = "s: draft\n# ask Sam\n\nn: 1";
    const done = "s: done\n# ask Sam\n\nn: 1";
    expect(said(draft, done, done, false)).toBe("The comment “ask Sam” will be gone, or moved.");
    const both = "t:\n  - p\n  # k1\n  - v";
    expect(said(both, "t:\n  - p\n  # k1", "t:\n  - p\n  # k1", false)).toBe(
      "The comment “k1” will stand there twice.",
    );
    expect(said("s: 1\n# old\n\nk: 1", "k: 1", "k: 2", true)).toBe(
      "The comment “old” will not come back.",
    );
  });

  it("a note's only property, removed, comes back in one click", () => {
    for (const then of [BODY, note("")])
      expect(back([note("tags: [x]"), then], [0]).exact).toBe(true);
  });

  it("comments that come through are still put back in one click", () => {
    const was = "# people\ntitle: A # mine\ns: draft\n# next\nn: 1";
    const then = "# people\ntitle: A # mine\ns: done\n# next\nn: 1";
    for (const all of [false, true]) {
      const r = propertyBack(story([note(was), note(then)], [0]), note(then), undefined, all);
      expect(r.text).toBe(note(was));
      expect(r.exact).toBe(true);
    }
  });

  it("where a comment written since cannot be kept beside the old one, it is shown first", () => {
    const of = (was: string, then: string, now: string, all: boolean) =>
      propertyBack(story([was, then, now].map(note), [0]), note(now), undefined, all);
    for (const all of [false, true]) {
      const two = of("status: draft # old", "status: done", "status: done # mine", all);
      expect(two.text).toBe(note("status: draft # mine"));
      expect(two.exact).toBe(false);
      const inside = of("m:\n  a: 1", "m:\n  a: 2", "m:\n  a: 2 # mine", all);
      expect(inside.exact).toBe(false);
    }
    expect(of("a: 1", "a: 1\nb: 2", "a: 1\nb: 2 # mine", true).exact).toBe(false);
    expect(of("a: 1", "a: 1\nb: 2 # its", "a: 1\nb: 2 # its", true).exact).toBe(true);
    // An old value tied to another, made plain, with comments of its own.
    const tied = back([note("a: &x\n  - Amy # friend\nb: *x"), note("b: 1")], [0]);
    expect(tied.exact).toBe(false);
  });

  it("says which comment goes, and counts one written since beside another item, in the same words", () => {
    const now = "1:\n  a: x # confirmed\n  b: y # confirmed";
    const r = propertyBack(
      story(["s: 1", "s: 1\n1:\n  a: x # confirmed\n  b: y", `s: 1\n${now}`].map(note), [0]),
      note(`s: 1\n${now}`),
      undefined,
      true,
    );
    expect(r.exact).toBe(false);
    expect(r.parts[0]?.loses).toBe("The comment “confirmed” beside it will be gone.");
    const inside = propertyBack(
      story(["m:\n  a: 1", "m:\n  a: 2", "m:\n  a: 2 # mine"].map(note), [0]),
      note("m:\n  a: 2 # mine"),
    );
    expect(inside.parts[0]?.loses).toContain("mine");
    // A list's item too, and a comment whose words are the machine's "undefined" (Codex's recheck).
    const list = back([note("a: 1\npeople:\n  - &p Amy # friend"), note("a: 1")], [0]);
    expect(list.parts[0]?.loses).toContain("friend");
    const odd = ["a: 1", "a: 1\nb: 2", "a: 1\nb: 2 #undefined"].map(note);
    const gone = propertyBack(story(odd, [0]), odd[2] as string, undefined, true);
    expect(gone.parts[0]?.loses).toContain("undefined");
    // Nothing lost, nothing said.
    const kept = back(["s: 1", "s: 2", "s: 2 # mine"].map(note), [0]);
    expect(kept.parts[0]).not.toHaveProperty("loses");
  });

  it("a version where two keys read as one gives nothing back by a guess (Codex's read)", () => {
    for (const all of [false, true]) {
      const twice = [note('1: first\n"1": second'), note('"1": current')];
      const r = propertyBack(story(twice, [0]), twice[1] as string, undefined, all);
      expect(r.text).toBe(twice[1]);
      expect(r.parts.map((p) => p.outcome)).toEqual(["left"]);
      const inside = [note('prefs: &p {1: first, "1": second}'), note("prefs: current")];
      const i = propertyBack(story(inside, [0]), inside[1] as string, undefined, all);
      expect(i.text).toBe(inside[1]);
      expect(i.parts.map((p) => p.outcome)).toEqual(["left"]);
      // And where the value stands for one that does (Codex's recheck).
      const stands = [
        note('base: &p {1: first, "1": second}\nprefs: *p'),
        note('base: &p {1: first, "1": second}\nprefs: current'),
      ];
      const s = propertyBack(story(stands, [0]), stands[1] as string, undefined, all);
      expect(s.text).toBe(stands[1]);
      // With no name of its own it is copied as written, both keys.
      const plain = [note('prefs: {1: first, "1": second}'), note("prefs: current")];
      expect(propertyBack(story(plain, [0]), plain[1] as string, undefined, all).text).toBe(
        plain[0],
      );
    }
  });

  it("a key written twice in two ways is left, and an empty key is one key", () => {
    for (const [a, b, c] of [
      ['1: a\n"1": q', '1: a\n"1": r', '1: a\n"1": r'],
      ['1: a\n"1": q', '1: a\n"1": r', '1: z\n"1": r'],
    ] as const)
      for (const all of [false, true]) {
        const r = propertyBack(story([a, b, c].map(note), [0]), note(c), undefined, all);
        expect(r.text).toBe(note(c));
        expect(r.parts.map((p) => p.outcome)).toEqual(["left"]);
      }
    for (const all of [false, true]) {
      const v = [note("null: a"), note("null: b")];
      expect(propertyBack(story(v, [0]), v[1] as string, undefined, all).text).toBe(v[0]);
    }
  });

  it("a list only put in another order asks nothing about the field that does come back", () => {
    const v = ["tags: [a, b]\nstatus: draft", "tags: [b, a]\nstatus: done"].map(note);
    const r = back(v, [0]);
    expect(r.text).toBe(note("tags: [b, a]\nstatus: draft"));
    expect(r.exact).toBe(true);
  });

  it("a key that names itself for another is left, and a number as a key is one key", () => {
    const now = note("x: 1\n&k y: 2\nz: *k");
    const r = propertyBack(story([note("x: 1"), now], [0]), now, undefined, true);
    expect(r.parts.find((p) => p.field === "y")?.outcome).toBe("left");
    for (const all of [false, true]) {
      const v = [note("1: a"), note("1: b")];
      expect(propertyBack(story(v, [0]), v[1] as string, undefined, all).text).toBe(v[0]);
    }
  });

  it("a list written as another property's is left as it is, with all it holds", () => {
    const now = note("team: &team [Amy, Cal]\npeople: *team");
    for (const all of [false, true]) {
      const r = propertyBack(
        story([note("people: [Amy, Bob]"), note("people: [Amy]"), now], [0]),
        now,
        undefined,
        all,
      );
      expect(r.text).toBe(now);
      expect(r.parts.map((p) => p.outcome)).toEqual(["left"]);
    }
  });

  it("never changes what another property means by a name it refers to", () => {
    // The old value had such a name of its own: it comes back without it.
    const now = note("name: &person Beth\ncontact: *person");
    const r = back([note("name: Beth\nformer: &person Alice"), note("name: Beth"), now], [0]);
    expect(propertiesOf(r.text)).toEqual({ name: "Beth", former: "Alice", contact: "Beth" });
    // The value there now carries the name another refers to: it is left.
    const named = note("name: &person Beth\ncontact: *person");
    const was = [note("name: Alice"), note("name: Beth"), named];
    for (const all of [false, true]) {
      const l = propertyBack(story(was, [0]), named, undefined, all);
      expect(l.text).toBe(named);
      expect(l.parts.map((p) => p.outcome)).toEqual(["left"]);
    }
    // An old value that referred to a property gone since comes back as what it said.
    const gone = back([note("a: &x Amy\nb: *x"), note("a: &x Amy"), note("c: 1")], [0]);
    expect(propertiesOf(gone.text)).toEqual({ c: 1, b: "Amy" });
  });

  it("properties broken since are left, and say so, so the words can still come back", () => {
    const now = note("status: [unfinished");
    for (const [a, b] of [
      ["status: draft", "status: done"],
      ["tags: [a, b]", "tags: [a]"],
    ] as const)
      for (const all of [false, true]) {
        const r = propertyBack(story([note(a), note(b), now], [0]), now, undefined, all);
        expect(r.text).toBe(now);
        expect(r.parts.map((p) => p.outcome)).toEqual(["left"]);
      }
  });

  it("one value out of a very long list comes back without a table of every pair", () => {
    const list = Array.from({ length: 30_000 }, (_, i) => i);
    const of = (l: number[]): PropStep["before"] => ({ ids: l });
    const some = (l: number[]) => note(`ids: [${l.join(", ")}]`);
    const without = list.filter((i) => i !== 15_000);
    const r = propertyBack(
      [{ before: of(list), after: of(without), chosen: true, beforeText: some(list) }],
      some(without),
    );
    expect(r.parts.map((p) => p.value)).toEqual([15_000]);
    expect(propertiesOf(r.text)).toEqual({ ids: list });
  }, 60_000);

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
