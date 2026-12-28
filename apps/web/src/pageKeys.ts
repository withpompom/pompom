// Every key and chord the page itself hears (docs/keyboard-plan.md, section 9), with who owns it
// and where it can be heard. test/editing.test.ts ("Keyboard") holds this table against the code
// and fails on two meanings for one chord where both can be heard, and on a file that listens for
// keys on the whole page without a line here. A new page key is added here first.
//
// Contexts: `rest` is a note at rest with the focus on it or nowhere (the key layer in
// live/restKeys.ts); `writing` is the editor's own keymaps while it holds the focus; `today` is a
// key of the Today screen that works when no field has the focus; `page` is heard anywhere; `overlay`
// belongs to something that is open (a menu, a card, a panel) and only while it holds the focus or
// is the thing to close.

export type Context = "rest" | "writing" | "today" | "page" | "overlay";

export interface PageKey {
  /** The key or chord, with Mod for Cmd on a Mac and Ctrl elsewhere. */
  chord: string;
  context: Context;
  /** What it does. */
  does: string;
  /**
   * The file that listens, relative to apps/web/src; in brackets when it listens on its own element
   * rather than the whole page.
   */
  file: string;
  /** A key event for it, for the keys the layer reads. */
  event: { key: string; code: string; shiftKey?: boolean };
  /** What the layer reads it as (context "rest" and the layer's own file only). */
  reads?: string;
  /** A plain key of the page's own that the layer must leave alone. */
  plain?: true;
  /** It shares a chord with the layer and steps aside by an explicit check, named here. */
  cooperates?: string;
}

const ev = (key: string, code = key, shiftKey = false) => ({ key, code, shiftKey });
const layer = (chord: string, does: string, event: PageKey["event"], reads: string): PageKey => ({
  chord,
  context: "rest",
  does,
  file: "live/restKeys.ts",
  event,
  reads,
});

export const PAGE_KEYS: PageKey[] = [
  // The note at rest: the key layer.
  layer("ArrowDown", "next block", ev("ArrowDown"), "down"),
  layer("ArrowUp", "previous block", ev("ArrowUp"), "up"),
  layer("J", "next block", ev("j", "KeyJ"), "j"),
  layer("K", "previous block", ev("k", "KeyK"), "k"),
  layer("ArrowLeft", "parent block, or fold", ev("ArrowLeft"), "left"),
  layer("ArrowRight", "unfold, or first child", ev("ArrowRight"), "right"),
  layer("Home", "first block", ev("Home"), "home"),
  layer("End", "last block", ev("End"), "end"),
  layer("Shift-ArrowDown", "select the next block too", ev("ArrowDown", "ArrowDown", true), "down"),
  layer("Shift-ArrowUp", "select the previous block too", ev("ArrowUp", "ArrowUp", true), "up"),
  layer("Shift-J", "select the next block too", ev("J", "KeyJ", true), "j"),
  layer("Shift-K", "select the previous block too", ev("K", "KeyK", true), "k"),
  layer("Enter", "write at the end of the block", ev("Enter"), "enter"),
  layer("Shift-Enter", "write at the start of the block", ev("Enter", "Enter", true), "enter"),
  layer("Escape", "clear the selection, then hide the cursor", ev("Escape"), "escape"),
  layer("Space", "the block menu of the cursor's block", ev(" ", "Space"), "space"),
  layer(
    "G",
    "jump labels on every block and link in view; a label moves the cursor there",
    ev("g", "KeyG"),
    "g",
  ),
  // `.` and `/` by their place: macOS Pinyin in Chinese mode sends `.` as 。 on the Period key.
  layer("Period", "repeat the last menu action", ev("。", "Period"), "dot"),
  layer("Slash", "find in the note, as Cmd-F does", ev("/", "Slash"), "slash"),
  // The chords the editor keeps for itself while writing, routed for the column that holds the
  // focus at rest (live/restKeys.ts): the menu, the handle's three, and undo at rest.
  {
    chord: "Mod-/",
    context: "rest",
    does: "the block menu of the cursor's block",
    file: "live/restKeys.ts",
    event: ev("/", "Slash"),
  },
  {
    chord: "Alt-Shift-M",
    context: "rest",
    does: "move the cursor's block to another note",
    file: "live/restKeys.ts",
    event: ev("M", "KeyM", true),
  },
  {
    chord: "Alt-Shift-I",
    context: "rest",
    does: "what happened to the cursor's block",
    file: "live/restKeys.ts",
    event: ev("I", "KeyI", true),
  },
  {
    chord: "Alt-Shift-Delete",
    context: "rest",
    does: "delete the cursor's block, or the selected blocks",
    file: "live/restKeys.ts",
    event: ev("Delete", "Delete", true),
  },
  {
    chord: "Mod-Z",
    context: "rest",
    does: "undo a step made at rest; the words written before need Enter first",
    file: "live/restKeys.ts",
    event: ev("z", "KeyZ"),
  },
  {
    chord: "Mod-Shift-Z",
    context: "rest",
    does: "redo a step undone at rest",
    file: "live/restKeys.ts",
    event: ev("z", "KeyZ", true),
  },
  {
    chord: "PageUp / PageDown",
    context: "rest",
    does: "the browser pages; the cursor lands on the first block of the view",
    file: "live/restKeys.ts",
    event: ev("PageDown"),
    reads: "pagedown",
  },

  // Chords at rest that are heard on the page, not in the editor: the layer ignores every chord.
  {
    chord: "Alt-Shift-ArrowUp / ArrowDown (with Mod: to the top, the bottom)",
    context: "rest",
    does: "move the selected blocks, or the cursor's block alone; at an edge or with no cursor, the hint says so",
    file: "live/blocks.ts",
    event: ev("ArrowUp", "ArrowUp", true),
  },
  {
    chord: "Escape",
    context: "rest",
    does: "take away the marks a search left",
    file: "live/hits.ts",
    event: ev("Escape"),
    cooperates: "the layer leaves Escape alone while marks are showing",
  },
  {
    chord: "Escape",
    context: "rest",
    does: "close the link card",
    file: "live/clicks.ts",
    event: ev("Escape"),
    cooperates: "the layer leaves Escape alone while a card is open",
  },
  {
    chord: "any key outside a held hover card",
    context: "rest",
    does: "close a link's hover card held open by a right-click, as a press outside it does",
    file: "live/clicks.ts",
    event: ev("a", "KeyA"),
  },
  {
    chord: "Escape",
    context: "overlay",
    does: "close the side rail's drawer in a narrow window, the focus back on its strip",
    file: "Rail.tsx",
    event: ev("Escape"),
  },
  {
    chord: "Escape (a preview open over the page's edge)",
    context: "overlay",
    does: "close the preview and the drawer opened for it, the focus staying in the note or on the row it was asked from",
    file: "Rail.tsx",
    event: ev("Escape"),
    cooperates:
      "only while a preview it opened the drawer for shows, and no suggestion list is open; the next Escape is the note's own",
  },
  {
    chord: "Escape",
    context: "overlay",
    does: "cancel a picture's resize, writing nothing, while its handle is dragged",
    file: "live/pictureResize.ts",
    event: ev("Escape"),
  },
  {
    chord: "Escape",
    context: "overlay",
    does: "cancel a table row's or column's drag, nothing moved, while its handle is dragged",
    file: "live/tableTools.ts",
    event: ev("Escape"),
  },
  {
    chord: "Escape",
    context: "overlay",
    does: "close the line saying emoji could not be fetched, the focus back where it was",
    file: "live/emojiUnfetched.ts",
    event: ev("Escape"),
  },
  {
    chord: "Enter",
    context: "rest",
    does: "write at the end of the note, when nothing else took the key",
    file: "NotePage.tsx",
    event: ev("Enter"),
    cooperates: "the layer takes Enter first and prevents it",
  },

  // The page.
  {
    chord: "Backspace",
    context: "page",
    does: "nothing where nothing is written: WebKit would go back a page (Safari, Pompom's own window on a Mac); only one no handler before it took",
    file: "main.tsx",
    event: ev("Backspace", "Backspace"),
    cooperates:
      "only when no other handler took it (defaultPrevented) and the focus is not in a field or the text",
  },
  {
    chord: "(any key held)",
    context: "page",
    does: "nothing of its own: notes which keys are held, so the key that made a move that loads afresh, still held, never gives the load back (docs/stale-page-plan.md, 7)",
    file: "api.ts",
    event: ev("Enter", "Enter"),
  },
  {
    chord: "Mod-K",
    context: "page",
    does: "the command bar",
    file: "CommandBar.tsx",
    event: ev("k", "KeyK"),
  },
  {
    chord: "Mod-P",
    context: "page",
    does: "the command bar too (the browser's print is in the note's … menu)",
    file: "CommandBar.tsx",
    event: ev("p", "KeyP"),
  },
  {
    chord: "Mod-O",
    context: "page",
    does: "Open a file or folder…: macOS's own open panel; off a Mac, the system's file dialog (docs/markdown-reader-step4-plan.md)",
    file: "CommandBar.tsx",
    event: ev("o", "KeyO"),
  },
  {
    chord: "Mod-Alt-O",
    context: "page",
    does: "Open a file or folder… on a Mac (Cmd-Option-O), as Safari keeps Cmd-O; never Ctrl-Alt-O off a Mac, which is AltGr there (openKey.ts)",
    file: "CommandBar.tsx",
    event: ev("ø", "KeyO"),
  },
  {
    chord: "Mod-;",
    context: "page",
    does: "the next word that may be misspelt, with its card of spellings (docs/spelling-plan.md)",
    file: "live/spelling.ts",
    event: ev(";", "Semicolon"),
  },
  {
    chord: "ArrowUp / ArrowDown / Tab / Escape",
    context: "overlay",
    does: "move through the card of spellings, or close it with the caret on the word",
    file: "live/spelling.ts",
    event: ev("Escape"),
  },
  {
    chord: "Tab / Escape (a completion showing)",
    context: "writing",
    does: 'take the blue rest, or "Tab: link" after a name; Escape hides it, and turns it down once it has shown for a second (docs/completion-plan.md, sections 4 and 5)',
    file: "live/assist.ts",
    event: ev("Escape"),
    cooperates:
      "only while a ghost or the link hint shows; otherwise Tab and Escape keep their meaning",
  },
  {
    chord: "Mod-Shift-O",
    context: "page",
    does: "go to a heading of this note",
    file: "live/headingJump.ts",
    event: ev("O", "KeyO", true),
  },
  {
    chord: "Mod-\\",
    context: "page",
    does: "Desk, and pressed again Files",
    file: "LeftColumn.tsx",
    event: ev("\\", "Backslash"),
  },
  {
    chord: "Mod-'",
    context: "page",
    does: "Contents",
    file: "LeftColumn.tsx",
    event: ev("'", "Quote"),
  },
  {
    chord: "Mod-E",
    context: "page",
    does: "come to rest, or write again",
    file: "NotePage.tsx",
    event: ev("e", "KeyE"),
  },
  {
    chord: "Mod-[",
    context: "page",
    does: "Back (the browser's)",
    file: "NotePage.tsx",
    event: ev("[", "BracketLeft"),
  },
  {
    chord: "Mod-F",
    context: "page",
    does: "find in the note",
    file: "live/find.ts",
    event: ev("f", "KeyF"),
  },
  {
    chord: "N",
    context: "page",
    does: "the reminders list, when no field has the focus",
    file: "ReminderBell.tsx",
    event: ev("n", "KeyN"),
    plain: true,
  },
  {
    chord: "C",
    context: "page",
    does: "the Captures tray, when no field has the focus",
    file: "CaptureTray.tsx",
    event: ev("c", "KeyC"),
    plain: true,
  },
  {
    chord: "[",
    context: "today",
    does: "the day before",
    file: "TodayPage.tsx",
    event: ev("[", "BracketLeft"),
    plain: true,
  },
  {
    chord: "]",
    context: "today",
    does: "the day after",
    file: "TodayPage.tsx",
    event: ev("]", "BracketRight"),
    plain: true,
  },

  // The editor's own chords (heard while writing, and routed to the layer's owner in step 2).
  {
    chord: "Mod-/",
    context: "writing",
    does: "the block menu",
    file: "live/blocks.ts",
    event: ev("/", "Slash"),
  },
  {
    chord: "Alt-Enter",
    context: "writing",
    does: "the block menu, with Open first on a link or embed",
    file: "live/blocks.ts",
    event: ev("Enter", "Enter"),
  },
  {
    chord: "Alt-Shift-M",
    context: "writing",
    does: "move the block to another note",
    file: "live/blocks.ts",
    event: ev("M", "KeyM", true),
  },
  {
    chord: "Alt-Shift-I",
    context: "writing",
    does: "what happened to the block",
    file: "live/blocks.ts",
    event: ev("I", "KeyI", true),
  },
  {
    chord: "Alt-Shift-Delete",
    context: "writing",
    does: "delete the block",
    file: "live/blocks.ts",
    event: ev("Delete", "Delete", true),
  },
  {
    chord: "Alt-Shift-ArrowUp / ArrowDown",
    context: "writing",
    does: "move the block",
    file: "live/blocks.ts",
    event: ev("ArrowUp", "ArrowUp", true),
  },
  {
    chord: "Alt-ArrowUp / ArrowDown",
    context: "writing",
    does: "grow the selection (word, sentence, block, section, note), shrink it back",
    file: "live/growKeys.ts",
    event: ev("ArrowUp", "ArrowUp"),
  },
  {
    chord: "Ctrl-K",
    context: "writing",
    does: "on a Mac, cut to the end of the line into the page's one entry",
    file: "live/killRing.ts",
    event: ev("k", "KeyK"),
  },
  {
    chord: "Ctrl-Y",
    context: "writing",
    does: "on a Mac, put back what Ctrl-K cut; elsewhere Ctrl-Y is redo",
    file: "live/killRing.ts",
    event: ev("y", "KeyY"),
  },
  {
    chord: "Alt-Shift-N / P",
    context: "writing",
    does: "the next, previous block with a mark",
    file: "live/margin.ts",
    event: ev("N", "KeyN", true),
  },
  {
    chord: "Mod-Alt-[ / ]",
    context: "writing",
    does: "fold, unfold",
    file: "live/folds.ts",
    event: ev("[", "BracketLeft"),
  },
  {
    chord: "Mod-Z",
    context: "writing",
    does: "undo",
    file: "live/LiveEditor.tsx",
    event: ev("z", "KeyZ"),
  },
  {
    chord: "Escape",
    context: "writing",
    does: "put the note at rest",
    file: "live/LiveEditor.tsx",
    event: ev("Escape"),
  },
  {
    chord: "Escape",
    context: "writing",
    does: "draw a list again whose source is shown (docs/list-writing-plan.md, section 3.9)",
    file: "live/listSource.ts",
    event: ev("Escape"),
    cooperates:
      "it takes Escape only while a list's source shows; the next Escape puts the note at rest",
  },

  {
    chord: "ArrowDown",
    context: "page",
    does: "noted as the page being read (the mascot reads at rest); acts on nothing",
    file: "live/LiveEditor.tsx",
    event: ev("ArrowDown"),
    cooperates:
      "it only listens: PageUp, PageDown, Home, End, the arrows and Space count as reading",
  },
  {
    chord: "Backspace",
    context: "page",
    does: "the first Backspace, Delete or Mod-X after a cited row's table is chosen for you only takes the light off; the table stays chosen (docs/ask-tables-plan.md)",
    file: "live/LiveEditor.tsx",
    event: ev("Backspace"),
    cooperates:
      "it listens only from landing on a cited row to the next key, click or composition, and steps in only while the table it chose is still the whole selection",
  },

  // What is open, and so the one to close.
  {
    chord: "Space",
    context: "overlay",
    does: "close the block menu, choosing nothing",
    file: "live/blocks.ts",
    event: ev(" ", "Space"),
  },
  {
    chord: "Escape",
    context: "overlay",
    does: "close the emoji menu after `:`, leaving the words as typed; it stays closed for that name",
    file: "(live/emoji.ts, the editor's keymap)",
    event: ev("Escape"),
  },
  {
    chord: "Escape",
    context: "overlay",
    does: "close the block menu, or go back from its submenu",
    file: "live/blocks.ts",
    event: ev("Escape"),
  },
  {
    chord: "ArrowUp / ArrowDown / P / Delete / Backspace / Escape",
    context: "overlay",
    does: "the Captures tray: between rows, save privately, discard, close",
    file: "CaptureTray.tsx",
    event: ev("ArrowDown"),
  },
  {
    chord: "Escape / Tab (Copy for another AI open, the focus outside it)",
    context: "overlay",
    does: "the Copy for another AI sheet: Escape closes it, Tab brings the focus back to its goal line; the page under it hears neither (docs/chatbot-bridge-plan.md, step 2)",
    file: "HandoverSheet.tsx",
    event: ev("Escape"),
  },
  {
    chord: "Escape (a filing card open)",
    context: "overlay",
    does: "closes the filing card, whether the pointer or the focus opened it; the page under it does not hear it",
    file: "FilingCard.tsx",
    event: ev("Escape"),
  },
  {
    chord: "Enter / N / P / K / C / Delete / Backspace / Escape / Tab",
    context: "overlay",
    does: "a capture's card: save as a note, add to the open note, save privately, add to today, copy, discard, close; the focus stays in the card",
    // Heard on the card itself, which holds the focus, not on the page.
    file: "(CaptureCard.tsx, on the card)",
    event: ev("Enter"),
  },
  {
    chord: "E / K / A / ArrowDown / ArrowUp",
    context: "overlay",
    does: "Echoes, Choose one by one: on the paragraph's row that holds the focus, echo it in its note, keep it only here, open Another note…, move to the next or previous paragraph (docs/where-it-belongs-plan.md, item 6; E for Echo, 20 November 2026)",
    // Heard on the list itself, and only from a row, never a field in it.
    file: "(FilingCard.tsx, on the list)",
    event: ev("e", "KeyE"),
  },
  {
    chord: "F / S / P / R / W / D / C / I / E / M / K / L / T / N / G",
    context: "overlay",
    does: "choose a row of the note's … menu by its letter",
    file: "NoteMenu.tsx",
    event: ev("f", "KeyF"),
  },
  // A note's Copy path and Show in Finder (noteFileRows.ts, 25 and 26 November 2026): with Shift on
  // a Mac, where the browsers keep Opt-Cmd-C and Opt-Cmd-R; VS Code's elsewhere, where Ctrl-Alt is AltGr. For the note on screen;
  // the Files tree answers first for the row the focus is on.
  ...(
    [
      ["Mod-Alt-Shift-C", "copy the note's full path (a Mac)", ev("Ç", "KeyC", true)],
      ["Mod-Alt-Shift-R", "show the note in Finder (a Mac)", ev("‰", "KeyR", true)],
      ["Alt-Shift-C", "copy the note's full path (Linux, Windows)", ev("C", "KeyC", true)],
      ["Alt-Shift-R", "show the note in the file manager (Linux, Windows)", ev("R", "KeyR", true)],
    ] as const
  ).flatMap(([chord, does, event]): PageKey[] => [
    { chord, context: "page", does, file: "NoteMenu.tsx", event },
    {
      chord,
      context: "overlay",
      does: `${does.replace("the note's", "the row's").replace("the note", "the row")}, for the Files row the focus is on`,
      file: "(FilesPanel.tsx, on the tree)",
      event,
      cooperates:
        "the tree marks the key as taken, and the note's listener leaves a taken key alone",
    },
  ]),
  {
    chord: "Escape",
    context: "overlay",
    does: "close the note's … menu",
    file: "NoteMenu.tsx",
    event: ev("Escape"),
  },
  {
    chord: "Escape",
    context: "overlay",
    does: "close the image viewer",
    file: "ImageViewer.tsx",
    event: ev("Escape"),
  },
  {
    chord: "Escape",
    context: "overlay",
    does: "close the month",
    file: "MonthView.tsx",
    event: ev("Escape"),
  },
  {
    chord: "Escape",
    context: "overlay",
    does: "close the folder box",
    file: "NoteTools.tsx",
    event: ev("Escape"),
  },
  {
    chord: "Escape",
    context: "overlay",
    does: "close the bin's question",
    file: "NoteTools.tsx",
    event: ev("Escape"),
  },
  {
    chord: "Escape",
    context: "overlay",
    does: "close the find bar",
    file: "live/find.ts",
    event: ev("Escape"),
  },
  {
    chord: "Any key",
    context: "overlay",
    does: "take the Continue offer away",
    file: "NotePage.tsx",
    event: ev("a", "KeyA"),
  },
  {
    chord: "Escape",
    context: "overlay",
    does: "close the Files menu",
    file: "FilesMenu.tsx",
    event: ev("Escape"),
  },
  {
    chord: "/",
    context: "page",
    does: "find a setting, on the Settings screen when no field has the focus",
    file: "SettingsPage.tsx",
    event: ev("/", "Slash"),
    cooperates: "heard only on the Settings screen, where no note is open and the layer is not",
  },
  {
    chord: "Mod-F",
    context: "page",
    does: "find a setting, on the Settings screen",
    file: "SettingsPage.tsx",
    event: ev("f", "KeyF"),
    cooperates: "heard only on the Settings screen, where no note is open to find in",
  },
  {
    chord:
      "ArrowUp / ArrowDown / ArrowLeft / ArrowRight / Enter / Mod-Enter / Shift-F10 / Mod-Z / Escape",
    context: "overlay",
    does: "the Trash sheet: between rows (Shift chooses several), open and close a folder's row, put back, put back and open, the row's menu, undo the sheet's last action, then clear the search and close (docs/trash-plan.md 4.9); typing goes to its search box",
    // Heard on the sheet itself, while the focus is in it; the page under it hears none of them.
    file: "(TrashSheet.tsx, on the sheet)",
    event: ev("Escape"),
  },
  {
    chord: "Escape",
    context: "overlay",
    does: "close the column over the page",
    file: "LeftColumn.tsx",
    event: ev("Escape"),
  },
  {
    chord: "Escape",
    context: "overlay",
    does: "close the list of headings, the focus going back where it was",
    file: "live/headingJump.ts",
    event: ev("Escape"),
  },
  {
    chord: "Escape",
    context: "overlay",
    does: "close the command bar",
    file: "CommandBar.tsx",
    event: ev("Escape"),
  },
  {
    chord: "any key (heard, never used)",
    context: "page",
    does: "nothing of its own: a key with no input method composing tells a table's cards that a composition whose end was never heard is over, so the layout is not held for it (docs/smart-table-plan.md, step 11)",
    file: "live/tableCards.ts",
    event: ev("a", "KeyA"),
  },
  {
    chord: "any key while a picture's menu is on its way (heard, never used)",
    context: "overlay",
    does: "nothing of its own: a key pressed while a right-clicked picture's menu waits for its list of notes means the person has moved on, so the menu does not open late",
    file: "live/pictureMenu.tsx",
    event: ev("a", "KeyA"),
  },
  {
    chord: "any key while a picture's toolbar is held by a right-click",
    context: "overlay",
    does: "close the held toolbar, as a press outside it does; Escape closes it and goes no further",
    file: "live/livePreview.ts",
    event: ev("a", "KeyA"),
  },
  {
    chord: "(any key, before a link to a note not written yet is followed)",
    context: "page",
    does: "nothing of its own: notes that keys came before the link was followed, so the trash card opened by Enter takes the focus for its buttons and one opened by a click leaves it where it was",
    file: "live/trashCard.ts",
    event: ev("a", "KeyA"),
  },
  {
    chord: "Escape, Tab and the arrows on the trash card of a link to a note in the trash",
    context: "overlay",
    does: "Escape closes the card and goes no further (an input method's Escape stays its own); Tab and the arrows move between its buttons",
    file: "live/trashCard.ts",
    event: ev("Escape"),
  },
  {
    chord: "Escape while a margin mark's hint shows",
    context: "overlay",
    does: "close the hint; with the focus on a mark, or in the note with nothing else open, it goes no further (the find bar, a menu, a bar or dialog take their own Escape, and the hint closes too)",
    file: "live/marginHint.ts",
    event: ev("Escape"),
  },
];

/** Two contexts can be heard together. */
function together(a: Context, b: Context): boolean {
  if (a === "overlay" || b === "overlay") return false;
  if (a === b) return true;
  if (a === "page" || b === "page") return true;
  // Today's plain keys are heard at rest, and not while writing in a field.
  return (a === "today" && b === "rest") || (a === "rest" && b === "today");
}

/** Chords with two meanings where both can be heard, and neither steps aside by a named check. */
export function clashes(keys: readonly PageKey[]): string[] {
  const out: string[] = [];
  for (const [i, a] of keys.entries())
    for (const b of keys.slice(i + 1)) {
      if (a.chord.toLowerCase() !== b.chord.toLowerCase()) continue;
      if (!together(a.context, b.context)) continue;
      if (a.cooperates || b.cooperates) continue;
      out.push(`${a.chord}: ${a.does} (${a.file}) and ${b.does} (${b.file})`);
    }
  return out;
}
