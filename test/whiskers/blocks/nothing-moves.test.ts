// Nothing moves that you did not move (private run notes; 7 December 2026:
// "yes, before the freeze"). The whole kind behind the jumps found by hand (the Enter's new line,
// the first key on an empty item, the dashes of a rule, a rule passed by the cursor): over the
// editor's actions (keys, Enter, an input method, undo and redo, the / menu, the selection bar, a
// right-click, Find, pictures, diagrams, the rail, Dim the rest, a save landing), in every painted
// frame the caret's line and the lines above it stay put, and the lines below move at most once,
// straight to where they settle. A move the user asked for (PageDown, a click elsewhere, Find's
// jump, a link, Back) is one move, then still. The replay cases are the "maybe" rows of
// the replay list, each its note and its step (moves.ts).
//
// Nightly only (its own stage, nothing-moves; out of test:unit). Alone:
// `pnpm exec vitest run test/whiskers/blocks/nothing-moves.test.ts`; some cases: NOTHING_MOVES_ONLY
// set to part of their names; another build of the web app: NOTHING_MOVES_WEB (the replay).
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ENGINE } from "../../engine.ts";
import { type Harness, startHarness, watchedPage } from "../shared/harness.ts";
import { ACTIONS, type Case, NOT_A_MOVE, NOT_REPLAYED, REPLAY, runCase } from "./moves.ts";
import {
  buildReplayWeb,
  clearReplayWebs,
  installSettleStandIn,
  type Judged,
  parentVerdict,
  replayWebs,
  usesStandIn,
} from "./replay.ts";

const ONLY = process.env.NOTHING_MOVES_ONLY;

/**
 * Known failures: real jumps found on main, each with its words, owner and end date. A listed one
 * that stops failing fails the list, so it comes off when its fix merges.
 */
const KNOWN: {
  at: string;
  words: RegExp;
  owner: "A";
  until: string;
  why: string;
  engine?: string;
  /**
   * Fails on some runs only (a timing at a frame's edge): until its end date its absence is no "no
   * longer fails", so a fix that lands before then is not signalled; the log line below says when it
   * did not show. Set it only on a line seen both failing and passing on the same code (the narrow
   * check's nit, 9 December 2026).
   */
  failsOnlySometimes?: boolean;
}[] = [
  {
    at: "Chinese from an input method at a paragraph's end (390)",
    words:
      /\(390\): step 1 \(nihao → 你好\): "(bullet - first item|bullet - second item|Words after, to the end\.)#1", below the caret, moved late, at frame [2-3] \(\d+ ms\), after the key showed at frame 1 /,
    owner: "A",
    until: "2027-01-08",
    why:
      "The check's own limit (Codex's review, 9 December 2026, finding 11, after Day 0): the preedit " +
      "and the commit to 你好 are one step, so the lines below that move when the committed words wrap " +
      "at 390 px read as late by a frame (29.7 px at frame 2, 34 ms; a draft run on the Mac runner). " +
      "Stream A's triage: a known line with an end date, not a skip. It failed one run of two " +
      "(20261209T191008 passed), so it is marked as failing only sometimes.",
    failsOnlySometimes: true,
  },
  {
    at: "row 2: a lone dash after an item",
    // Pinned to the measured move, one move only in its trail (Codex's review, finding 9). It does not
    // match the form with "; with it …" (other lines moving with the caret): that one fails loudly,
    // to be looked at, never hidden (the narrow check's nit).
    words:
      /step 1 \("-"\): the caret's line moved -1[0-3](\.\d)? px at frame [1-3] \(\d+ ms\) \([\d.]+ → [\d.]+ @f\d+ \d+ms\)$/,
    owner: "A",
    until: "2027-01-08",
    why:
      'A lone "-" typed at a line\'s start, a blank line above it (so no setext heading) and an item ' +
      "above that, moves its own line before it is an item: -11.7 px at frame 1 (19 ms) on the " +
      "first run on the Mac runner of 7 December 2026, then -6 px more on the space. The space's move is the " +
      'line becoming an item, allowed once; the "-" move is not (Stream A, 7 December 2026). ' +
      "Second run: 333.9 → 322.2 px at frame 1 (22 ms), and no other line moved with it, so the " +
      "line's own top shifts.",
  },
  {
    at: "a note opening with a diagram",
    // Pinned to what it shows (a draft run on the Mac runner): both lines 165.8 px down at frame 7,
    // one move only in the trail, so a second jump on the same line is not hidden (Codex, finding 9).
    words:
      /opening: "(Last diagram words|Words below the diagram)\.#1" moved 16[3-8]\.\d px in the note after it showed, at frame [5-9] after the note showed \(\d+ ms; [\d.]+ → [\d.]+ @f\d+ \d+ms\)$/,
    owner: "A",
    engine: "chromium",
    until: "2027-01-08",
    why:
      "A jump while loading (rule 17): the line under the diagram stood at 722.4 px, went up to " +
      "590.7 at frame 3 (46 ms), then down to 756.5 at frame 9 (147 ms). The diagram is drawn " +
      "132 px short of its place, then 166 px taller (the Mac runner, 7 December 2026).",
  },
  {
    at: "a note opening with a diagram",
    // The same jump in Safari's engine, pinned the same way; only its frame differs.
    words:
      /opening: "(Last diagram words|Words below the diagram)\.#1" moved 16[3-8]\.\d px in the note after it showed, at frame ([5-9]|[1-5]\d) after the note showed \(\d+ ms; [\d.]+ → [\d.]+ @f\d+ \d+ms\)$/,
    owner: "A",
    engine: "webkit",
    until: "2027-01-08",
    why:
      "The jump of the line above in Safari's engine, on the Linux runner, 21 December 2026: 165.3 px " +
      "in each of four runs, at frames 18, 19, 33 and 33 (563 to 761 ms). How late the diagram is " +
      "drawn depends on the machine, so frames 5 to 59, about a second, count.",
  },
  {
    at: "a letter typed on the line straight under a table",
    words: /step 2 \("x"\): the caret's line moved/,
    owner: "A",
    until: "2027-01-08",
    why:
      "The letter is drawn plain, then pulled into the table as its next row about a second later " +
      "(-108 px at frame 75, 962 ms, no other line moving). Markdown's rule, but it should happen " +
      "at the key, not a second later (Stream A, 7 December 2026; for 0.1.1).",
  },
];

function sortFailures(failures: string[], cases: string[]): string[] {
  const left: string[] = [];
  const hit = new Set<number>();
  for (const f of failures) {
    const k = KNOWN.findIndex(
      (k) =>
        f.startsWith(k.at) &&
        k.words.test(f) &&
        (!k.engine || k.engine === ENGINE) &&
        Date.now() <= Date.parse(`${k.until}T23:59:59Z`),
    );
    if (k >= 0) {
      hit.add(k);
      // Its words in the log, so the known line can be pinned to what it shows.
      console.log(`NOTHING-MOVES known (${KNOWN[k]?.owner}, until ${KNOWN[k]?.until}): ${f}`);
    } else left.push(f);
  }
  KNOWN.forEach((k, i) => {
    if (
      hit.has(i) ||
      !cases.some((c) => c.startsWith(k.at)) ||
      (k.engine && k.engine !== ENGINE) ||
      (k.failsOnlySometimes && Date.now() <= Date.parse(`${k.until}T23:59:59Z`))
    ) {
      if (
        !hit.has(i) &&
        k.failsOnlySometimes &&
        cases.some((c) => c.startsWith(k.at)) &&
        !(k.engine && k.engine !== ENGINE)
      )
        console.log(
          `NOTHING-MOVES known, did not show this run (${k.owner}, until ${k.until}): ${k.at}`,
        );
      return;
    }
    if (Date.now() > Date.parse(`${k.until}T23:59:59Z`))
      left.push(`known failure past its end date (${k.until}, owner ${k.owner}): ${k.at}`);
    else left.push(`known failure no longer fails, take it off the list: ${k.at} ${k.words}`);
  });
  return left;
}

let h: Harness;
beforeAll(async () => {
  h = await startHarness(
    process.env.NOTHING_MOVES_WEB ? { webRoot: process.env.NOTHING_MOVES_WEB } : {},
  );
}, 180_000);
afterAll(async () => {
  await h?.close();
});

async function runAll(
  cases: Case[],
  width: number,
  on: Harness = h,
  opened?: (page: Page) => Promise<void>,
  judged: string[] = [],
): Promise<string[]> {
  const w = await watchedPage(on);
  await opened?.(w.page);
  await w.page.setViewportSize({ width, height: 900 });
  const failures: string[] = [];
  try {
    for (const c of cases) {
      try {
        const steps: string[] = [];
        for (const f of await runCase(on, w, c, steps)) failures.push(`${c.name} (${width}): ${f}`);
        judged.push(...steps.map((s) => `${c.name} (${width}): ${s}`));
      } catch (e) {
        failures.push(`${c.name} (${width}): ${(e as Error).message.split("\n")[0]}`);
      }
    }
  } finally {
    await w.page.close();
  }
  return failures;
}

/** The cases that stand for a replay row: the replay's own, and the actions written for one. */
const ROWED = [...REPLAY, ...ACTIONS.filter((c) => c.row !== undefined)];

const pick = (cases: Case[]) => cases.filter((c) => !ONLY || c.name.includes(ONLY));

describe("nothing moves that you did not move", () => {
  for (const width of [1440, 390]) {
    const cases = pick(width === 1440 ? ACTIONS : ACTIONS.filter((c) => !c.openIsStep && !c.wide));
    if (!cases.length) continue;
    test(`the editor's actions at ${width} px`, async () => {
      const judged: string[] = [];
      const failures = await runAll(cases, width, h, undefined, judged);
      // A run that judged nothing (every case skipped for this engine, or a filter) never passes
      // (Codex's review, finding 10).
      expect(judged.length, "no step judged: nothing was tested").toBeGreaterThan(0);
      expect(
        sortFailures(
          failures,
          cases.map((c) => `${c.name} (${width})`),
        ),
        "run one with NOTHING_MOVES_ONLY=<case>",
      ).toEqual([]);
    }, 600_000);
  }
  // The replay on each fix's parent, where the branch carries their web apps (replay.ts).
  const tally = new Map<number, string>();
  // Main's run of the replay: its failures and the steps it judged, so a parent's move counts only
  // where main judged that step and passed it. Null until main's run has finished.
  let onMain: Judged | null = null;
  const webs = replayWebs().filter(
    (r) => !ONLY || ROWED.some((c) => c.row === r.row && c.name.includes(ONLY)),
  );
  // With the parents here, the action cases that stand for a row run in the replay too, so each row
  // is judged on main and on its parent in one run; nightly, they run in the actions' own test only.
  const replay = pick(webs.length ? ROWED : REPLAY);
  if (replay.length)
    test("the replay: the jumps found by hand, each on its own note", async () => {
      const judged: string[] = [];
      const failures = await runAll(replay, 1440, h, undefined, judged);
      onMain = { failures, judged };
      expect(judged.length, "no step judged: nothing was tested").toBeGreaterThan(0);
      // Which rows fail on main, for the replay's record.
      const rows = [...new Set(replay.map((c) => c.row))];
      for (const row of rows) {
        const names = replay.filter((c) => c.row === row).map((c) => c.name);
        const failed = failures.filter((f) => names.some((n) => f.startsWith(n)));
        console.log(
          `NOTHING-MOVES main row ${row}: ${failed.length ? `FAILS ${JSON.stringify(failed)}` : "passes"}`,
        );
      }
      expect(
        sortFailures(
          failures,
          replay.map((c) => `${c.name} (1440)`),
        ),
      ).toEqual([]);
    }, 600_000);

  // Each row's cases are expected to fail on its parent with a move, and to pass on its fix's own
  // build. The report says what each parent was judged on (parentVerdict): a move seen that the fix
  // took away (CAUGHT), no such move with every step settled (NOT CAUGHT: the check misses it), or
  // unproven (a step that did not settle, a page that never did, or a move on a step the fix or main
  // never judged); a parent whose web app does not build is "not replayed". A parent from before the page's
  // settle signal settles by a stand-in, and the report says so. Reports only: never fails.
  for (const web of webs)
    test(`the replay on row ${web.row}'s parent ${web.parent}`, async () => {
      const built = await buildReplayWeb(web.tgz, web.parent);
      if ("failed" in built) {
        console.log(
          `NOTHING-MOVES parent row ${web.row} ${web.parent}: NOT REPLAYED (did not build: ${built.failed})`,
        );
        tally.set(web.row, "NOT REPLAYED");
        return;
      }
      const head = `NOTHING-MOVES parent row ${web.row} ${web.parent}`;
      const cases = pick(ROWED.filter((c) => c.row === web.row));
      // The fix's own build, run first: a parent's move is a catch only where the fix judged that
      // step and passed it.
      let after: Judged | null = null;
      let afterNote = "the fix not packed";
      if (web.after) {
        const fixBuilt = await buildReplayWeb(web.after.tgz, web.after.fix);
        if ("failed" in fixBuilt) afterNote = `the fix ${web.after.fix} did not build`;
        else {
          const fixed = await startHarness({ webRoot: fixBuilt.dist });
          await installSettleStandIn(fixed.context);
          try {
            const judged: string[] = [];
            const failures = await runAll(cases, 1440, fixed, undefined, judged);
            after = { failures, judged };
            afterNote = `the fix ${web.after.fix}: ${judged.length} steps judged, ${failures.length} faults`;
          } catch (e) {
            afterNote = `the fix ${web.after.fix} never settled: ${(e as Error).message.split("\n")[0]}`;
          } finally {
            await fixed.close();
          }
        }
      }
      const old = await startHarness({ webRoot: built.dist });
      await installSettleStandIn(old.context);
      try {
        let failures: string[];
        let standIn = false;
        try {
          failures = await runAll(cases, 1440, old, async (p) => {
            standIn = await usesStandIn(p);
          });
        } catch (e) {
          console.log(
            `${head}: UNPROVEN (the page never settled: ${(e as Error).message.split("\n")[0]})`,
          );
          tally.set(web.row, "UNPROVEN");
          return;
        }
        const v = parentVerdict(failures, after, onMain);
        tally.set(web.row, v.verdict);
        const on = standIn ? "settled by the stand-in" : "settled by its own signal";
        const why =
          v.verdict === "CAUGHT"
            ? `move seen ${JSON.stringify(v.moves)}`
            : v.verdict === "UNPROVEN"
              ? `${v.unsettled.length ? `did not settle ${JSON.stringify(v.unsettled)}` : ""}${v.notJudged.length ? `${v.unsettled.length ? "; " : ""}moves on steps the fix or main never judged ${JSON.stringify(v.notJudged)}` : ""}`
              : "every step settled, no move seen that the fix took away: the check misses it";
        const notMove = NOT_A_MOVE[web.row];
        console.log(
          `${head}: ${notMove ? `NOT A MOVE (${notMove}; ran: ${v.verdict})` : v.verdict} (${cases.length} cases, ${on}; ${afterNote}; main ${onMain ? "judged" : "not run"}; ${why}${v.alsoAfter.length ? `; also on the fix or main, no catch: ${JSON.stringify(v.alsoAfter)}` : ""}${v.noise.length ? `; ${v.noise.length} request or console lines set aside` : ""})`,
        );
      } finally {
        await old.close();
      }
    }, 900_000);
  if (webs.length)
    afterAll(() => {
      clearReplayWebs();
      console.log(`NOTHING-MOVES rows left out: ${JSON.stringify(NOT_REPLAYED)}`);
      // The record: caught of the moves, the rows that are not a move apart.
      const moves = [...tally].filter(([row]) => !(row in NOT_A_MOVE));
      const of = (v: string) => moves.filter(([, x]) => x === v).map(([r]) => r);
      console.log(
        `NOTHING-MOVES tally: caught ${of("CAUGHT").length} of ${moves.length} moves replayed, of the list's 22 maybe rows (${Object.keys(NOT_REPLAYED).length} cannot run, ${Object.keys(NOT_A_MOVE).length} not a move, the rest not in this run) (caught ${JSON.stringify(of("CAUGHT"))}; missed ${JSON.stringify(of("NOT CAUGHT"))}; unproven ${JSON.stringify(of("UNPROVEN"))}; not built ${JSON.stringify(of("NOT REPLAYED"))}); not a move ${JSON.stringify(Object.keys(NOT_A_MOVE).map(Number))}`,
      );
    });
});
