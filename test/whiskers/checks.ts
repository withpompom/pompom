// Every automatic check, new or existing, in one list (docs/hand-checks-plan.md, Whiskers): where
// it is, its owner, the changed paths that call it in the quick mode (a merge), whether the full
// mode (nightly) runs it, its measured minutes, and the rules of CLAUDE.md it holds Pompom to.
// checks.test.ts fails on a check under test/whiskers/ missing from here, and prints the rules no
// check covers.

export interface Check {
  name: string;
  /** The test file, from the repository's root. */
  path: string;
  owner: "A" | "C" | "D";
  /** Changed paths (prefixes) that call it in the quick mode; empty: full mode only. */
  quick: string[];
  full: boolean;
  /** Measured minutes on the reference Mac, in its quick slice. */
  minutes: number;
  /** The rules of CLAUDE.md (1 to 17) it holds. */
  rules: number[];
  /**
   * Set by the rule after a bug: the check came from a bug found by hand, on this date, by the user or by
   * a friend trying a preview build (passed on by the user).
   */
  foundBy?: { by: "user" | "friend" | "desk"; date: string };
}

const EDITOR = [
  "apps/web/src/live/",
  "apps/web/src/NotePage.tsx",
  "apps/web/src/settle.ts",
  "apps/web/src/styles.css",
];

export const CHECKS: Check[] = [
  {
    name: "the note's measure is 80ch wherever it fits; the rail folds rather than squeeze it",
    path: "test/whiskers/screens/note-width.test.ts",
    owner: "A",
    quick: ["apps/web/src/styles.css", "apps/web/src/Rail.tsx"],
    full: true,
    minutes: 0.3,
    rules: [13, 14],
  },
  {
    name: "a task whose words hold a length of time (a second, a minute, half an hour) shows no time under To do > Schedule; a clock time beside it still does",
    path: "test/whiskers/screens/task-duration.test.ts",
    owner: "A",
    // Nightly and in every suite, not in quick mode: with the other checks main gained, quick mode
    // would pass its 20-minute cap (20.3). Before a merge, core's task-duration.test.ts covers every
    // task reader that feeds the time (remind-words, repeat, offer). Stream A, 6 December 2026.
    quick: [],
    full: true,
    minutes: 0.3,
    rules: [13, 16],
    foundBy: { by: "user", date: "2026-12-03" },
  },
  {
    name: "Pompom says it is still reading your notes under Files, under the bar's results and beside a search page's count: no row moves, it goes by itself, and a short reading says nothing (light, dark)",
    path: "test/whiskers/screens/still-reading.test.ts",
    owner: "A",
    // Nightly and in every suite, not in quick mode, which is near its 20-minute cap.
    quick: [],
    full: true,
    minutes: 0.7,
    rules: [12, 13],
  },
  {
    name: "To do shows a plain time once in Schedule and Coming up, including for a screen reader",
    path: "test/whiskers/screens/task-time-once.test.ts",
    owner: "A",
    quick: [],
    full: true,
    minutes: 0.3,
    rules: [13, 16],
  },
  {
    name: "opening notes one after another never flashes Opening…: the words show only once an open passes 200 ms (English, Chinese, mixed)",
    path: "test/whiskers/screens/no-opening-flash.test.ts",
    owner: "A",
    quick: [
      "apps/web/src/Opening.tsx",
      "apps/web/src/NotePage.tsx",
      "apps/web/src/TodayPage.tsx",
      "apps/web/src/FolderPage.tsx",
    ],
    full: true,
    minutes: 0.3,
    rules: [13, 15],
    foundBy: { by: "user", date: "2026-11-29" },
  },
  {
    name: "a note's header says what each control does: Move is a folder and the word (light, dark, 1,280 and 390 px); every header control shows words or is listed with why its picture is enough",
    path: "test/whiskers/screens/header-words.test.ts",
    owner: "A",
    quick: [
      "apps/web/src/styles.css",
      "apps/web/src/NoteTools.tsx",
      "apps/web/src/NotePage.tsx",
      "apps/web/src/TodayPage.tsx",
      "apps/web/src/icons.tsx",
    ],
    full: true,
    minutes: 0.5,
    rules: [12, 13],
    foundBy: { by: "user", date: "2026-11-30" },
  },
  {
    name: "the top bar's labels select nothing: a double or triple click on Today or Graph, or a drag across the bar either way (light and dark)",
    path: "test/whiskers/screens/topbar-labels.test.ts",
    owner: "A",
    quick: ["apps/web/src/styles.css", "apps/web/src/TopBar.tsx"],
    full: true,
    minutes: 0.3,
    rules: [12, 13],
    foundBy: { by: "user", date: "2026-11-29" },
  },
  {
    name: "in a note that ends at its properties, an input method's next word begun before the cancelled one is tidied away lands whole, with no letters beside it (LF, CRLF, Chinese)",
    path: "test/whiskers/screens/ime-next-word.test.ts",
    owner: "C",
    quick: [],
    full: true,
    minutes: 0.2,
    rules: [15],
  },
  {
    name: "one Enter renames a note from its title, updates its links and gives the focus back to the title; Enter while an input method composes renames nothing; Escape puts the name back; Undo the rename takes it back in one step (English, Chinese)",
    path: "test/whiskers/screens/rename-enter.test.ts",
    owner: "A",
    // Nightly and in every suite, not in quick mode: the quick cap (20 minutes) is full; the browser
    // suite's rename test covers one Enter before a merge. Stream A, 5 December 2026.
    quick: [],
    full: true,
    minutes: 0.3,
    rules: [12, 15],
    foundBy: { by: "user", date: "2026-12-05" },
  },
  {
    name: "a light picture never glares in dark mode: dimmer than a dark one, full on hover, undimmed in light mode",
    path: "test/whiskers/screens/picture-glare.test.ts",
    owner: "A",
    // The quick cap is full: run in the full mode only.
    quick: [],
    full: true,
    minutes: 0.3,
    rules: [17],
  },
  {
    name: "a note's file actions are the same in its … menu and on its row in Files: names, keys and order; Copy link and Copy path copy what they say",
    path: "test/whiskers/screens/note-file-menus.test.ts",
    owner: "A",
    quick: [
      "apps/web/src/noteFileRows.ts",
      "apps/web/src/NoteTools.tsx",
      "apps/web/src/FilesPanel.tsx",
      "apps/web/src/Move.tsx",
    ],
    full: true,
    minutes: 0.5,
    rules: [11, 12],
    foundBy: { by: "user", date: "2026-11-25" },
  },
  {
    name: "a note's title is drawn whole: its first line's ink inside the field and below the folder row (English, Chinese, mixed; one and two lines; light and dark)",
    path: "test/whiskers/screens/title-clip.test.ts",
    owner: "A",
    quick: ["apps/web/src/styles.css", "apps/web/src/NoteTools.tsx", "apps/web/src/NotePage.tsx"],
    full: true,
    minutes: 0.4,
    rules: [13, 14],
    foundBy: { by: "user", date: "2026-11-25" },
  },
  {
    name: "Overdue table dates in To do: oldest first after the tasks, counted, no Move all for dates alone, the row opens its date cell ready to edit, a new date saves and the row goes; its row sits in the tasks' column (light and dark, 1280 and 390)",
    path: "test/whiskers/screens/overdue-dates.test.ts",
    owner: "D",
    quick: [
      "apps/web/src/DoZone.tsx",
      "apps/web/src/citedRow.ts",
      "packages/core/src/tables/coming.ts",
      "packages/core/src/commands/task-commands.ts",
    ],
    full: true,
    minutes: 0.4,
    rules: [12, 13, 16],
  },
  {
    name: "the Trash sheet: opened from the top bar and Files over the page, Escape back to the cursor; day headings, the note read beside the list, search in English and Chinese with the words marked, the Private chip, a folder opened and one note put back, several put back as one with one Undo, Cmd-Z, the clash card, the empty hamster, 390 px",
    path: "test/whiskers/screens/trash-sheet.test.ts",
    owner: "A",
    // Nightly only until measured: the quick cap (20 minutes) is full; Stream A, 4 December 2026.
    quick: [],
    full: true,
    minutes: 0.8,
    rules: [5, 8, 11, 12, 13, 14],
  },
  {
    name: "the Captures tray's rows: Goes to with Change, Save to today, a ⋯ menu for the card's other answers; phone width",
    path: "test/whiskers/screens/tray-rows.test.ts",
    owner: "C",
    // Nightly only: the quick cap (20 minutes) was full again once header-words landed; 1 December 2026 (the quick-cap plan re-promotes it where it fits).
    quick: [],
    full: true,
    minutes: 0.7,
    rules: [12, 13, 15],
  },
  {
    name: "a note an agent made says Written by Claude with Undo, blue and dashed; Undo takes it away; written in, it says it no longer can",
    path: "test/whiskers/screens/agent-note-line.test.ts",
    owner: "C",
    // Nightly only: the quick cap (20 minutes) was passed when the K checks landed; 1 December 2026.
    quick: [],
    full: true,
    minutes: 0.5,
    rules: [5, 13, 15],
  },
  {
    name: "the top bar's count is a soft pill: hidden at zero, the right number, 9 to 10 moves nothing; light and dark",
    path: "test/whiskers/screens/count-pill.test.ts",
    owner: "C",
    quick: [
      "apps/web/src/styles.css",
      "apps/web/src/CountPill.tsx",
      "apps/web/src/CaptureTray.tsx",
      "apps/web/src/ReminderBell.tsx",
      "apps/web/src/TopBar.tsx",
    ],
    full: true,
    minutes: 0.5,
    rules: [13],
    foundBy: { by: "user", date: "2026-11-29" },
  },
  {
    name: "Chinese in a note in Songti at the English 18px, the system's sans in the interface, the bundled font only where none is installed, dots under Chinese in emphasis",
    path: "test/whiskers/blocks/chinese.test.ts",
    owner: "A",
    // Nightly and in every suite's unit stage, not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 0.2,
    rules: [14, 15],
  },
  {
    name: "K1 counts: discovered command-backed counts match --json, preserve each zero rule and keep neighbours still from 9 to 10, light and dark",
    path: "test/whiskers/screens/counts.test.ts",
    owner: "C",
    // Nightly only: the quick cap (20 minutes) was passed when the K checks landed; 1 December 2026.
    quick: [],
    full: true,
    // Measured 30 November 2026: 43-48 s on the Mac for the whole file, three runs.
    minutes: 0.8,
    rules: [12, 13],
    foundBy: { by: "user", date: "2026-11-29" },
  },
  {
    name: "the block matrix (3a): every special block in every surrounding, and the shapes",
    path: "test/whiskers/blocks/matrix.test.ts",
    owner: "A",
    quick: EDITOR,
    full: true,
    minutes: 6.5,
    rules: [15, 17],
    // Also the user's rule under the properties, 10 December 2026: his shape, and a cursor shorter than
    // a line of text is a fault on every line the matrix walks (shared/checks.ts, cursorFaults).
    foundBy: { by: "user", date: "2026-11-19" },
  },
  {
    name: "the matrix's opening check (3a): a note of many pictures opens, and scrolls, with nothing moving",
    path: "test/whiskers/blocks/opening.test.ts",
    owner: "A",
    quick: EDITOR,
    full: true,
    minutes: 0.5,
    rules: [17],
  },
  {
    name: "History puts back an alias removed through Edit properties, said in words (TCD case)",
    path: "test/whiskers/history/props.test.ts",
    owner: "A",
    // Nightly and in every suite, not in quick mode: Q2 took the quick cap past 20 minutes (21.4);
    // the five oldest dated quick checks move (Stream A, 10 December 2026).
    quick: [],
    full: true,
    minutes: 0.5,
    rules: [5, 6, 12],
    foundBy: { by: "user", date: "2026-11-21" },
  },
  {
    name: "the block matrix's cases and known-failures list",
    path: "test/whiskers/blocks/kinds.test.ts",
    owner: "A",
    quick: ["test/whiskers/"],
    full: true,
    minutes: 0.1,
    rules: [],
  },
  {
    name: "the shared checks' own rules",
    path: "test/whiskers/shared/checks.test.ts",
    owner: "A",
    quick: ["test/whiskers/"],
    full: true,
    minutes: 0.1,
    rules: [],
  },
  {
    name: 'the "nothing moves" rule over painted frames: held lines, one move below, one scroll, a move asked for',
    path: "test/whiskers/shared/painted.test.ts",
    owner: "A",
    // In every suite's unit stage, not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 0.1,
    rules: [15],
  },
  {
    name: "the replay's verdict on a parent: only a move is a catch, a step that did not settle is unproven",
    path: "test/whiskers/blocks/replay.test.ts",
    owner: "A",
    // In every suite's unit stage, not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 0.1,
    rules: [],
  },
  {
    name: "the one render let pass when a note has just been moved or renamed, and no other",
    path: "test/whiskers/shared/raced-render.test.ts",
    owner: "C",
    quick: [],
    full: true,
    minutes: 0.1,
    rules: [],
  },
  {
    name: "the harness builds the web app once per run",
    path: "test/whiskers/shared/build-once.test.ts",
    owner: "A",
    quick: ["test/whiskers/shared/"],
    full: true,
    minutes: 0.1,
    rules: [],
  },
  {
    name: "this list",
    path: "test/whiskers/checks.test.ts",
    owner: "A",
    quick: ["test/whiskers/"],
    full: true,
    minutes: 0.1,
    rules: [],
  },
  {
    name: "a link to a daily note opens its day: the echo's date and Edit in, plain, heading and block links",
    path: "test/whiskers/links/daily.test.ts",
    owner: "A",
    // Nightly and in every suite, not in quick mode: the oldest quick checks make room under the
    // 20-minute cap at batch Q (Stream A, 9 December 2026).
    quick: [],
    full: true,
    minutes: 0.5,
    rules: [12, 16],
    foundBy: { by: "user", date: "2026-11-21" },
  },
  {
    name: "every drawn link opens the screen its Markdown names: each screen walked, each link clicked, the note's own text and a daily note's day checked (test-patterns item 3)",
    path: "test/whiskers/links/drawn.test.ts",
    owner: "C",
    // Nightly only (decided 1 December 2026): the quick cap (20
    // minutes) is full, and the daily links check above already runs quick for the route and the
    // editor's links.
    quick: [],
    full: true,
    minutes: 1,
    rules: [12, 15, 16],
  },
  {
    name: "the Graph printed in Chromium: the user's topic names print, and no extra page for the font's licence",
    path: "test/whiskers/print/graph.test.ts",
    owner: "A",
    // Nightly and in every suite, not in quick mode: the oldest quick checks make room under the
    // 20-minute cap at batch Q (Stream A, 9 December 2026).
    quick: [],
    full: true,
    minutes: 0.3,
    rules: [8, 13],
    foundBy: { by: "friend", date: "2026-11-22" },
  },
  {
    name: "a button drawn as an icon alone says its words in the page's own tip",
    path: "test/whiskers/tips/icons.test.ts",
    owner: "A",
    // Nightly and full only since 8 December 2026: the quick cap is full, and this guard is the oldest
    // (Stream C's rule: a guard for what the user just hit, the Graph's column, keeps the quick place).
    quick: [],
    full: true,
    minutes: 0.5,
    rules: [12],
    foundBy: { by: "user", date: "2026-11-22" },
  },
  {
    name: "the smart table's private suggestion shows under the title's line, never in the words, and its Move asks nothing more",
    path: "test/whiskers/tables/private-offer.test.ts",
    owner: "A",
    // Nightly and in every suite, not in quick mode: the oldest quick checks make room under the
    // 20-minute cap at batch Q (Stream A, 9 December 2026).
    quick: [],
    full: true,
    minutes: 0.4,
    rules: [5, 8, 12],
    foundBy: { by: "user", date: "2026-11-23" },
  },
  {
    name: "On this Mac: a found file outside the guarded places opens at once; one in Documents keeps the panel at the file, saying why",
    path: "test/whiskers/files/on-this-mac-open.test.ts",
    owner: "D",
    quick: [
      "apps/web/src/OnThisMac.tsx",
      "apps/web/src/openPanel.ts",
      "apps/open/main.swift",
      "packages/core/src/commands/opened-choose-command.ts",
      "packages/core/src/opened/",
    ],
    full: true,
    minutes: 0.5,
    rules: [3, 7, 12, 15],
    foundBy: { by: "user", date: "2026-11-26" },
  },
  {
    name: "Files matches the disk: a folder emptied from elsewhere or by a drag here goes at once; the top's files have a row opening its page; no Made by Pompom group or pompom.yaml row, Settings shows the file; the Trash one quiet row (light and dark)",
    path: "test/whiskers/files/files-own.test.ts",
    owner: "A",
    quick: [
      "apps/web/src/FilesPanel.tsx",
      "apps/web/src/filesModel.ts",
      "apps/web/src/filesStore.ts",
      "apps/web/src/SettingsPage.tsx",
    ],
    full: true,
    minutes: 0.5,
    rules: [2, 12, 13],
    foundBy: { by: "user", date: "2026-11-29" },
  },
  {
    name: "a move into Private moves at once and says so with Undo; a move out of Private still asks",
    path: "test/whiskers/files/move-into-private.test.ts",
    owner: "A",
    quick: [
      "apps/web/src/Move.tsx",
      "apps/web/src/NotePage.tsx",
      "apps/web/src/fileActions.ts",
      "packages/core/src/commands/file-commands.ts",
      "packages/core/src/commands/folder-commands.ts",
    ],
    full: true,
    minutes: 0.4,
    rules: [5, 8, 12],
    foundBy: { by: "user", date: "2026-11-23" },
  },
  {
    name: "the open find bar never covers the note's first line, at 1,280 and 390 px",
    path: "test/whiskers/find/cover.test.ts",
    owner: "A",
    // Nightly and in every suite, not in quick mode: Q2 took the quick cap past 20 minutes (21.4);
    // the five oldest dated quick checks move (Stream A, 10 December 2026).
    quick: [],
    full: true,
    minutes: 0.4,
    rules: [13, 15],
    foundBy: { by: "desk", date: "2026-11-23" },
  },
  {
    name: "Settings' default app row and Desk's open button say how to set it up, on a Mac never through the terminal",
    path: "test/whiskers/screens/set-up-step.test.ts",
    owner: "D",
    // Nightly and in every suite, not in quick mode: Q2 took the quick cap past 20 minutes (21.4);
    // the five oldest dated quick checks move (Stream A, 10 December 2026).
    quick: [],
    full: true,
    minutes: 0.3,
    rules: [12],
    foundBy: { by: "user", date: "2026-11-23" },
  },
  {
    name: "K5 answer words: every discovered quote place, short facts in answers, and search names once (English, Chinese, mixed)",
    path: "test/whiskers/screens/answer-words.test.ts",
    owner: "C",
    // Nightly only: the quick cap (20 minutes) is full (1 December 2026; the quick-cap plan re-promotes it where it fits).
    quick: [],
    full: true,
    // Measured 30 November 2026: 31 s for the whole file on the Mac.
    minutes: 0.55,
    rules: [12, 13, 14],
    // Copied from ask-facts; also generalises bar-question (24 November 2026).
    foundBy: { by: "user", date: "2026-11-23" },
  },
  {
    name: "every set-up and help line uses the platform's own way, across the web source and every Settings row",
    path: "test/whiskers/screens/set-up-lines.test.ts",
    owner: "C",
    // Nightly and in every suite, not in quick mode: Q2 took the quick cap past 20 minutes (21.4);
    // the five oldest dated quick checks move (Stream A, 10 December 2026).
    quick: [],
    full: true,
    // Measured 30 November 2026: 8.5 s for the file on the Mac.
    minutes: 0.15,
    rules: [12],
    foundBy: { by: "user", date: "2026-11-23" },
  },
  {
    name: "Ask's answer as the user found it: a fact kept in its sentence, Searched for once each, nothing past the window",
    path: "test/whiskers/screens/ask-facts.test.ts",
    owner: "C",
    quick: [
      "apps/web/src/AskView.tsx",
      "apps/web/src/CommandBar.tsx",
      "apps/web/src/styles.css",
      "packages/core/src/models/ask.ts",
    ],
    full: true,
    minutes: 0.5,
    rules: [13, 14],
    foundBy: { by: "user", date: "2026-11-23" },
  },
  {
    name: "the command bar with a question: found by its words, quoted tight, Tab in plain words, the button Enter presses filled",
    path: "test/whiskers/screens/bar-question.test.ts",
    owner: "C",
    quick: [
      "apps/web/src/CommandBar.tsx",
      "apps/web/src/Quoted.tsx",
      "apps/web/src/styles.css",
      "packages/core/src/search/question.ts",
      "packages/core/src/search/search.ts",
    ],
    full: true,
    minutes: 0.5,
    rules: [12, 13, 14],
    foundBy: { by: "user", date: "2026-11-24" },
  },
  {
    name: "the Graph's column is Desk, Files and View, fits at its narrowest, and never scrolls sideways",
    path: "test/whiskers/screens/graph-column.test.ts",
    owner: "A",
    quick: [
      "apps/web/src/LeftColumn.tsx",
      "apps/web/src/leftColumn.ts",
      "apps/web/src/GraphPage.tsx",
      "apps/web/src/styles.css",
    ],
    full: true,
    minutes: 0.5,
    rules: [12, 13],
    foundBy: { by: "user", date: "2026-11-29" },
  },
  {
    name: "Settings' files outside the vault: Close all from two open, one ask in place (Escape and Cancel keep them), earlier saves kept, every grant closed and unwatched, a failure shows the server's list",
    path: "test/whiskers/screens/close-all.test.ts",
    owner: "D",
    quick: [
      "apps/web/src/SettingsPage.tsx",
      "packages/core/src/commands/opened-commands.ts",
      "packages/core/src/opened/",
      "packages/server/src/server.ts",
    ],
    full: true,
    minutes: 0.8,
    rules: [12, 13],
    foundBy: { by: "user", date: "2026-11-30" },
  },
  {
    name: "the History panel says when older history is off, and what still shows",
    path: "test/whiskers/screens/history-off.test.ts",
    owner: "D",
    // Nightly and in every suite, not in quick mode: Q2 took the quick cap past 20 minutes (21.4);
    // the five oldest dated quick checks move (Stream A, 10 December 2026).
    quick: [],
    full: true,
    minutes: 0.3,
    rules: [12],
    foundBy: { by: "user", date: "2026-11-23" },
  },
  {
    name: "every screen recovers, or shows a way out, when the server is refused at first or drops out mid-load (never a lasting Opening…, never blank)",
    path: "test/whiskers/screens/fail-walk.test.ts",
    owner: "A",
    // Nightly only: the quick cap is full (Stream C, 1 December 2026).
    quick: [],
    full: true,
    minutes: 2,
    rules: [12, 13, 15],
    foundBy: { by: "desk", date: "2026-12-07" },
  },
  {
    name: "every server call in the web app has a failure path (read from the sources), apart from a known list that only shrinks",
    path: "test/whiskers/screens/failure-paths.test.ts",
    owner: "A",
    // No browser: it reads the sources, so it runs with every unit suite; nightly only here, as
    // the quick cap is full (Stream C, 1 December 2026).
    quick: [],
    full: true,
    minutes: 0.05,
    rules: [12, 15],
    foundBy: { by: "desk", date: "2026-12-07" },
  },
  {
    name: "Settings' Updates row says what is true now, not an older check's news",
    path: "test/whiskers/screens/updates-row.test.ts",
    owner: "D",
    // Nightly only: the quick cap is full (Stream C, 1 December 2026); its unit half,
    // packages/core/src/update/update-line.test.ts, runs with every unit suite.
    quick: [],
    full: true,
    minutes: 0.3,
    rules: [12],
    foundBy: { by: "user", date: "2026-11-23" },
  },
  {
    name: "The Note rail's order: Related under Backlinks, History last, and nothing under Related moves as its list comes or changes",
    path: "test/whiskers/rail/related-order.test.ts",
    owner: "A",
    // Nightly and in every suite, not in quick mode: with a-a16 the quick cap was 20.3 of its 20
    // minutes (Stream C, 15 December 2026). It has no unit half: the rail's order is checked here
    // only, nightly and in every whole unit run.
    quick: [],
    full: true,
    minutes: 0.6,
    rules: [12, 15],
    foundBy: { by: "user", date: "2026-12-11" },
  },
  {
    name: "a note's icon never moves its name in Files: two days of one month, one with an icon",
    path: "test/whiskers/screens/icon-names.test.ts",
    owner: "A",
    // Nightly only: the quick cap is nearly full.
    quick: [],
    full: true,
    minutes: 0.2,
    rules: [13],
    foundBy: { by: "user", date: "2026-12-09" },
  },
  {
    name: "Unlinked mentions read as words: a table's row as its pairs, two notes of one title apart, Link on every passage",
    path: "test/whiskers/rail/mentions.test.ts",
    owner: "A",
    quick: [
      "apps/web/src/NotePage.tsx",
      "apps/web/src/styles.css",
      "packages/core/src/commands/links-command.ts",
      "packages/core/src/links/",
    ],
    full: true,
    minutes: 0.4,
    rules: [5, 12, 14],
    foundBy: { by: "user", date: "2026-11-23" },
  },
  {
    name: "K6 quoted passages: exported producers keep row pairs, heading context and same-title sources (English, Chinese, mixed; Node only)",
    path: "test/whiskers/rail/quoted-passages.test.ts",
    owner: "C",
    quick: ["packages/core/src/", "test/whiskers/rail/quoted-passages.test.ts"],
    full: true,
    minutes: 0.046,
    rules: [12, 14],
    foundBy: { by: "user", date: "2026-11-23" },
  },
  {
    name: "the Echoes card's last 7 days fold both ways, by click and keyboard, remembered",
    path: "test/whiskers/rail/echoes-fold.test.ts",
    owner: "A",
    quick: ["apps/web/src/FilingCard.tsx", "apps/web/src/styles.css"],
    full: true,
    minutes: 0.4,
    rules: [12, 13],
    foundBy: { by: "user", date: "2026-11-23" },
  },
  {
    name: "an echo's anchor and the words typed after it are kept: typing on, Cmd-Z, two pages",
    path: "test/whiskers/rail/echo-anchor-kept.test.ts",
    owner: "A",
    quick: [
      "apps/web/src/live/keys.ts",
      "apps/web/src/live/blockIds.ts",
      "apps/web/src/live/LiveEditor.tsx",
    ],
    full: true,
    minutes: 0.5,
    rules: [6, 15, 16],
    foundBy: { by: "user", date: "2026-11-28" },
  },
  {
    name: "a page behind its server draws the next note it opens, and a peek after it, with the new build",
    path: "test/whiskers/screens/stale-page-move.test.ts",
    owner: "D",
    // Nightly and in every suite's stages, not in quick mode: the quick cap is full (its 0.5
    // minutes took a merge touching every area to 20.2 of 20; Stream A, 2 December 2026).
    quick: [],
    full: true,
    minutes: 0.5,
    rules: [14, 15, 17],
    foundBy: { by: "user", date: "2026-11-29" },
  },
  {
    name: "a long table (20 rows, links and emoji) draws whole when its note opens, wide and as cards",
    path: "test/whiskers/tables/long-table-draws.test.ts",
    owner: "D",
    quick: ["apps/web/src/live/table", "apps/web/src/live/LiveEditor.tsx", "apps/web/src/api.ts"],
    full: true,
    minutes: 0.3,
    rules: [14, 15],
    foundBy: { by: "user", date: "2026-11-29" },
  },
  {
    name: "a table's dates say whole years and months, in Chinese for a Chinese date, and never wrap badly: the date on one line, its words whole, nothing past the cell or the page (light and dark, 1280 and 390)",
    path: "test/whiskers/tables/table-years.test.ts",
    owner: "A",
    // The quick cap is full (1 December 2026): full mode only until room is freed.
    quick: [],
    full: true,
    minutes: 0.3,
    rules: [13, 14],
    foundBy: { by: "user", date: "2026-12-01" },
  },
  {
    name: "every Enter shows, and the first key typed on the new line never moves it",
    path: "test/whiskers/blocks/enter.test.ts",
    owner: "A",
    quick: [...EDITOR, "apps/web/src/live/rhythm.ts"],
    full: true,
    minutes: 0.8,
    rules: [15],
    foundBy: { by: "user", date: "2026-11-23" },
  },
  {
    name: "an hour of typing in Today, English, Chinese through an input method and mixed: no lost word (editor or disk), no key over 100 ms, no jump of the line or the page, no growing memory, nothing unlisted changing outside the editor (check 1a.5; a short session here, the hour with POMPOM_TYPING_HOUR=long)",
    path: "test/whiskers/screens/typing-hour.test.ts",
    owner: "A",
    // Its short session in the full mode and alone in the nightly (typing-short), kept out of every
    // merge's stages, where it would type under other files' load (Stream A's and Stream C's reviews);
    // the hour in the nightly's typing-long stage. Not in quick mode.
    quick: [],
    full: true,
    minutes: 1.5,
    rules: [15],
  },
  {
    name: "the hour of typing's jump rule, without a browser: a fold above the window made up for in the same frame is printed, not a jump; one not made up for, or made up for twice, is a jump",
    path: "test/whiskers/screens/typing-jump.test.ts",
    owner: "A",
    // Node only, in every suite's unit stage and nightly; not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 0.1,
    rules: [15],
  },
  {
    name: "the first key on a new empty block never moves its line: every list, task, quote, nested item, heading and paragraph, a letter and Chinese",
    path: "test/whiskers/blocks/first-key.test.ts",
    owner: "A",
    // Nightly and in every suite's unit stage, not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 0.8,
    rules: [15],
    foundBy: { by: "user", date: "2026-11-30" },
  },
  {
    name: "a click on any picture of a row selects it, and the cursor never goes elsewhere: near and far from the note's start, starting it, in a list; Delete, Backspace, typing, one undo; the arrow keys",
    path: "test/whiskers/blocks/picture-row-click.test.ts",
    owner: "A",
    // Nightly and in every suite's unit stage, not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 0.8,
    rules: [15, 17],
  },
  {
    name: "words typed beside a picture go in, every letter: a picture selected, the first and last of a row, a line opened above a row, in Chinese and in English; one undo; a word given up; the note changed on disk while a word is composed",
    path: "test/whiskers/blocks/compose-beside-pictures.test.ts",
    owner: "A",
    // Nightly and in every suite's unit stage, not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 0.5,
    rules: [15, 17],
    foundBy: { by: "user", date: "2026-12-17" },
  },
  {
    name: "nothing moves that you did not move: over the editor's actions (keys, Enter, an input method, undo and redo, the / menu, the selection bar, a right-click, Find, pictures, diagrams, the rail, Dim the rest, a save), in every painted frame the caret's line and those above stay put and those below move once; a move asked for is one move; and the replay of the jumps found by hand (1,440 and 390 px)",
    path: "test/whiskers/blocks/nothing-moves.test.ts",
    owner: "A",
    // Nightly only, in its own stages (nothing-moves on the Mac, webkit-nothing-moves on Linux), out
    // of test:unit: the quick cap is full (Stream A).
    quick: [],
    full: true,
    minutes: 3,
    rules: [13, 15, 17],
  },
  {
    name: "a numbered list's number of two, three or four figures is seen whole, at the desktop's width and 390 px, its words where a one-figure item's are",
    path: "test/whiskers/blocks/wide-numbers.test.ts",
    owner: "A",
    quick: [],
    full: true,
    minutes: 0.3,
    rules: [14],
    foundBy: { by: "user", date: "2026-12-19" },
  },
  {
    name: "what is typed by hand is what the note holds (links, addresses, bold, code, maths, brackets) in every kind of line, and no menu opens over a letter changed in words already written",
    path: "test/whiskers/blocks/typed-as-written.test.ts",
    owner: "A",
    // Nightly and in every suite's unit stage, not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 1.5,
    rules: [15],
    foundBy: { by: "user", date: "2026-12-20" },
  },
  {
    name: "a list item's marker sits beside its first block: a tall or wide picture, a task's or numbered item's picture, an embed, a table, code, a callout, at 1,280 and 390 px, light and dark",
    path: "test/whiskers/blocks/list-first-block.test.ts",
    owner: "A",
    // Nightly and in every suite's unit stage, not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 1.5,
    rules: [14, 17],
    foundBy: { by: "user", date: "2026-11-30" },
  },
  {
    name: "copied list lines pasted on an empty line or item take its level, never code or two markers; one undo takes them out",
    path: "test/whiskers/blocks/list-paste.test.ts",
    owner: "A",
    quick: [],
    full: true,
    minutes: 0.2,
    rules: [15],
    foundBy: { by: "desk", date: "2026-12-19" },
  },
  {
    name: "a place to write above what starts a note's words: a click above the Echoes section (and in its room), a divider, a table, a picture, code, a callout, an embed shows the cursor above it, and typing writes a paragraph before it",
    path: "test/whiskers/blocks/first-block-top.test.ts",
    owner: "A",
    // Nightly and in every suite's unit stage, not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 0.5,
    rules: [12, 15],
    foundBy: { by: "user", date: "2026-12-02" },
  },
  {
    name: "the Echoes section is read-only and stays last: typing, Enter, Chinese composed and deletions at its heading, an echo or the note's end go above it or nowhere; an echo has no Show the source and no menu row that changes it; words after it stay and can be written in",
    path: "test/whiskers/blocks/echoes-readonly.test.ts",
    owner: "A",
    // Nightly and in every suite's unit stage, not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 0.5,
    rules: [5, 15, 16],
    foundBy: { by: "user", date: "2026-11-29" },
  },
  {
    name: "a list item emptied above its own items leaves no phantom room: bullet, numbered and task parents typed away with Backspace stay one line high with their marker, and one Backspace more takes the line with no blank line left",
    path: "test/whiskers/blocks/empty-parent.test.ts",
    owner: "A",
    // Nightly and in every suite's unit stage, not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 0.5,
    rules: [15],
    foundBy: { by: "user", date: "2026-12-03" },
  },
  {
    name: "an item with items under it: its marker taken by Backspace, Cmd- or Alt-Backspace leaves them a list, never code; Enter in its words makes its first item; Enter before the first item, straight under a paragraph, makes an item drawn as one",
    path: "test/whiskers/blocks/parent-item.test.ts",
    owner: "A",
    quick: [],
    full: true,
    minutes: 0.3,
    rules: [15],
    foundBy: { by: "user", date: "2026-12-19" },
  },
  {
    name: "keys beside code, a table or a footnote in a list (Tab, Backspace, Shift-Tab, Enter): no words become code, nothing leaves its item, one undo puts it back",
    path: "test/whiskers/blocks/list-code.test.ts",
    owner: "A",
    quick: [],
    full: true,
    minutes: 0.3,
    rules: [15],
    foundBy: { by: "desk", date: "2026-12-19" },
  },
  {
    name: "at 390 px the editor never scrolls sideways; a wide thing (maths, tables, addresses, Chinese, pictures, diagrams, code, embeds) scrolls in its own box; every sample-vault and untidy messy-vault note too",
    path: "test/whiskers/screens/no-sideways.test.ts",
    owner: "A",
    // Nightly and in every suite's unit stage, not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 1.5,
    rules: [13, 14, 17],
  },
  {
    name: "a long note (a 400-row table, 100 KB of prose) shows its words within 200 ms of following its link, warm; a change made outside before the first key is read again, not written over; a failed first links answer is asked again; a long note's backlinks and render are asked after its words show",
    path: "test/whiskers/screens/big-note-open.test.ts",
    owner: "A",
    // Nightly, alone, where the 200 ms budget holds; in every suite's unit stage only a loose
    // ceiling (the suite's load), not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 1.5,
    rules: [6, 12, 15, 17],
    foundBy: { by: "desk", date: "2026-12-03" },
  },
  {
    name: "each capture's picture in a day opens large as itself, by a double-click and its corner button, one saved while the note is open and one put in by hand too",
    path: "test/whiskers/blocks/picture-open.test.ts",
    owner: "A",
    // Nightly and in every suite's unit stage, not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 0.4,
    rules: [17],
    foundBy: { by: "user", date: "2026-12-02" },
  },
  {
    name: "Backspace at a task's words start never puts its words into an empty task above",
    path: "test/whiskers/blocks/backspace-empty.test.ts",
    owner: "A",
    // Nightly and in every suite's unit stage, not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 0.5,
    rules: [15],
    foundBy: { by: "user", date: "2026-11-28" },
  },
  {
    name: "Words right under the properties can be changed in a file with Windows line ends",
    path: "test/whiskers/blocks/windows-line-ends.test.ts",
    owner: "A",
    quick: [],
    full: true,
    minutes: 0.3,
    rules: [15],
  },

  {
    name: "a block's words dragged whole copy with its marker (a heading's #, a quote's >)",
    path: "test/whiskers/blocks/select.test.ts",
    owner: "A",
    quick: [...EDITOR, "apps/web/src/live/rhythm.ts", "apps/web/src/live/copy.ts"],
    full: true,
    minutes: 0.3,
    rules: [15],
    foundBy: { by: "user", date: "2026-11-25" },
  },
  {
    name: "a second look at the day finds a paragraph added since, and the empty Echoes card says what it saw",
    path: "test/whiskers/screens/echo-second-look.test.ts",
    owner: "A",
    quick: [
      "apps/web/src/FilingCard.tsx",
      "packages/core/src/filing/",
      "packages/core/src/commands/filing-commands.ts",
    ],
    full: true,
    minutes: 0.5,
    rules: [12, 16],
    foundBy: { by: "user", date: "2026-11-24" },
  },
  {
    name: "a task ticked in its day shows ticked in its topic's echo within 1 s, its tick drawn, nothing refused by the page's policy",
    path: "test/whiskers/screens/echo-tick.test.ts",
    owner: "A",
    // Full mode only: the quick slice is at its cap, and a data: picture in a stylesheet is caught
    // before any merge by apps/web/src/styles.test.ts.
    quick: [],
    full: true,
    minutes: 0.4,
    rules: [14, 16],
    foundBy: { by: "user", date: "2026-12-05" },
  },
  {
    name: "Echoes by meaning: Maybes apart and never in Echo N, one Undo for the pass, and the card says why meaning is quiet",
    path: "test/whiskers/screens/echo-maybes.test.ts",
    owner: "A",
    quick: ["apps/web/src/FilingCard.tsx", "packages/core/src/commands/filing-commands.ts"],
    full: true,
    minutes: 0.5,
    rules: [5, 12, 16],
  },
  {
    name: "what Pompom raises unasked is dashed agent blue, what you did is ink, light and dark",
    path: "test/whiskers/screens/suggest-look.test.ts",
    owner: "A",
    quick: ["apps/web/src/styles.css", "apps/web/src/GuidelinesNeed.tsx"],
    full: true,
    minutes: 0.3,
    rules: [5, 13],
    foundBy: { by: "desk", date: "2026-11-24" },
  },
  {
    name: 'a reminder set by itself from your own words says how it read them: "✓ Reminder 20:56, 2 hours before 22:56" (typed as a person types, the person\'s own shape of line included)',
    path: "test/whiskers/screens/reminder-reading.test.ts",
    owner: "A",
    // The quick cap is full (1 December 2026): full mode only until room is freed.
    quick: [],
    full: true,
    minutes: 0.3,
    rules: [5, 12, 15],
    foundBy: { by: "user", date: "2026-12-01" },
  },
  {
    name: "a cold open draws its first frame in Pompom's own fonts, at the settled sizes (no jump as fonts load)",
    path: "test/whiskers/screens/fonts-first.test.ts",
    owner: "A",
    quick: ["apps/web/src/main.tsx", "apps/web/index.html"],
    full: true,
    minutes: 0.3,
    rules: [13, 17],
    foundBy: { by: "user", date: "2026-11-27" },
  },
  {
    name: "a composition the browser never ended leaves Enter and Tab working, the focus in the note",
    path: "test/whiskers/blocks/stale-composition.test.ts",
    owner: "A",
    quick: ["apps/web/src/live/ime.ts", "apps/web/src/live/listKeys.ts"],
    full: true,
    minutes: 0.3,
    rules: [15],
    foundBy: { by: "user", date: "2026-11-27" },
  },
  {
    name: 'a note never scrolls sideways: a table as wide as the column keeps its "+" inside it',
    path: "test/whiskers/screens/note-no-sideways.test.ts",
    owner: "A",
    // Nightly and in every suite's unit stage, not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 0.3,
    rules: [13, 14],
    foundBy: { by: "user", date: "2026-11-28" },
  },
  {
    name: "long unbroken words wrap inside Today's rail cards; counts are named, never bare",
    path: "test/whiskers/rail/long-words.test.ts",
    owner: "A",
    // Nightly and in every suite's unit stage, not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 0.3,
    rules: [12, 13],
    foundBy: { by: "user", date: "2026-11-28" },
  },
  {
    name: "every open task has a place in To do (Not dated); Files rows show no task count or dot",
    path: "test/whiskers/rail/not-dated.test.ts",
    owner: "A",
    quick: [
      "apps/web/src/DoZone.tsx",
      "apps/web/src/FilesPanel.tsx",
      "packages/core/src/commands/task-commands.ts",
    ],
    full: true,
    minutes: 0.3,
    rules: [12, 13],
    foundBy: { by: "user", date: "2026-11-28" },
  },
  {
    name: "bold Chinese reads as bold: bold and headings in Songti SC Black, plain words in Regular (the system's own face report)",
    path: "test/whiskers/blocks/chinese-bold.test.ts",
    owner: "A",
    // Nightly and in every suite's unit stage, not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 0.1,
    rules: [13, 14],
    foundBy: { by: "user", date: "2026-11-30" },
  },
  {
    name: "an agent's change stays marked until its own card is opened: a save after it, the user's or Pompom's, hides none, and opening one card leaves the others, after a reload too",
    path: "test/whiskers/screens/margin-unread.test.ts",
    owner: "A",
    // Nightly and in every suite's unit stage, not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 0.4,
    rules: [5],
  },
  {
    name: "the margin's marks say they can be clicked: a lift, Pompom's own hint beside the mark, never over the words",
    path: "test/whiskers/screens/margin-hint.test.ts",
    owner: "A",
    quick: [
      "apps/web/src/live/margin.ts",
      "apps/web/src/live/marginHint.ts",
      "apps/web/src/styles.css",
    ],
    full: true,
    minutes: 0.5,
    rules: [12, 13],
    foundBy: { by: "user", date: "2026-11-24" },
  },
  {
    name: "a $ in inline code starts no maths: an escape later in the line is hidden as any other",
    path: "test/whiskers/blocks/code-dollar-escape.test.ts",
    owner: "A",
    quick: [],
    full: true,
    minutes: 0.1,
    rules: [14],
    // dot's outside review, relayed by the user.
    foundBy: { by: "friend", date: "2026-12-09" },
  },
  {
    name: "the Private rule sweep (part 8's base)",
    path: "test/private-sweep.test.ts",
    owner: "C",
    quick: [],
    full: true,
    minutes: 3,
    rules: [8],
  },
  {
    name: "words on screen (part 6's base)",
    path: "test/plain-words.test.ts",
    owner: "A",
    quick: [],
    full: true,
    minutes: 0.2,
    rules: [12],
  },
  {
    name: "a link to a note not written yet: a click or Enter makes and opens it and Back comes home; one in the trash offers it back; the [[ list's Create row makes it at once",
    path: "test/whiskers/links/unwritten.test.ts",
    owner: "A",
    // Nightly and in every suite, not in quick mode: with the other checks main gained, quick mode
    // would pass its 20-minute cap (20.5). Before a merge, apps/web/src/linkMake.test.ts covers
    // making the note a link names (what it sends to core) and opening it, and the trash card: shown,
    // kept with its link while words are typed, and Put back said and opened in place; and
    // apps/web/src/linkCreate.test.ts covers the [[ list's Create row and its Cmd-Z. Back coming
    // home is held by this check alone. Stream A, 6 December 2026.
    quick: [],
    full: true,
    minutes: 0.5,
    rules: [12, 15],
    foundBy: { by: "desk", date: "2026-11-25" },
  },
  {
    name: "no screen shows a code from a task's line (a repeat's id and date, a notice's bracket, a daily note's place): Backlinks, unlinked mentions, search, a folder, the notes and the days read whole; a day's tasks are in To do and only counted in Backlinks",
    path: "test/whiskers/links/shown-codes.test.ts",
    owner: "A",
    // Nightly and in every suite's unit stage, not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 0.5,
    rules: [12, 14],
    foundBy: { by: "user", date: "2026-12-17" },
  },
  {
    name: "words in square brackets that are no link keep their brackets as drawn, beside links that are: an address, or a name the note defines; and an address in such brackets opens with a click",
    path: "test/whiskers/links/lone-brackets.test.ts",
    owner: "A",
    quick: [],
    full: true,
    minutes: 0.2,
    rules: [14],
    foundBy: { by: "desk", date: "2026-12-19" },
  },
  {
    name: "Back puts a note back where you were in it: after a link near the window's foot, after a scroll just before leaving, and after a leave that waited for a slow save",
    path: "test/whiskers/links/back-place.test.ts",
    owner: "A",
    // Nightly and in every suite's unit stage, not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 0.7,
    rules: [15],
  },
  {
    name: "a note named with two spaces together opens with no Rename offer; a name typed anew still asks",
    path: "test/whiskers/screens/title-spaces.test.ts",
    owner: "A",
    // Nightly and in every suite's unit stage, not in quick mode: the quick cap is full.
    quick: [],
    full: true,
    minutes: 0.3,
    rules: [12, 15],
    foundBy: { by: "desk", date: "2026-11-26" },
  },
];

/** The quick mode's minutes cap per merge (docs/hand-checks-plan.md, A cap on minutes per merge). */
export const QUICK_CAP_MINUTES = 20;

/** The checks a change to these paths calls in the quick mode. */
export function quickFor(changed: string[]): Check[] {
  return CHECKS.filter((c) => c.quick.some((q) => changed.some((p) => p.startsWith(q))));
}
