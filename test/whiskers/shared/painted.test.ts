// The "nothing moves" rule over painted frames (painted.ts), judged on made-up frames: what it lets
// through and what it catches, without a browser.
import { describe, expect, test } from "vitest";
import { type Frame, judge, MOVE_FAULT, moves, trail } from "./painted.ts";

/** A frame from line tops in the note (card at 100 on the screen, unless scrolled). */
const frame = (
  t: number,
  lines: Record<string, number>,
  caret: number | null,
  scroll = 0,
): Frame => ({
  t,
  scroll,
  card: 100 - scroll,
  caret: caret === null ? null : caret + 100 - scroll,
  height: 900,
  lines: Object.fromEntries(Object.entries(lines).map(([k, y]) => [k, y + 100 - scroll])),
});

const NOTE = { "Above#1": 0, "Caret#1": 30, "Below#1": 60, "Last#1": 90 };
const still = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => frame((from + i) * 16, NOTE, 30));

describe("moves", () => {
  test("counts each time a series leaves where it last stood", () => {
    expect(moves([1, 1, 1.5, 1])).toBe(0);
    expect(moves([1, 20, 20, 20])).toBe(1);
    expect(moves([1, 20, 1])).toBe(2);
    // A slow drift, a pixel a frame, counts too.
    expect(moves([0, 1, 2, 3, 4, 5, 6])).toBe(2);
    expect(moves([null, 5, null, 5])).toBe(0);
  });

  test("trail: where a series settled, with the frame and the time, for a fault's evidence", () => {
    expect(trail([120, 120, 84, 84, 120], [0, 16, 33, 50, 66])).toBe(
      "120 → 84 @f2 33ms → 120 @f4 66ms",
    );
    expect(trail([null, 5, 5], [0, 16, 33])).toBe("5");
  });
});

describe("judge", () => {
  test("nothing moving passes", () => {
    expect(judge(still(10), 2, { caret: "still" })).toEqual([]);
  });

  test("too few frames, or no frame before the step, is a fault of its own", () => {
    expect(judge(still(4), 2, { caret: "still" })[0]).toMatch(/only 2 frames/);
    expect(judge(still(10), 0, { caret: "still" })[0]).toMatch(/no frame before/);
  });

  test("frames out of time order (two readers at once) are a fault of their own, never timed", () => {
    // A reader left from the step before pushes frames timed from its own start among this one's:
    // an arrow's move in the first frame then read as 325 ms late (the Mac runner, 7 December 2026).
    const f = still(10);
    f[3] = frame(341, NOTE, 30);
    const faults = judge(f, 2, { caret: "once" });
    expect(faults).toEqual(["the frames are out of time order at frame 4: two readers wrote them"]);
  });

  test("a line above the caret off by 3 px for one frame fails, naming the frame", () => {
    const f = still(10);
    f[4] = frame(64, { ...NOTE, "Above#1": 3 }, 30);
    const faults = judge(f, 2, { caret: "still" });
    expect(faults).toHaveLength(1);
    expect(faults[0]).toMatch(/"Above#1", at or above the caret, moved 3 px at frame 3/);
  });

  test("the caret's line moving under a key that should leave it fails (the first-key jump)", () => {
    const f = still(10);
    for (let i = 3; i < 10; i++) f[i] = frame(i * 16, { ...NOTE, "Caret#1": 22 }, 22);
    const faults = judge(f, 2, { caret: "still" });
    expect(faults.some((x) => /the caret's line moved -8 px at frame 2/.test(x))).toBe(true);
  });

  test("a line below moving once to where it settles passes; back and forth fails", () => {
    const once = still(10);
    for (let i = 3; i < 10; i++)
      once[i] = frame(i * 16, { ...NOTE, "Below#1": 90, "Last#1": 120 }, 30);
    expect(judge(once, 2, { caret: "still" })).toEqual([]);
    const twice = still(10);
    twice[3] = frame(48, { ...NOTE, "Below#1": 90 }, 30);
    const faults = judge(twice, 2, { caret: "still" });
    expect(faults).toEqual([expect.stringMatching(/"Below#1", below the caret, moved 2 times/)]);
  });

  test("a line below drifting a frame at a time to its place fails: not straight there", () => {
    const f = still(3);
    for (let i = 1; i <= 8; i++)
      f.push(frame((2 + i) * 16, { ...NOTE, "Below#1": 60 + i * 1.5 }, 30));
    expect(judge(f, 2, { caret: "still" })[0]).toMatch(
      /"Below#1", below the caret, moved \d times/,
    );
  });

  test("Enter: the caret goes to the next line once; going there twice fails", () => {
    const f = still(3);
    for (let i = 3; i < 10; i++)
      f.push(frame(i * 16, { ...NOTE, "Below#1": 90, "Last#1": 120 }, 60));
    expect(judge(f, 2, { caret: "once" })).toEqual([]);
    const back = still(3);
    back.push(frame(48, NOTE, 60), frame(64, NOTE, 30), frame(80, NOTE, 60), frame(96, NOTE, 60));
    expect(judge(back, 2, { caret: "once" })).toContainEqual(
      expect.stringMatching(/^the caret's line moved 3 times \(/),
    );
  });

  test("an arrow, no words changed: the caret goes once and nothing below moves, even once (rows 8, 15, 18)", () => {
    // The caret goes down a line; a rule's dashes shown on it push the lines below 20 px, once.
    const f = still(3);
    for (let i = 3; i < 10; i++)
      f.push(frame(i * 16, { ...NOTE, "Below#1": 60, "Last#1": 110 }, 60));
    // An edit may move the lines below once; a cursor's move may not.
    expect(judge(f, 2, { caret: "once" })).toEqual([]);
    expect(judge(f, 2, { caret: "once", belowHeld: true })).toEqual([
      expect.stringMatching(
        /^"Last#1", below the caret, moved 20 px at frame 2 \(\d+ ms\), where nothing below may move/,
      ),
    ]);
    // The caret going down with nothing else moving passes.
    const quiet = still(3);
    for (let i = 3; i < 10; i++) quiet.push(frame(i * 16, NOTE, 60));
    expect(judge(quiet, 2, { caret: "once", belowHeld: true })).toEqual([]);
  });

  test("Enter splitting the caret's line: its words go down once; a line above moving still fails", () => {
    // "Caret" split into "Car" (staying) and "et" (going down with the caret).
    const split = { "Above#1": 0, "Car#1": 30, "et#1": 60, "Below#1": 90, "Last#1": 120 };
    const f = still(3);
    for (let i = 3; i < 10; i++) f.push(frame(i * 16, split, 60));
    expect(judge(f, 2, { caret: "once", ownLine: true })).toEqual([]);
    f[6] = frame(96, { ...split, "Above#1": 4 }, 60);
    expect(judge(f, 2, { caret: "once", ownLine: true })).toEqual([
      expect.stringMatching(/"Above#1", at or above the caret, moved 4 px at frame 5/),
    ]);
  });

  test("Enter at a line's end leaves its words as they were, so that line stays held (finding 3)", () => {
    // The line Enter was pressed on jumping 18 px up, once, with its words unchanged, fails.
    const f = still(3);
    for (let i = 3; i < 10; i++)
      f.push(frame(i * 16, { ...NOTE, "Caret#1": 12, "New#1": 60, "Below#1": 90 }, 60));
    expect(judge(f, 2, { caret: "once", ownLine: true })).toContainEqual(
      expect.stringMatching(/"Caret#1", at or above the caret, moved -18 px/),
    );
    // An arrow down holds the line it leaves too.
    const arrow = still(3);
    for (let i = 3; i < 10; i++) arrow.push(frame(i * 16, { ...NOTE, "Caret#1": 60 }, 60));
    expect(judge(arrow, 2, { caret: "once" })).toContainEqual(
      expect.stringMatching(/"Caret#1", at or above the caret, moved 30 px/),
    );
  });

  test("a line changing kind: its own line may move once; moving again fails", () => {
    const f = still(3);
    for (let i = 3; i < 10; i++) f.push(frame(i * 16, { ...NOTE, "Caret#1": 48 }, 48));
    expect(judge(f, 2, { caret: "once", ownLine: true, kind: true })).toEqual([]);
    f[7] = frame(112, { ...NOTE, "Caret#1": 30 }, 30);
    expect(judge(f, 2, { caret: "once", ownLine: true, kind: true }).length).toBeGreaterThan(0);
  });

  test("a move allowed at the key comes with the key's own change; later, it is late", () => {
    // The key shows in its first frame (a new word); the line moves in that frame: at the key.
    const typed = { ...NOTE, "x#1": 30 };
    const prompt = still(3);
    for (let i = 3; i < 10; i++) prompt.push(frame(i * 16, { ...typed, "Caret#1": 48 }, 48));
    expect(judge(prompt, 2, { caret: "once", ownLine: true, kind: true })).toEqual([]);
    // The word shows at frame 2, the line moves at frame 6: late.
    const late = still(3);
    for (let i = 3; i < 7; i++) late.push(frame(i * 16, typed, 30));
    for (let i = 7; i < 12; i++) late.push(frame(i * 16, { ...typed, "Caret#1": -78 }, -78));
    expect(judge(late, 2, { caret: "once", ownLine: true, kind: true })).toEqual([
      expect.stringMatching(
        /the caret's line moved -108 px late, at frame 6 \(96 ms\), after the key showed at frame 2/,
      ),
    ]);
    // No word changes (an arrow): within 100 ms is at the key, past it is late.
    const slow = still(3);
    for (let i = 3; i < 12; i++) slow.push(frame(i * 16, NOTE, 30));
    for (let i = 12; i < 16; i++) slow.push(frame(i * 16, NOTE, 60));
    expect(judge(slow, 2, { caret: "once" })[0]).toMatch(
      /moved 30 px late, at frame 11 \(176 ms\)/,
    );
  });

  test("a scroll moves nothing in the note; scrolling twice fails", () => {
    const f = still(3);
    for (let i = 3; i < 10; i++) f.push(frame(i * 16, NOTE, 30, 40));
    expect(judge(f, 2, { caret: "still" })).toEqual([]);
    f[5] = frame(80, NOTE, 30, 20);
    expect(judge(f, 2, { caret: "still" })).toContain("the window scrolled 3 times");
  });

  test("a caret ending out of the window fails", () => {
    const f = still(3);
    for (let i = 3; i < 10; i++) f.push(frame(i * 16, NOTE, 30, -900));
    expect(judge(f, 2, { caret: "still" }).some((x) => /out of the window/.test(x))).toBe(true);
  });

  test("a move asked for: everything once, then still; a second move fails", () => {
    const f = still(3);
    for (let i = 3; i < 10; i++)
      f.push(
        frame(i * 16, { "Above#1": -300, "Caret#1": -270, "Below#1": -240, "Last#1": -210 }, 5),
      );
    expect(judge(f, 2, { caret: "any", asked: true })).toEqual([]);
    f[6] = frame(96, { "Above#1": -250, "Caret#1": -220, "Below#1": -190, "Last#1": -160 }, 5);
    expect(judge(f, 2, { caret: "any", asked: true }).length).toBeGreaterThan(0);
  });

  test("a line the step rewrites is left out of the held lines", () => {
    const f = still(3);
    for (let i = 3; i < 10; i++) f.push(frame(i * 16, { ...NOTE, "Above#1": 8 }, 30));
    expect(judge(f, 2, { caret: "still" }).length).toBeGreaterThan(0);
    expect(judge(f, 2, { caret: "still", rewrites: ["Above"] })).toEqual([]);
  });

  test('caret "any" not asked for frees the caret\'s line only: a line above moving once fails (finding 1)', () => {
    // A right-click's card pushing the line above the caret down 20 px, once, and leaving it there.
    const f = still(3);
    for (let i = 3; i < 10; i++) f.push(frame(i * 16, { ...NOTE, "Above#1": 20 }, 30));
    expect(judge(f, 2, { caret: "any" })).toEqual([
      expect.stringMatching(/"Above#1", at or above the caret, moved 20 px/),
    ]);
    // Asked for, it is one move of everything: allowed.
    expect(judge(f, 2, { caret: "any", asked: true })).toEqual([]);
    // The caret's line itself may go anywhere.
    const caret = still(3);
    for (let i = 3; i < 10; i++) caret.push(frame(i * 16, NOTE, 90));
    expect(judge(caret, 2, { caret: "any" })).toEqual([]);
  });

  test("a line below moving once, but late, fails (finding 4)", () => {
    // Words typed show at frame 1; a table below grows 6 px a second later.
    const typed = { ...NOTE, "Caret more#1": 30 };
    const f = still(3);
    for (let i = 3; i < 60; i++) f.push(frame(i * 16, typed, 30));
    for (let i = 60; i < 66; i++) f.push(frame(i * 16, { ...typed, "Last#1": 96 }, 30));
    expect(judge(f, 2, { caret: "still" })).toEqual([
      expect.stringMatching(
        /"Last#1", below the caret, moved late, at frame 59 \(944 ms\), after the key showed at frame 2 /,
      ),
    ]);
    // With the key, it is allowed once.
    const prompt = still(3);
    for (let i = 3; i < 10; i++) prompt.push(frame(i * 16, { ...typed, "Last#1": 96 }, 30));
    expect(judge(prompt, 2, { caret: "still" })).toEqual([]);
  });

  test("the whole card moving with no scroll is a move in the note (finding 5)", () => {
    // A bar above the card grows 40 px: every line goes down on the screen, the scroll stays.
    const f = still(3);
    const down = (y: number) => y + 40;
    for (let i = 3; i < 10; i++) {
      const g = frame(i * 16, NOTE, 30);
      g.card += 40;
      g.caret = down(g.caret as number);
      g.lines = Object.fromEntries(Object.entries(g.lines).map(([k, y]) => [k, down(y)]));
      f.push(g);
    }
    expect(judge(f, 2, { caret: "still" }).some((x) => /moved 40 px/.test(x))).toBe(true);
  });

  test("a note opening: judged from its first frame; each line then held where it first stands (finding 2)", () => {
    // The note before has "Last#1" too: it is never compared with the new note's.
    const before = [
      frame(0, { "Old#1": 0, "Last#1": 400 }, null),
      frame(16, { "Old#1": 0, "Last#1": 400 }, null),
    ];
    const shows = { "Title#1": 0, "Words#1": 30, "Last#1": 90 };
    const quiet = [...before];
    for (let i = 2; i < 10; i++) quiet.push(frame(i * 16, shows, null));
    expect(judge(quiet, 1, { caret: "any", asked: true, from: "Title" })).toEqual([]);
    // A picture loading pushes "Last#1" down 60 px after the note showed: a jump (rule 17).
    const loads = [...quiet.slice(0, 5)];
    for (let i = 5; i < 12; i++) loads.push(frame(i * 16, { ...shows, "Last#1": 150 }, null));
    expect(judge(loads, 1, { caret: "any", asked: true, from: "Title" })).toEqual([
      expect.stringMatching(/"Last#1" moved 60 px in the note after it showed, at frame 3/),
    ]);
    // A line that comes into view later is held from where it first shows.
    const later = [...quiet];
    for (let i = 10; i < 14; i++) later.push(frame(i * 16, { ...shows, "Far#1": 800 }, null));
    later.push(frame(14 * 16, { ...shows, "Far#1": 820 }, null));
    expect(judge(later, 1, { caret: "any", asked: true, from: "Title" })[0]).toMatch(
      /"Far#1" moved 20 px in the note after it showed/,
    );
    // A Back (the note shown before the step) that puts the place back scrolls once: nothing moves
    // in the note.
    const back = [frame(0, shows, null), frame(16, { "Old#1": 0 }, null)];
    for (let i = 2; i < 5; i++) back.push(frame(i * 16, shows, null));
    for (let i = 5; i < 10; i++) back.push(frame(i * 16, shows, null, 500));
    expect(judge(back, 1, { caret: "any", asked: true, from: "Title" })).toEqual([]);
    expect(judge(back, 1, { caret: "any", asked: true, from: "Nothing" })).toEqual([
      'the note never showed "Nothing"',
    ]);
  });
  test("Back: the caret ends in view if it was in view when the note was left", () => {
    const shows = { "Title#1": 0, "Words#1": 30 };
    const run = (leftAt: number, endAt: number) => {
      const f = [0, 1, 2].map((i) => frame(i * 16, shows, leftAt));
      f.push(frame(48, { "Other#1": 0 }, 0), frame(64, { "Other#1": 0 }, 0));
      for (let i = 5; i < 11; i++) f.push(frame(i * 16, shows, endAt));
      return judge(f, 5, { caret: "any", asked: true, from: "Title" });
    };
    expect(run(30, 30)).toEqual([]);
    expect(run(30, 2000)).toEqual([
      expect.stringMatching(
        /ended out of the window \(top 2100 px of 900; when the note was left it stood at 130 px\)/,
      ),
    ]);
    // Out of view when left: Back has no place in view to put back.
    expect(run(1500, 2000)).toEqual([]);
  });
  test("caret \"any\", not asked: the caret's own line, the caret still on it, moves once at the key or fails (the recheck's 1a)", () => {
    // A card opening inline pushes the caret's line down 20 px, once, 800 ms late: the caret stays on it.
    const late = still(3);
    for (let i = 3; i < 50; i++) late.push(frame(i * 16, NOTE, 30));
    for (let i = 50; i < 56; i++)
      late.push(frame(i * 16, { ...NOTE, "Caret#1": 50, "Below#1": 80, "Last#1": 110 }, 50));
    expect(
      judge(late, 2, { caret: "any" }).some((x) =>
        /"Caret#1", below the caret, moved late/.test(x),
      ),
    ).toBe(true);
    // The same move at the key passes.
    const now = still(3);
    for (let i = 3; i < 10; i++)
      now.push(frame(i * 16, { ...NOTE, "Caret#1": 50, "Below#1": 80, "Last#1": 110 }, 50));
    expect(judge(now, 2, { caret: "any" })).toEqual([]);
    // The caret leaving the line frees it: Escape putting the caret on a far match, the line it left
    // moving late once (a bar closing above) is not the caret's.
    const leaves = still(3);
    for (let i = 3; i < 50; i++) leaves.push(frame(i * 16, NOTE, 90));
    for (let i = 50; i < 56; i++) leaves.push(frame(i * 16, { ...NOTE, "Caret#1": 32 }, 90));
    expect(judge(leaves, 2, { caret: "any" })).toEqual([]);
  });

  test("a move asked for with aboveHeld: the lines above the line clicked hold, and what moves moves at the click (the recheck's 1b)", () => {
    const picture = { "Above#1": 0, "picture Wide.png#1": 30, "Below#1": 60, "Last#1": 90 };
    const opened = { ...picture, "Source#1": 60, "Below#1": 90, "Last#1": 120 };
    // Held: "Above#1" and everything over it (a picture's own line reads as its toolbar's words).
    const asked = { caret: "any" as const, asked: true, aboveHeld: "Above" };
    // The source shows under the picture at the click: the lines below go down once. Passes.
    const ok = [0, 1, 2].map((i) => frame(i * 16, picture, 90));
    for (let i = 3; i < 10; i++) ok.push(frame(i * 16, opened, 120));
    expect(judge(ok, 2, asked)).toEqual([]);
    // The line above the picture moving 30 px: fails, though asked.
    const above = [0, 1, 2].map((i) => frame(i * 16, picture, 90));
    for (let i = 3; i < 10; i++) above.push(frame(i * 16, { ...opened, "Above#1": 30 }, 120));
    expect(judge(above, 2, asked)).toEqual([
      expect.stringMatching(/"Above#1", above the line clicked, moved 30 px/),
    ]);
    // The picture moving once, a second after the source showed: late.
    const late = [0, 1, 2].map((i) => frame(i * 16, picture, 90));
    for (let i = 3; i < 60; i++) late.push(frame(i * 16, opened, 120));
    for (let i = 60; i < 66; i++)
      late.push(frame(i * 16, { ...opened, "picture Wide.png#1": 60 }, 120));
    expect(judge(late, 2, asked).some((x) => /"picture Wide.png#1" moved late/.test(x))).toBe(true);
    // No such line before the step: said, never passed silently.
    expect(judge(ok, 2, { ...asked, aboveHeld: "Nowhere" })).toEqual([
      'no line "Nowhere" before the step, to hold',
    ]);
  });

  test("a step that may move nothing below may not scroll the window, even once (the recheck's nit on 5)", () => {
    const f = still(3);
    for (let i = 3; i < 10; i++) f.push(frame(i * 16, NOTE, 30, 40));
    expect(judge(f, 2, { caret: "still", belowHeld: true })).toEqual([
      "the window scrolled, where nothing may move",
    ]);
    expect(judge(f, 2, { caret: "still" })).toEqual([]);
    // An arrow (caret once) may scroll once to keep the caret in view.
    const arrow = still(3);
    for (let i = 3; i < 10; i++) arrow.push(frame(i * 16, NOTE, 60, 40));
    expect(judge(arrow, 2, { caret: "once", belowHeld: true })).toEqual([]);
  });

  test("a fresh note opening may not scroll the window after it shows; Back may, once", () => {
    const shows = { "Title#1": 0, "Words#1": 30 };
    const f = [frame(0, { "Old#1": 0 }, null), frame(16, { "Old#1": 0 }, null)];
    for (let i = 2; i < 5; i++) f.push(frame(i * 16, shows, null));
    for (let i = 5; i < 10; i++) f.push(frame(i * 16, shows, null, 300));
    expect(judge(f, 1, { caret: "any", asked: true, from: "Title" })).toEqual([
      "the window scrolled 1 times after the note showed",
    ]);
  });
  test("a caret lost from sight is no evidence it left its line, and losing it at the end fails (Codex's finding 4)", () => {
    // A right-click: the caret's line drops 25 px late, and the selection is gone at the end.
    const f = still(3);
    for (let i = 3; i < 50; i++) f.push(frame(i * 16, NOTE, null));
    for (let i = 50; i < 56; i++)
      f.push(frame(i * 16, { ...NOTE, "Caret#1": 55, "Below#1": 85, "Last#1": 115 }, null));
    const faults = judge(f, 2, { caret: "any" });
    expect(faults).toContain("the caret's line was not drawn on the step's last frame");
    expect(faults.some((x) => /"Caret#1", below the caret, moved late/.test(x))).toBe(true);
    // A step that takes the focus out (Find's box): not drawn at the end is no fault.
    const find = still(3);
    for (let i = 3; i < 10; i++) find.push(frame(i * 16, NOTE, null));
    expect(judge(find, 2, { caret: "still", belowHeld: true })).toContain(
      "the caret's line was not drawn on the step's last frame",
    );
    expect(judge(find, 2, { caret: "still", belowHeld: true, focusOut: true })).toEqual([]);
  });
  test("closing Find must draw the caret back: a step that starts with none and ends with none fails (the narrow check's finding 4)", () => {
    // Find's box held the focus, so no caret at the step's start; Escape leaves the focus on the page.
    const lost: Frame[] = [];
    for (let i = 0; i < 10; i++) lost.push(frame(i * 16, NOTE, null));
    expect(judge(lost, 2, { caret: "any" })).toEqual([]);
    expect(judge(lost, 2, { caret: "any", caretBack: true })).toEqual([
      "the caret was not drawn back on the step's last frame",
    ]);
    // Drawn again by the last frame: no fault.
    const back = lost.slice(0, 6);
    for (let i = 6; i < 10; i++) back.push(frame(i * 16, NOTE, 55));
    expect(judge(back, 2, { caret: "any", caretBack: true })).toEqual([]);
  });

  test("MOVE_FAULT names exactly the judge's move sentences", () => {
    for (const f of [
      '"Above#1", at or above the caret, moved 3 px at frame 2 (32 ms) (…)',
      '"Below#1", below the caret, moved 2 times before it settled (…)',
      '"Below#1", below the caret, moved late, at frame 9 (…)',
      '"Below#1", below the caret, moved 4 px at frame 1 (16 ms), where nothing below may move (…)',
      '"Above#1", above the line clicked, moved 30 px at frame 1 (…)',
      '"picture "x".png#1" moved 2 times on the screen after a move asked for (…)',
      '"Last#1" moved late after a move asked for, at frame 9 (…)',
      '"Last#1" moved 60 px in the note after it showed, at frame 3 after the note showed (…)',
      "the caret's line moved -8 px at frame 2 (…)",
      "the caret's line moved 2 times (…)",
      "the caret's line ended out of the window (top 1300 px)",
      "the window scrolled 2 times",
      "the window scrolled, where nothing may move",
      "the window scrolled 1 times after the note showed",
    ])
      expect(MOVE_FAULT.test(f), f).toBe(true);
    for (const f of [
      "the caret's line was not drawn on 3 of 9 frames",
      "the caret's line was not drawn on the step's last frame",
      "only 2 frames painted after the step",
      'the note never showed "x"',
      'no line "x" before the step, to hold',
      "page.evaluate: Error: node was removed",
      "the set-up failed: the line moved",
      "the save did not land: timeout",
    ])
      expect(MOVE_FAULT.test(f), f).toBe(false);
  });
});
