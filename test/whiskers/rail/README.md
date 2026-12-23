# Rail

Whiskers' checks of the note's side rail and Today's cards: what they list reads as words, rows that look alike differ, what opens closes, and a row offers the action its neighbours do (hand-checks plan 3c).

- `mentions.test.ts`: Unlinked mentions: a mention in a table's row reads as that row's pairs, never the table's pipes; two notes of one title differ by their folders; every passage offers Link, which links it where it is written, and one Cmd-Z takes it back (three bugs found by the user, 23 November 2026).
- `echoes-fold.test.ts`: "Echoed in the last 7 days" in the Echoes card folds and opens its list, by click and by keyboard, its choice remembered; "Show N more" has "Show fewer" (a bug found by the user, 23 November 2026: the list could not be folded).
- `long-words.test.ts`: a long unbroken task (a bare web address, inline code) wraps inside Today's To do card at desktop and phone widths, and the overdue fold reads "1 overdue task", never a bare number (a bug found by the user, 28 November 2026).
- `not-dated.test.ts`: an undated task in a project note shows under To do's folded "Not dated · N tasks", and Files' rows show no open-task count and no changed dot (28 November 2026: "a for both").
