import { describe, expect, it } from "vitest";
import {
  align,
  changesOf,
  locate,
  placeRemovals,
  reverse,
  type Step,
  describe as words,
} from "./reverse.ts";

/** Apply edits to a text, as the editor or the writer would. */
const apply = (text: string, edits: { from: number; to: number; insert: string }[]) => {
  let out = text;
  for (const e of [...edits].reverse()) out = out.slice(0, e.from) + e.insert + out.slice(e.to);
  return out;
};

const P1 = "We first blamed the pads, which were worn smooth after a month of trials.";
const P2 = "The second trial used new silicone pads and the slipping stopped at once.";
const P3 = "A third trial, with a heavier cup, slipped again at the same angle.";
const P4 = "So the angle matters more than the pads, and the grip force must follow it.";
const LIST = "- Order new silicone pads\n- Measure the angle\n- Try a lighter cup\n";
const NOTE = `# Gripper notes\n\n${P1}\n\n${P2}\n\n${P3}\n\n${P4}\n\n${LIST}\n## Next steps\n\nAsk Sam about the arm.\n`;

describe("undoing a change at the properties' edge (Codex's read, 19 December 2026)", () => {
  it("words put back at the end start a line though others go back higher up", () => {
    const was = "---\ns: ab\nanchor: stable value\n---Hello";
    const now = "---\ns: b\nanchor: stable value\n---";
    const r = reverse([{ before: was, after: now }], now, { parts: "deleted" });
    expect(r.result.endsWith("\n---\nHello")).toBe(true);
  });

  it("a line ending given with its place is not given twice, a block id dropped or not", () => {
    const now = "---\ns: a ^one\n---";
    const r = reverse([{ before: "---\ns: a\n---\nHello ^one", after: "---\ns: a\n---\n" }], now, {
      parts: "deleted",
    });
    expect(r.result.trimEnd()).toBe(`${now}\nHello`);
  });

  it.each([
    ["Windows line ends", "---\r\ns: a\r\n---\r\nHello there, words.", "---\r\ns: a\r\n---"],
    ["plain ones", "---\ns: a\n---\nHello there, words.\n", "---\ns: a\n---"],
    ["a blank line first", "---\ns: a\n---\n\nHello there, words.\n", "---\ns: a\n---"],
    ["two paragraphs", "---\ns: a\n---\nHello there.\n\nMore of it.\n", "---\ns: a\n---"],
  ])("words put back under a closing line that ends the note start a line: %s", (_, was, now) => {
    expect(reverse([{ before: was, after: now }], now).result).toBe(was);
  });

  it.each([
    [
      "a line put in that closed them early, taken out again since",
      "---\na: 1\nb: 2\n---\nTail\n",
      "---\na: 1\n---\nb: 2\n---\nTail\n",
      "---\na: 1\nb: 2\n---\nTail\n",
    ],
    [
      "their closing line taken out",
      "---\rk: v\r---\rBody\r",
      "---\rk: v\rBody\r",
      "---\rk: v\rBody\r",
    ],
  ])("never takes a property or a fence for added words: %s", (_, before, after, now) => {
    expect(reverse([{ before, after }], now, { parts: "all" }).result).toBe(now);
  });
});

describe("putting back what was deleted together", () => {
  it("A reported case: three paragraphs and a list come back in place, later edits kept", () => {
    // One burst: three paragraphs and the list deleted, a sentence added to the paragraph above.
    const after = NOTE.replace(`${P2}\n\n${P3}\n\n${P4}\n\n${LIST}\n`, "").replace(
      P1,
      `${P1} It took a week to see.`,
    );
    // Later: a paragraph added, and another app renamed the heading.
    const now = after
      .replace("Ask Sam about the arm.\n", "Ask Sam about the arm.\n\nAnd about the wrist.\n")
      .replace("## Next steps", "## What next");
    const r = reverse([{ before: NOTE, after }], now);
    expect(r.words).toBe("3 paragraphs and a list");
    expect(r.result).toBe(
      NOTE.replace(P1, `${P1} It took a week to see.`)
        .replace("## Next steps", "## What next")
        .replace("Ask Sam about the arm.\n", "Ask Sam about the arm.\n\nAnd about the wrist.\n"),
    );
    expect(r.exact).toBe(true);
    expect(r.stretches).toHaveLength(1);
    expect(apply(now, r.edits)).toBe(r.result);
  });

  it("a deletion still being made is one click", () => {
    const after = NOTE.replace(`${P2}\n\n${P3}\n\n`, "");
    const r = reverse([{ before: NOTE, after }], after);
    expect(r.exact).toBe(true);
    expect(r.result).toBe(NOTE);
    expect(r.words).toBe("2 paragraphs");
  });

  it("a selection from the middle of one paragraph to the middle of the third is one stretch", () => {
    const cutFrom = NOTE.indexOf("which were worn");
    const cutTo = NOTE.indexOf("slipped again");
    const after = NOTE.slice(0, cutFrom) + NOTE.slice(cutTo);
    const r = reverse([{ before: NOTE, after }], after);
    expect(r.stretches).toHaveLength(1);
    expect(r.exact).toBe(true);
    expect(r.result).toBe(NOTE);
    // After a later edit near the seam, a preview.
    const edited = after.replace("pads, slipped", "pads, and it slipped");
    const again = reverse([{ before: NOTE, after }], edited);
    expect(again.exact).toBe(false);
  });

  it("problem 5: a paragraph put back alone goes after its edited neighbour, not under the title", () => {
    const after = NOTE.replace(`\n\n${P2}\n\n${P3}\n\n${P4}`, "").replace(
      P1,
      `${P1} It took a week.`,
    );
    const changes = changesOf(NOTE, after);
    expect(changes.removed).toHaveLength(1);
    const p4 = NOTE.indexOf(`\n${P4}`);
    const placed = placeRemovals(NOTE, after, after, [{ from: p4, to: p4 + P4.length + 2 }]);
    expect(placed[0]?.status).toBe("after");
    const at = placed[0]?.at as number;
    const result = after.slice(0, at) + (placed[0]?.text as string) + after.slice(at);
    expect(result.indexOf(P4)).toBeGreaterThan(result.indexOf("It took a week."));
    expect(result.indexOf(P4)).toBeLessThan(result.indexOf("- Order"));
  });

  it("a cut from a title's line into a paragraph, and the list after it, puts the paragraph back once (the nightly's fuzz, seed 2180, 11 November 2026)", () => {
    const before =
      "# Note\n\nslip trial order gripper 角度 silicone 垫子 力 0628095.\n\n- order 垫子 force pad cup wrist 抓手 arm06028.\n";
    // From the end of the title's line into the paragraph, then the list.
    const after = "# Note\nsilicone 垫子 力 0628095.\n\n";
    const changes = changesOf(before, after);
    expect(changes.added).toEqual([]);
    expect(changes.removed).toHaveLength(2);
    const r = reverse([{ before, after }], after);
    expect(r.exact).toBe(true);
    expect(r.result).toBe(before);
    expect(r.result.split("silicone 垫子 力 0628095.")).toHaveLength(2);
  });

  it("a word rewritten by keeping some of its letters stays a rewrite, never deletions to put back (Codex review, 11 November 2026)", () => {
    const before = "# Note\n\nID: aXbYcZbcdefQfReS\n";
    const after = "# Note\n\nID: abcdef\n";
    const r = reverse([{ before, after }], after);
    expect(r.result).toBe(after);
  });

  it("two bursts: putting back one leaves the other out", () => {
    const v1 = NOTE;
    const v2 = v1.replace(`${P2}\n\n`, "");
    const v3 = v2.replace(`${P4}\n\n`, "");
    const r = reverse([{ before: v2, after: v3 }], v3);
    expect(r.result).toBe(v2);
    expect(r.result).not.toContain(P2);
  });

  it("put back A, then B on its own later: B lands next to A", () => {
    // B deleted first, then A, in two bursts.
    const v1 = NOTE;
    const v2 = v1.replace(`${P3}\n\n`, ""); // B = P3
    const v3 = v2.replace(`${P2}\n\n`, ""); // A = P2
    const a = reverse([{ before: v2, after: v3 }], v3);
    expect(a.exact).toBe(true);
    const b = reverse([{ before: v1, after: v2 }], a.result);
    expect(b.exact).toBe(true);
    expect(b.result).toBe(v1);
  });

  it("several bursts at once keep their order", () => {
    const v1 = NOTE;
    const v2 = v1.replace(`${P3}\n\n`, "");
    const v3 = v2.replace(`${P2}\n\n`, "");
    const r = reverse(
      [
        { before: v1, after: v2 },
        { before: v2, after: v3 },
      ],
      v3,
    );
    expect(r.exact).toBe(true);
    expect(r.result).toBe(v1);
  });

  it("Chinese: a cut inside paragraphs finds its seam", () => {
    const zh =
      "# 抓手\n\n我们先怪垫子，因为用了一个月后已经磨平了，试验时总是打滑。\n\n第二次试验换了新的硅胶垫，打滑马上就停了。\n\n第三次用了更重的杯子，又在同一个角度打滑。\n";
    const from = zh.indexOf("因为用了");
    const to = zh.indexOf("又在同一个");
    const after = zh.slice(0, from) + zh.slice(to);
    const r = reverse([{ before: zh, after }], after);
    expect(r.exact).toBe(true);
    expect(r.result).toBe(zh);
  });

  it("no sure neighbour among repeated paragraphs: refused, never guessed", () => {
    const t = "TODO\n\nTODO\n\nKeep this one.\n\nTODO\n";
    const after = "TODO\n\nTODO\n\nTODO\n";
    const r = reverse([{ before: t, after }], `${after}\nWritten later.\n`);
    expect(r.stretches[0]?.status).toBe("nowhere");
    expect(r.edits).toEqual([]);
  });

  it("text already in its place is skipped; text elsewhere asks first", () => {
    const after = NOTE.replace(`${P2}\n\n`, "");
    const r = reverse([{ before: NOTE, after }], NOTE);
    expect(r.stretches[0]?.status).toBe("there");
    expect(r.edits).toEqual([]);
    const pasted = `${after}\n${P2}\n`;
    const dup = reverse([{ before: NOTE, after }], pasted);
    expect(dup.stretches[0]?.flag).toBe("duplicate");
    expect(dup.exact).toBe(false);
    expect(dup.edits).toEqual([]);
    const both = reverse([{ before: NOTE, after }], pasted, { also: new Set([0]) });
    expect(both.result.split(P2)).toHaveLength(3);
  });

  it("an id now on another block comes back without it", () => {
    const t = "# A\n\nFirst. ^one\n\nSecond.\n";
    const after = "# A\n\nSecond.\n";
    const now = "# A\n\nSecond. ^one\n";
    const r = reverse([{ before: t, after }], now);
    expect(r.stretches[0]?.flag).toBe("id");
    expect(r.result).toBe("# A\n\nFirst.\n\nSecond. ^one\n");
  });

  it("undoing a change that added two stretches takes both out, and puts rewritten words back", () => {
    const before = NOTE.replace(`${P2}\n\n`, "").replace(`${P4}\n\n`, "");
    const twice = reverse([{ before: NOTE, after: before }], before).result;
    expect(twice).toBe(NOTE);
    const undo = reverse([{ before, after: twice }], twice, { parts: "all" });
    expect(undo.exact).toBe(true);
    expect(undo.result).toBe(before);
    const rewritten = NOTE.replace("worn smooth", "rubbed flat").replace(
      "heavier cup",
      "bigger mug",
    );
    const back = reverse([{ before: NOTE, after: rewritten }], rewritten, { parts: "all" });
    expect(back.result).toBe(NOTE);
  });

  it("a rewrite is undone as one: never half a word taken out with its old words elsewhere", () => {
    const t = "# A\n\nWe drove north along the coast for three long hours that day.\n";
    const after = t.replace("north", "south");
    // A later edit farther along the paragraph.
    const now = after.replace("three long hours", "three hours");
    const r = reverse([{ before: t, after }], now, { parts: "all" });
    expect(r.result).toBe(now.replace("south", "north"));
    // Rewritten again since: the wording now stays, and the reason is given.
    const again = now.replace("south", "east");
    const left = reverse([{ before: t, after }], again, { parts: "all" });
    expect(left.result).toBe(again);
    expect(left.exact).toBe(false);
    expect(left.stretches.every((x) => x.status === "nowhere" && x.reason)).toBe(true);
  });

  it("undoing a rewrite never brings back a block id now on another block", () => {
    const t = "# A\n\nThe first paragraph, long enough to find. ^same\n\nFar away.\n";
    const after = t.replace(" ^same", ",12345");
    const now = after.replace("Far away.", "Far away. ^same");
    const r = reverse([{ before: t, after }], now, { parts: "all" });
    expect(r.result.match(/\^same/g)).toHaveLength(1);
    expect(r.result).toContain("long enough to find.\n");
    expect(r.result).not.toContain(",12345");
    expect(r.stretches.some((x) => x.flag === "id")).toBe(true);
    expect(r.exact).toBe(false);
  });

  it("a paragraph put back on its own never brings back a block id now on another block", () => {
    const t = "# A\n\nFirst part of a paragraph that ends with an id. ^same\n\nOther.\n";
    const after = "# A\n\nFirst part of a paragraph\n\nOther.\n";
    // The seam is edited since, and the id is given to another block.
    const now = "# A\n\nFirst part of the paragraph\n\nOther. ^same\n";
    const r = reverse([{ before: t, after }], now);
    expect(r.stretches[0]?.status).toBe("apart");
    expect(r.result.match(/\^same/g)).toHaveLength(1);
  });

  it("a short paragraph that is already elsewhere asks first, whatever its length", () => {
    const t = "# A\n\nAlpha.\n\nBeta\n\nGamma.\n";
    const after = "# A\n\nAlpha.\n\nGamma.\n";
    const now = "# A\n\nAlpha.\n\nGamma.\n\nBeta\n";
    const r = reverse([{ before: t, after }], now);
    expect(r.stretches[0]?.flag).toBe("duplicate");
    expect(r.exact).toBe(false);
    expect(r.edits).toEqual([]);
  });

  it("undoing a put-back takes out exactly what it added", () => {
    const after = NOTE.replace(`${P2}\n\n${P3}\n\n`, "");
    const putBack = reverse([{ before: NOTE, after }], after).result;
    const undo = reverse([{ before: after, after: putBack }], putBack, { parts: "all" });
    expect(undo.exact).toBe(true);
    expect(undo.result).toBe(after);
  });

  it("CRLF notes take their own line endings", () => {
    const crlf = NOTE.replace(/\n/g, "\r\n");
    const after = crlf.replace(`${P2}\r\n\r\n`, "");
    const r = reverse([{ before: NOTE, after: NOTE.replace(`${P2}\n\n`, "") }], after);
    expect(r.result).toBe(crlf);
  });

  it("a note without a final line break, and a stretch at the very end", () => {
    const t = "# A\n\nOne.\n\nTwo.";
    const r = reverse([{ before: t, after: "# A\n\nOne." }], "# A\n\nOne.");
    expect(r.result).toBe(t);
  });
});

describe("the alignment", () => {
  const pairs = (a: string, b: string) => align(locate(a), locate(b)).map((f) => f.state);
  it("marks the same words once in each sure, repeated ones unsure, gone ones missing", () => {
    expect(pairs("A one.\n\nB two.\n", "B two.\n\nA one.\n")).toEqual(["sure", "sure"]);
    expect(pairs("TODO\n\nX\n", "TODO\n\nTODO\n")).toEqual(["unsure", "missing"]);
  });
  it("an edited block whose match is clear is sure; two near matches are not", () => {
    expect(pairs(`${P1}\n`, `${P1} More.\n`)).toEqual(["sure"]);
    expect(pairs(`${P1}\n`, `${P1} More.\n\n${P1} Else.\n`)).toEqual(["unsure"]);
  });
});

describe("in words", () => {
  it("names kinds and counts", () => {
    const after = NOTE.replace(`${P2}\n\n${P3}\n\n${P4}\n\n${LIST}\n`, "");
    expect(words(NOTE, changesOf(NOTE, after).removed)).toBe("3 paragraphs and a list");
    const cut = NOTE.replace("which were worn smooth ", "");
    expect(words(NOTE, changesOf(NOTE, cut).removed)).toBe("“which were worn smooth”");
  });
});

/** A seeded random number generator, so a failure can be run again. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const WORDS =
  "gripper pad angle force cup trial slip arm wrist silicone measure order weight 抓手 垫子 角度 力 杯子".split(
    " ",
  );

function randomNote(r: () => number): string {
  const blocks: string[] = ["# Note"];
  const n = 3 + Math.floor(r() * 12);
  for (let i = 0; i < n; i++) {
    const k = r();
    const sentence = () =>
      `${Array.from({ length: 4 + Math.floor(r() * 10) }, () => WORDS[Math.floor(r() * WORDS.length)]).join(" ")} ${i}${Math.floor(r() * 1e6)}.`;
    if (k < 0.6) blocks.push(sentence());
    else if (k < 0.75) blocks.push(`## ${sentence()}`);
    else if (k < 0.9)
      blocks.push(
        Array.from({ length: 1 + Math.floor(r() * 4) }, () => `- ${sentence()}`).join("\n"),
      );
    else blocks.push(`\`\`\`\n${sentence()}\n\n${sentence()}\n\`\`\``);
  }
  return `${blocks.join("\n\n")}\n`;
}

/** Delete one random stretch: whole lines, or from inside one paragraph to inside another. */
function randomDeletion(text: string, r: () => number): string {
  const start = 5 + Math.floor(r() * (text.length - 5));
  const len = 1 + Math.floor(r() * Math.min(300, text.length - start));
  if (r() < 0.5) {
    // Whole lines.
    const a = text.lastIndexOf("\n", start) + 1;
    let b = text.indexOf("\n", start + len);
    b = b < 0 ? text.length : b + 1;
    return text.slice(0, a) + text.slice(b);
  }
  return text.slice(0, start) + text.slice(start + len);
}

function randomEdit(text: string, r: () => number): string {
  const at = Math.floor(r() * text.length);
  const k = r();
  if (k < 0.4)
    return `${text.slice(0, at)} ${WORDS[Math.floor(r() * WORDS.length)]}${text.slice(at)}`;
  if (k < 0.6)
    return text.slice(0, at) + text.slice(Math.min(text.length, at + 1 + Math.floor(r() * 20)));
  if (k < 0.7) return `${text}\n新的段落 ${Math.floor(r() * 1e6)}。\n`;
  if (k < 0.8) {
    // Paste a copy of some of the text somewhere else.
    const from = Math.floor(r() * text.length);
    const piece = text.slice(from, from + 1 + Math.floor(r() * 60));
    return text.slice(0, at) + piece + text.slice(at);
  }
  // Move a line.
  const lines = text.split("\n");
  const [moved] = lines.splice(Math.floor(r() * lines.length), 1);
  lines.splice(Math.floor(r() * lines.length), 0, moved as string);
  return lines.join("\n");
}

describe("fuzz: random deletions in bursts, later edits, then a put-back", {
  // The nightly asks for many more seeds (FUZZ_SEEDS): the limit grows with them.
  timeout: 120_000 * Math.max(1, Number(process.env.FUZZ_SEEDS ?? 0) / 600),
}, () => {
  it("never loses current text, never puts anything back twice, keeps exact stretches in order", () => {
    let exactCount = 0;
    for (let seed = 1; seed <= Number(process.env.FUZZ_SEEDS ?? 1500); seed++) {
      const r = rng(seed);
      const versions = [randomNote(r)];
      const bursts = 1 + Math.floor(r() * 3);
      for (let b = 0; b < bursts; b++) {
        let v = versions[versions.length - 1] as string;
        const cuts = 1 + Math.floor(r() * 2);
        for (let c = 0; c < cuts && v.length > 20; c++) v = randomDeletion(v, r);
        versions.push(v);
      }
      let now = versions[versions.length - 1] as string;
      const later = r() < 0.5 ? 0 : 1 + Math.floor(r() * 3);
      for (let e = 0; e < later; e++) now = randomEdit(now, r);
      const pick = Math.floor(r() * bursts);
      const step: Step = { before: versions[pick] as string, after: versions[pick + 1] as string };
      const res = reverse([step], now);
      const ctx = `seed ${seed}`;
      // Only insertions: everything in the note now is still there, in order.
      for (const e of res.edits) expect(e.to, ctx).toBe(e.from);
      expect(apply(now, res.edits), ctx).toBe(res.result);
      // Each stretch at most once.
      const included = res.stretches.filter((s) => s.included);
      expect(res.edits.length, ctx).toBeLessThanOrEqual(included.length);
      for (const s of res.stretches)
        if (s.status === "nowhere" || s.status === "there") expect(s.included, ctx).toBe(false);
      // Nothing changed since and all exact: the version before, byte for byte.
      if (later === 0 && pick === bursts - 1 && res.exact) {
        exactCount++;
        expect(res.result, ctx).toBe(step.before);
      }
      // Exact stretches keep their order from the version before.
      const exact = res.stretches.filter((s) => s.included && s.status === "exact");
      for (let k = 1; k < exact.length; k++)
        expect((exact[k] as { at: number }).at, ctx).toBeGreaterThanOrEqual(
          (exact[k - 1] as { at: number }).at,
        );
      // Every stretch placed with less certainty says why.
      for (const s of res.stretches)
        if (s.status !== "exact" && s.status !== "there") expect(s.reason, ctx).toBeTruthy();
    }
    expect(exactCount).toBeGreaterThan(200);
  });

  it("several bursts at once: the same, and the latest ones put back give the version before them", () => {
    let whole = 0;
    for (let seed = 1; seed <= Number(process.env.FUZZ_SEEDS ?? 600); seed++) {
      const r = rng(seed * 7919);
      const versions = [randomNote(r)];
      const bursts = 2 + Math.floor(r() * 3);
      for (let b = 0; b < bursts; b++)
        versions.push(randomDeletion(versions[versions.length - 1] as string, r));
      let now = versions[versions.length - 1] as string;
      const later = r() < 0.5 ? 0 : 1 + Math.floor(r() * 2);
      for (let e = 0; e < later; e++) now = randomEdit(now, r);
      const first = Math.floor(r() * bursts);
      const steps: Step[] = [];
      for (let b = first; b < bursts; b++)
        steps.push({ before: versions[b] as string, after: versions[b + 1] as string });
      const res = reverse(steps, now);
      const ctx = `seed ${seed}`;
      for (const e of res.edits) expect(e.to, ctx).toBe(e.from);
      expect(apply(now, res.edits), ctx).toBe(res.result);
      if (later === 0 && res.exact) {
        whole++;
        expect(res.result, ctx).toBe(versions[first]);
      }
    }
    expect(whole).toBeGreaterThan(100);
  });

  it("undoing a whole change on the note it left gives the version before it, or says why not", () => {
    let whole = 0;
    for (let seed = 1; seed <= Number(process.env.FUZZ_SEEDS ?? 600); seed++) {
      const r = rng(seed * 104729);
      const before = randomNote(r);
      let after = before;
      const edits = 1 + Math.floor(r() * 3);
      for (let e = 0; e < edits; e++)
        after = r() < 0.5 ? randomDeletion(after, r) : randomEdit(after, r);
      const res = reverse([{ before, after }], after, { parts: "all" });
      const ctx = `seed ${seed}`;
      expect(apply(after, res.edits), ctx).toBe(res.result);
      if (res.exact && !res.properties) {
        whole++;
        expect(res.result, ctx).toBe(before);
      }
    }
    expect(whole).toBeGreaterThan(300);
  });
});
