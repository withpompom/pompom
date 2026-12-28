// The call-site audit's decided list (docs/stale-page-plan.md, 3; staleMove.test.ts): every place in
// the page's code that changes the address, or makes one to move by, and is a move the user makes:
// a link clicked, a row chosen, a key, Back and Forward. Counted by file, the function it is in, and
// its kind. A page behind its server loads such a move afresh. Pompom's own changes of address, and
// those that hand something over in memory, are not listed: they are marked in place where they are
// (moveInPlace, leaveTo's `inPlace`, or writeIn, notePut, noteCaptureAdd). A new site fails the audit until it is decided
// here or marked; regenerate with POMPOM_MOVE_SITES=<file> pnpm exec vitest run apps/web/src/staleMove.test.ts.

export const MOVE_SITES: Record<string, Record<string, number>> = {
  "AliasLine.tsx": {
    "AliasLine href={\u2026}": 1,
  },
  "AroundNote.tsx": {
    "AroundNote href={\u2026}": 2,
  },
  "AskView.tsx": {
    "CloseInMeaning href={\u2026}": 1,
    "AskView href={\u2026}": 3,
    "AskView location.hash =": 2,
  },
  "AtHandList.tsx": {
    "openHandRow location.hash =": 3,
    'AtHandRows href="#': 1,
  },
  "AtHandTab.tsx": {
    "go location.hash =": 3,
    "go previewHref()": 1,
    "go noteHref()": 1,
    "openNote location.hash =": 1,
    "peek location.hash =": 1,
    "peek previewHref()": 1,
    "peek noteHref()": 1,
    "goOutside location.hash =": 1,
    'AtHandTab href="#': 1,
  },
  "CaptureCard.tsx": {
    "CaptureCard href={\u2026}": 2,
    "CaptureCards href={\u2026}": 1,
  },
  "CaptureTray.tsx": {
    'CaptureTray href="#': 1,
    "CaptureTray href={\u2026}": 1,
  },
  "CommandBar.tsx": {
    "openNote location.hash =": 1,
    "openPicture location.hash =": 1,
    "peek location.hash =": 1,
    "peek previewHref()": 1,
    "Panel previewHref()": 1,
    "keep location.hash =": 1,
    "goToDay location.hash =": 1,
    "stepDay location.hash =": 1,
    "Panel href={\u2026}": 3,
    "Panel noteHref()": 1,
    "ThreadActions href={\u2026}": 1,
  },
  "Contents.tsx": {
    "Row href={\u2026}": 1,
    "Contents href={\u2026}": 1,
  },
  "DoZone.tsx": {
    "row href={\u2026}": 1,
    "DoZone href={\u2026}": 3,
    // An overdue date in a table: the user's press opens its row (all in the address).
    "DoZone location.hash =": 1,
    "href noteHref()": 1,
  },
  "FilesMenu.tsx": {
    "run location.hash =": 1,
  },
  "FilesPanel.tsx": {
    "go location.hash =": 6,
    "go noteHref()": 1,
    "menuFor previewHref()": 1,
    "run location.hash =": 1,
    "openFile href =": 1,
  },
  "FilingCard.tsx": {
    "MaybeItem href={\u2026}": 2,
    "LastWeek href={\u2026}": 1,
    "ShownIn href={\u2026}": 1,
    "Item href={\u2026}": 2,
    "Tie href={\u2026}": 1,
  },
  "FolderPage.tsx": {
    "FolderPage href={\u2026}": 3,
  },
  "GraphPage.tsx": {
    "run location.hash =": 1,
    "onKey location.hash =": 1,
    "TimeSlider href={\u2026}": 2,
    "Panel href={\u2026}": 2,
  },
  "HandoverSheet.tsx": {
    "download href =": 1,
    "Sheet href={\u2026}": 1,
  },
  "ImageViewer.tsx": {
    "Viewer href={\u2026}": 1,
  },
  "MoveIn.tsx": {
    "MoveInSection href={\u2026}": 2,
  },
  "NavArrows.tsx": {
    "NavArrows history.back": 1,
    "NavArrows history.forward": 1,
  },
  "NeedsCard.tsx": {
    'NeedsCard href="#': 1,
  },
  "NotePage.tsx": {
    "Peek href={\u2026}": 2,
    'NotePage href="#': 1,
    "NotePage href={\u2026}": 7,
    "NotePage noteHref()": 1,
    "NotePage leaveTo": 1,
  },
  "NoteTools.tsx": {
    "FolderCrumbs href={\u2026}": 1,
  },
  "OpenedPage.tsx": {
    "OpenedFile href={\u2026}": 1,
    "OpenedFile openedHref()": 1,
    "Bring href={\u2026}": 1,
    "Bring location.hash =": 1,
    "OpenedFolder href={\u2026}": 3,
    "PlaceSteps href={\u2026}": 1,
  },
  "RelatedNotes.tsx": {
    "peek location.hash =": 1,
    "peek previewHref()": 1,
    "peek noteHref()": 1,
    "RelatedNotes href={\u2026}": 1,
  },
  "ReminderBell.tsx": {
    "ReminderBell location.hash =": 3,
    "ReminderBell href={\u2026}": 1,
  },
  "SearchPage.tsx": {
    "SearchPage href={\u2026}": 2,
  },
  "SettingsContents.tsx": {
    "goToSetting location.hash =": 1,
    "SettingsContents href={\u2026}": 1,
  },
  "SettingsPage.tsx": {
    "CallsSection href={\u2026}": 1,
    "MarkdownFilesSection href={\u2026}": 1,
    "FeedbackSection href={\u2026}": 1,
    'NeedsYou href="#': 1,
    "NeedsYou href={\u2026}": 1,
    "keep history.replaceState": 1,
  },
  "ShowLine.tsx": {
    "ShowLine leaveTo": 1,
  },
  "SignedOut.tsx": {
    "SignedOut href={\u2026}": 1,
  },
  "TodayPage.tsx": {
    "TodayPage location.hash =": 1,
    "onKey location.hash =": 1,
    "onKey dayHref()": 1,
    "heading href={\u2026}": 2,
    'heading href="#': 1,
  },
  "TopBar.tsx": {
    'TopBar href="#': 3,
    'SettingsGear href="#': 1,
  },
  // The sheet's "Open the one there now": a move the user makes.
  "TrashSheet.tsx": {
    "go leaveTo": 1,
  },
  "api.ts": {
    "followMove location.replace": 1,
  },
  "live/LiveEditor.tsx": {
    "go leaveTo": 2,
    "goNew noteHref()": 1,
    "goNew leaveTo": 1,
    "peek previewHref()": 1,
    "peek location.hash =": 1,
    "open leaveTo": 2,
    "showTag leaveTo": 1,
  },
  "live/drawn.ts": {
    "toDOM noteHref()": 1,
    "toDOM leaveTo": 2,
  },
  // A link to a note not written yet, clicked or chosen: the note made and opened is a move the
  // user makes, as it was in LiveEditor's open and drawn's makeNote before they shared this
  // (Stream A, 6 December 2026). Its card's Put back opens the note as Pompom's own move, marked
  // in place there (putBack, and its question's run).
  "live/linkMake.ts": {
    "makeFresh leaveTo": 1,
    "makeLinked leaveTo": 2,
  },
  "live/livePreview.ts": {
    "toDOM href =": 2,
  },
  "live/margin.ts": {
    "drawCard href =": 2,
  },
  "live/opened.ts": {
    "href openedHref()": 1,
    "tagHref openedHref()": 1,
  },
  "live/outline.ts": {
    "draw href =": 1,
  },
  "noteFileRows.ts": {
    "showInGraph location.hash =": 1,
  },
  "openPanel.ts": {
    "choosePanel leaveTo": 2,
  },
  "pictureHit.ts": {
    "pictureHitHref noteHref()": 2,
  },
  "route.ts": {
    "atNote notePageHref()": 1,
    "dayStepHref dayHref()": 1,
    "noteHref dayHref()": 1,
    "noteHref notePageHref()": 1,
    "openedFolderHref openedHref()": 1,
    "peekHref notePageHref()": 1,
    "previewHref noteHref()": 1,
    "markEntry history.replaceState": 1,
    "undoMove history.go": 1,
    "undoMove history.back": 1,
    "closePreview location.replace": 1,
    "stepped history.back": 1,
  },
  // Asked only whether the note opens under its own path; it changes no address.
  "typed-into.ts": {
    "typeInto noteHref()": 1,
  },
};
