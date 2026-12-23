# The block matrix (part 3a)

Every special block in every surrounding, the same checks after each step (docs/hand-checks-plan.md, section 3a). Asked on 19 November 2026, after three bugs found by hand around one picture and one rule.

- `kinds.ts`: the 15 kinds, 16 surroundings and 20 steps; the 540 cases (every kind with every surrounding, an arrow step in turn; every kind with every step); the shapes, words replaced. `kinds.test.ts` checks the counts and that each note holds its block.
- `matrix.test.ts`: opens each case's note, takes the step and checks, on every frame to settled, that nothing moved that should not have; the cursor or edge line drawn; a selected picture's ring whole; no raw Markdown where something is drawn; at most one menu; the text outside the step's lines unchanged and one Cmd-Z giving it back; no console error.
- `known.ts`: known failures by case and words, owner and end date; one that stops failing fails the list.

Owner: Stream A. About 6.5 minutes in Chromium on the reference Mac (19 November 2026). Alone: `pnpm whiskers blocks`; one case: `WHISKERS_ONLY="<case as printed>"`; screenshots of failures: `WHISKERS_SHOTS=<folder>`.

## Nothing moves (plan item 3b)

`nothing-moves.test.ts` walks the editor's actions (`moves.ts`: keys, Enter, an input method, undo and redo, the / menu, the selection bar, a right-click, Find, pictures, diagrams, the rail, Dim the rest, a save) and the replay of the jumps found by hand, and judges every painted frame by `../shared/painted.ts`: the caret's line and those above stay put, those below move once, straight to where they settle; a move the user asked for is one move, then still. By hand until its nightly stage comes in on 22 December 2026. Some cases: `NOTHING_MOVES_ONLY="<part of a name>"`. Known failures sit at the top of the test file, with owner and end date. `replay.ts` builds a fix's parent web app for the replay, from tarballs a replay branch carries in `replay-webs/` (never on main).
