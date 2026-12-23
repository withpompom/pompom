// What a parent's replay is judged on (replay.ts, parentVerdict): only a move the fix's own build took
// away is a catch. The first replay (the Mac runner, 8 December 2026) called four parents "CAUGHT" on a 403
// from today's server alone; the recheck of 9 December 2026 (finding 6) asked that a catch prove the
// row's own fix made the difference, on steps the fix and main truly judged.
import { describe, expect, test } from "vitest";
import { type Judged, parentVerdict, stepOf } from "./replay.ts";

const c = "row 20: a letter after the jump past a table (1440)";
/** A build that judged these steps of the case and saw nothing wrong. */
const passed = (...steps: string[]): Judged => ({
  failures: [],
  judged: steps.map((s) => `${c}: ${s}`),
});
const ALL = passed('step 1 ("-")', 'step 2 (" ")', 'step 4 ("a")', "step 1 (PageDown)", "opening");

describe("parentVerdict", () => {
  test("a failed request and its console line alone are no catch", () => {
    const v = parentVerdict(
      [
        `${c}: status 403: http://127.0.0.1:57445/api/capture/list`,
        `${c}: console: Failed to load resource: the server responded with a status of 403 (Forbidden)`,
      ],
      ALL,
      ALL,
    );
    expect(v.verdict).toBe("NOT CAUGHT");
    expect(v.noise).toHaveLength(2);
  });

  test("a move the fix's build took away is a catch, whatever noise is beside it", () => {
    const move = `${c}: step 4 ("a"): the caret's line moved 18 px at frame 1 (21 ms) (307.1 → 325.1 @f1 21ms)`;
    const v = parentVerdict(
      [move, `${c}: status 403: http://127.0.0.1:1/api/capture/list`],
      ALL,
      ALL,
    );
    expect(v.verdict).toBe("CAUGHT");
    expect(v.moves).toEqual([move]);
  });

  test("the judge's other kinds of move count too", () => {
    for (const [f, step] of [
      [
        'step 2 (" "): "Last words.#1" moved 2 times on the screen after a move asked for (…)',
        'step 2 (" ")',
      ],
      ["step 1 (PageDown): the window scrolled 2 times", "step 1 (PageDown)"],
      ["step 1 (PageDown): the window scrolled, where nothing may move", "step 1 (PageDown)"],
      ['step 4 ("a"): the caret\'s line ended out of the window (top 1300 px)', 'step 4 ("a")'],
      [
        'opening: "Last words.#1" moved 30 px in the note after it showed, at frame 4 (60 ms; …)',
        "opening",
      ],
    ] as const)
      expect(parentVerdict([`${c}: ${f}`], passed(step), passed(step)).verdict).toBe("CAUGHT");
  });

  test("a move the fix's build shows too is no catch: the fix did not take it away (rows 6 and 7)", () => {
    const parent = `${c}: step 1 ("-"): the caret's line moved -11.7 px at frame 1 (19 ms) (…)`;
    const onFix = `${c}: step 1 ("-"): the caret's line moved -11.7 px at frame 1 (20 ms) (…)`;
    const after: Judged = {
      failures: [onFix],
      judged: [`${c}: step 1 ("-")`, `${c}: step 2 (" ")`],
    };
    const v = parentVerdict([parent], after, after);
    expect(v.verdict).toBe("NOT CAUGHT");
    expect(v.alsoAfter).toEqual([parent]);
    // Another step of the same case, passed on the fix, still counts.
    const other = `${c}: step 2 (" "): the caret's line moved 9 px late, at frame 5 (…)`;
    expect(parentVerdict([parent, other], after, after).moves).toEqual([other]);
  });

  test("a move main shows in the same case and step is no catch either (finding 6)", () => {
    const parent = `${c}: step 1 ("-"): the caret's line moved -11.7 px at frame 1 (19 ms) (…)`;
    const main: Judged = {
      failures: [`${c}: step 1 ("-"): the caret's line moved -6 px at frame 1 (18 ms) (…)`],
      judged: [`${c}: step 1 ("-")`],
    };
    const v = parentVerdict([parent], ALL, main);
    expect(v.verdict).toBe("NOT CAUGHT");
    expect(v.alsoAfter).toEqual([parent]);
  });

  test("a move on a step the fix never judged is unproven, never a catch (the recheck's finding 6)", () => {
    const move = `${c}: step 4 ("a"): the caret's line moved 18 px at frame 1 (21 ms) (…)`;
    // The fix's build did not build or never ran: nothing judged.
    expect(parentVerdict([move], null, ALL).verdict).toBe("UNPROVEN");
    // The fix's case stopped before step 4, or threw (no step judged), or a filter left it out.
    const v = parentVerdict([move], passed('step 1 ("-")', 'step 2 (" ")'), ALL);
    expect(v.verdict).toBe("UNPROVEN");
    expect(v.notJudged).toEqual([move]);
    // A move with no step (a whole case throwing on the parent) cannot be matched: unproven.
    expect(parentVerdict([`${c}: the scrolled page moved away`], ALL, ALL).verdict).toBe(
      "UNPROVEN",
    );
  });

  test("a caret line not drawn is a measuring gap on an older page, not a catch (finding 6)", () => {
    const v = parentVerdict(
      [`${c}: step 1 (x): the caret's line was not drawn on 3 of 9 frames`],
      ALL,
      ALL,
    );
    expect(v.verdict).toBe("UNPROVEN");
  });

  test("stepOf: the case and the step of a failure, a case name's own brackets kept", () => {
    expect(
      stepOf('row 18: blank lines (1) then a list (1440): step 3 (ArrowDown): "x" moved'),
    ).toBe("row 18: blank lines (1) then a list (1440): step 3 (ArrowDown)");
    expect(stepOf(`${c}: opening: the note never showed "x"`)).toBe(`${c}: opening`);
    expect(stepOf(`${c}: step 2 (the menu shows): the set-up failed: timeout`)).toBe(
      `${c}: step 2 (the menu shows)`,
    );
    expect(stepOf(`${c}: status 403: x`)).toBeNull();
  });

  test("a step that did not settle leaves the row unproven, never a miss", () => {
    const v = parentVerdict(
      [
        `${c}: step 2 (Enter): page.evaluate: Error: the stand-in settle: not quiet within 10000 ms`,
      ],
      ALL,
      ALL,
    );
    expect(v.verdict).toBe("UNPROVEN");
  });

  test("nothing at all is a miss", () => {
    expect(parentVerdict([], ALL, ALL).verdict).toBe("NOT CAUGHT");
  });
  test("a catch needs main to have judged the step too; main not run, or stopped early, is unproven (Codex's finding 1)", () => {
    const move = `${c}: step 4 ("a"): the caret's line moved 18 px at frame 1 (21 ms) (…)`;
    expect(parentVerdict([move], ALL, null).verdict).toBe("UNPROVEN");
    expect(parentVerdict([move], ALL, { failures: [], judged: [] }).verdict).toBe("UNPROVEN");
    expect(parentVerdict([move], ALL, passed('step 1 ("-")')).notJudged).toEqual([move]);
    expect(parentVerdict([move], ALL, ALL).verdict).toBe("CAUGHT");
  });

  test("an exception whose words hold \"moved\" is no move: only the judge's own sentences count (Codex's finding 2)", () => {
    for (const f of [
      'step 4 ("a"): page.evaluate: Error: node was removed from the document',
      'step 4 ("a"): the set-up failed: the line moved away before the click',
      'step 4 ("a"): the save did not land: not settled within 10000 ms',
      "step 4 (\"a\"): the caret's line was not drawn on the step's last frame",
    ])
      expect(parentVerdict([`${c}: ${f}`], ALL, ALL).verdict, f).toBe("UNPROVEN");
  });
});
