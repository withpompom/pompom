# Links

Whiskers' checks that a link drawn in a note goes where a person expects.

- `daily.test.ts`: a link to a daily note opens its day, as Today shows it, at the place named: an echo's date and its Edit in, a plain link, a link to a heading and one to a block (a bug found by the user, 21 November 2026).
- `drawn.test.ts`: every drawn link opens the screen it should (docs/test-patterns-plan.md, item 3, first part). It walks the Note screen, a day's page, Today, Search, a folder page and the Graph; for each link to the walked notes it works out the target from the Markdown (the wikilink's target and place, a note's name, a daily note's date), never from the drawn link, clicks it and checks what opened: the note's own text, and a daily note as its day. The walked notes are written by the test rather than added to the sample vault, so no other check's counts move.
- `back-place.test.ts`: Back puts a note back where you were in it: after a link near the foot of the window (1,440 and 390 px wide), after a scroll just before the link, after a scroll just before Back, then Forward, and after a Back that waited for a slow save, with a paragraph written above the window.
- `shown-codes.test.ts`: no screen that quotes a note shows a code from a task's line (a repeat's id and date, a notice's bracket, "Daily/2026-12-18"), in sight, in a title or to a screen reader; a day's tasks are in its To do and only counted under Backlinks.
