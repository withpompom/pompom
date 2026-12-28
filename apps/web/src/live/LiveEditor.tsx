// The editor: the whole note as one editable document that looks typeset (Live Preview, as in
// Obsidian). It saves a moment after typing stops, and when it closes, through the same checked
// save as everything else. A change made elsewhere is taken in when nothing here is unsaved; when
// both changed, nothing is overwritten until the user chooses which to keep.

import { closeBrackets, completionKeymap, completionStatus } from "@codemirror/autocomplete";
import {
  cursorDocStart,
  defaultKeymap,
  history,
  historyField,
  historyKeymap,
  isolateHistory,
  redo,
  redoSelection,
  undo,
  undoSelection,
} from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import {
  ensureSyntaxTree,
  foldEffect,
  foldedRanges,
  indentUnit,
  syntaxTree,
  unfoldEffect,
} from "@codemirror/language";
import {
  Annotation,
  ChangeSet,
  Compartment,
  EditorSelection,
  EditorState,
  Prec,
  StateEffect,
  StateField,
  Text,
  Transaction,
} from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { propertiesAt } from "@pompom/core/properties-at";
import { type MutableRefObject, useEffect, useRef, useState } from "react";
import { fileEmbed } from "../../../../packages/core/src/links/file-link.ts";
import { findAnchorBlock } from "../anchors.ts";
import {
  askBeforeReload,
  askOver,
  CommandFailed,
  call,
  fileHref,
  holdUnsaved,
  type Links,
  pieceKnown,
  pieceOn,
  RELOAD_ASK_EVENT,
  RELOAD_EVENT,
  type Rendered,
  reloadAskAgain,
  reloadAskedFor,
  reloadKeepsWords,
  reloadState,
} from "../api.ts";
import {
  cellRanges,
  cellToEdit,
  lightRanges,
  parseRow,
  rowIndex,
  rowLineNow,
} from "../citedRow.ts";
import { dimOn, loadDim, onDim } from "../dimStore.ts";
import {
  completionTheme,
  headingCompletion,
  linkCompletion,
  plainTabKeys,
  SAVE_AFTER_MS,
  tabKeys,
  wrapSelection,
} from "../editor.ts";
import { NOTE_ICON_ASK, type NoteIconAsk } from "../folderIcons.tsx";
import { saverFor, sheetOpen } from "../handover.ts";
import { followingTo } from "../Move.tsx";
import { signal, typed } from "../mascot/signals.ts";
import { attachFile, factSource, findLinkHeadings, findLinkTargets } from "../NotePage.tsx";
import { choosePanel, droppedMarkdown } from "../openPanel.ts";
import { besideAfter, untilRead } from "../readAgain.ts";
import { findCursor, keepCursor, readCursor, textHash } from "../resume.ts";
import {
  addressShown,
  cameBack,
  guardLeaving,
  leaveTo,
  MOVE_ANSWERED,
  noteHref,
  previewHref,
} from "../route.ts";
import type { TypedBefore } from "../typed-ahead.ts";
import { openInNewWindow, windowHandler } from "../windowLinks.ts";
import { loadWriting, onWriting, writingNow } from "../writingStore.ts";
import { closingLine } from "./afterProperties.ts";
import type { PropertyChange } from "./agentProperties.ts";
import { announce, assist, setAssist } from "./assist.ts";
import {
  blockMover,
  moveSectionTo,
  type SectionPlace,
  sectionPlaces,
  showFileLanded,
  showLandedLines,
  stepSection,
} from "./blocks.ts";
import { bomHeading } from "./bom.ts";
import {
  type Added,
  addedUndoneOutside,
  additionSteps,
  additions,
  additionUndoneBy,
  guardSteps,
  redoSelectionStep,
  redoStep,
  undoSelectionStep,
  undoStep,
  withAddition,
} from "./captureStep.ts";
import { clicks } from "./clicks.ts";
import { COMPOSE_LOOK_MS, composeWait } from "./composeWait.ts";
import { richCopy } from "./copy.ts";
import { blockCursor } from "./cursor.ts";
import { daysAsk, daysNow, daysSection, placeBeside } from "./daysSection.ts";
import { dimming, setDimmed } from "./dim.ts";
import { type Draft, drafts, holdEditor, type KeptDraft, typingCopy } from "./drafts.ts";
import {
  goToAnchor,
  mapGen,
  outsideLink,
  refreshMap,
  renderGen,
  renderMap,
  renderText,
  setMap,
  wholeRanges,
} from "./drawn.ts";
import {
  drawableUpTo,
  emojiKeys,
  emojiMarks,
  emojiSource,
  emojiTone,
  loadEmojiWhenIdle,
} from "./emoji.ts";
import { useOf } from "./emojiStore.ts";
import { propertyCompletion, tagCompletion } from "./factMenus.ts";
import { findInNote, setFind } from "./find.ts";
import { isFresh, openFresh } from "./focus.ts";
import { listFolds, whenParsed } from "./folds.ts";
import { gapIfThere } from "./gapCursor.ts";
import { growKeys, withoutMoveLine } from "./growKeys.ts";
import { headingJump, headingSource } from "./headingJump.ts";
import { searchHits, setHits } from "./hits.ts";
import { staleComposition } from "./ime.ts";
import {
  atKeys,
  atSource,
  blankToday,
  endAtWait,
  slashKeys,
  slashSource,
  slashSourceOf,
  writingHint,
} from "./insert.ts";
import { keepAt, placeOf } from "./keep-place.ts";
import { forgetKept, keepState, now, takeKept } from "./kept.ts";
import { obsidianKeys, wordsStart } from "./keys.ts";
import { killRing } from "./killRing.ts";
import { linkNoteName, linkSource, makeLinked } from "./linkMake.ts";
import { listGuides } from "./listGuides.ts";
import { listKeys } from "./listKeys.ts";
import { listMarks } from "./listMarks.ts";
import { listNumbers } from "./listNumbers.ts";
import { listPasted } from "./listPaste.ts";
import { listStarts } from "./listStarts.ts";
import {
  embedsIn,
  type LiveLinks,
  livePreview,
  noteDay,
  noteTitle,
  redraw,
} from "./livePreview.ts";
import {
  type MarginData,
  margin,
  marginHintTookEscape,
  openMarginStory,
  type PutBackAnswer,
  type PutBackAsk,
  propertiesTo,
  putBackVia,
  remote,
  seenOf,
  showMargin,
  unseenFrom,
  writtenBy,
} from "./margin.ts";
import { markerClicks } from "./markerClicks.ts";
import { iconHint, iconWatch, pickIcon } from "./noteIcon.ts";
import { taskOffers } from "./offer.ts";
import {
  findOpenedTargets,
  NO_ATTACHING,
  OPENED_SAVE_AFTER_MS,
  type OpenedPlace,
  openedLinks,
  renderOpened,
  writeOpened,
} from "./opened.ts";
import { headingsForReaders } from "./outline.ts";
import { placeFiles } from "./pictureDrop.ts";
import { usePictureMenu } from "./pictureMenu.tsx";
import { outlinePicture } from "./pictureOutline.ts";
import { editorPlace, type Place, showEditorPlace } from "./place.ts";
import { plainHeading } from "./plain.ts";
import { earlierRange, earlierShown, showEarlier } from "./putBackShow.ts";
import { putTakenAlready, takeCaptureAdd, takePut, tookVersion } from "./putInto.ts";
import { refusedSaves, reloadHold } from "./refusedSave.ts";
import { carriedOnto, keepOpenOnLeave, takeReloaded } from "./reloadKeep.ts";
import { repeatingOn } from "./repeatTick.ts";
import {
  isResting,
  rest,
  control as restControl,
  restExt,
  resting,
  restingState,
  restSteps,
  writeOnFocus,
} from "./resting.ts";
import { restKeys } from "./restKeys.ts";
import {
  finishRhythm,
  lastPropertyEnd,
  openProperties,
  propertiesEnd,
  propertiesShown,
} from "./rhythm.ts";
import {
  addSectionAfter,
  copySectionLink,
  foldLevel,
  foldSection,
  type Heading,
  hasBody,
  headingText,
  levelKeys,
  levelOff,
  mapHeadings,
  outlineChange,
  sectionNext,
  shiftLevel,
  withFolds,
} from "./sections.ts";
import { askOrigin, handoverFrom, selectionBar } from "./selectionBar.ts";
import { loneDashLine } from "./setext.ts";
import { nextMark, setSpelling, spelling } from "./spelling.ts";
import { addShapes, blocksStay, choose, echoRuns, pictureTargets } from "./stay.ts";
import { steadyLine } from "./steady.ts";
import { heldTable, openCellAt, tableEditingOn } from "./tableCell.ts";
import { newRowLetsGo, newRowTyped, showNewRow, watchNewRows } from "./tableNewRow.ts";
import { tableViews, trOf } from "./tableView.ts";
import { difference, lineChanges } from "./textChanges.ts";
import { titleLinks } from "./titleLink.ts";
import { trashCard } from "./trashCard.ts";

// The note's type is in styles.css, one rule with Reading's (`.note-body, .live-editor .cm-content`).
const theme = EditorView.theme({
  "&.cm-focused": { outline: "none" },
  ".cm-content": {
    caretColor: "var(--ink)",
    padding: "0",
  },
  ".cm-line": { padding: "0" },
});

export type { Heading };

/** What the page around the editor can ask of it. */
/** What the Files panel drags: a note (written as a link) and a file (written as an embed). */
/** Keys that only start a shortcut: pressed alone, they are not yet a key that writes or removes. */
const MODIFIER_KEYS = new Set([
  "Meta",
  "Control",
  "Shift",
  "Alt",
  "AltGraph",
  "CapsLock",
  "Fn",
  "OS",
]);
const NOTE_DRAG = "application/x-pompom-note";
const FILE_DRAG = "application/x-pompom-file";

export interface LiveControl {
  /**
   * Bring a line (1-based) into view, with the cursor at its start; `focus` false leaves the
   * cursor out of the text, as when a note opens at a passage to be read, and true starts writing.
   * Left out, the note stays as it is, at rest or writing.
   */
  goToLine(line: number, where?: "start" | "center", focus?: boolean): void;
  /**
   * Go to the first embed of the file at `path` in the note's text as it is now, unsaved words
   * included: unfolded if folded, brought into view, the cursor at the start of its line with the
   * focus in the text, the line glowing for a moment. False when the text embeds it nowhere in the
   * body (docs/note-files-plan.md, section 1), so the file is opened instead.
   */
  showFile(path: string): boolean;
  /** The line (1-based) at the top of the editor's visible part. */
  topLine(): number;
  /**
   * The line the reader is at: the cursor's once the reader has put it somewhere in this visit,
   * else the first. A copy of the file opens there (Bring into my vault).
   */
  placeLine(): number;
  /** Save what is typed now; true once it is saved, false if it could not be. */
  flush(): Promise<boolean>;
  /**
   * Hold the note while it is renamed or moved, or let it go. The editor stays writable, so no
   * key is lost: what is typed meanwhile is carried to the note's new path and saved there.
   */
  setLocked(locked: boolean): void;
  /**
   * The note has gone from its path under unsaved words (renamed, moved or removed outside this
   * tab): nothing more is written there, even if a file appears at that path again, so the words
   * stay on screen to be copied and never land over another file (Codex review, 14 November 2026).
   */
  detach(): void;
  /**
   * Kept words being saved as a note again: the text is still meanwhile (no key, input method,
   * paste or command changes it), while it can still be selected and copied; let go after.
   */
  holdStill(still: boolean): void;
  /** Put the note at rest (Done writing). */
  rest(): void;
  /** Write again: where the cursor last was, or at the end if it never had one (Enter at rest). */
  resume(): void;
  /** Open the find bar (the note's menu). */
  find(): void;
  /** Check the whole note's spelling and open the card on its first marked word (the note's menu). */
  checkSpelling(): void;
  /**
   * The picker for the note's icon, under `anchor` (the title's button, the note's menu); the
   * focus goes back to `back` when it closes (docs/emoji-plan.md, section 6).
   */
  pickIcon(anchor: HTMLElement, back?: HTMLElement): void;
  /** The note is at rest: drawn whole, not being written in (docs/one-page-plan.md, section 1). */
  resting(): boolean;
  /** Open the note's properties to be edited, with the cursor in them; false if it has none. */
  openProperties(): boolean;
  /**
   * Hide the properties again, the cursor back where it was before they opened (at rest if the
   * note was); false if they were not open.
   */
  closeProperties(): boolean;
  /** Whether the properties are open now. */
  propertiesOpen(): boolean;
  /** The line under the title's Undo: the agents' property changes put back, writing kept open. */
  putBackProperties(ask: PropertiesAsk): Promise<PropertiesAnswer>;
  /**
   * The ⋯ menu's Add a property, on a note with none: empty properties at the top, open, the
   * cursor in them, as one edit taken back by one Cmd-Z.
   */
  addProperty(): boolean;
  /** The note's hash as last saved or read here: what a move to another note is checked against. */
  savedHash(): string | undefined;
  /**
   * Words here that its file does not hold yet: typed and not saved, a save on its way, or an input
   * method composing. By the text last saved or taken in here: the page's own reading can be older
   * than both (Codex, 13 December 2026).
   */
  unsaved(): boolean;
  /** Where the section whose heading is on a line can be dropped. */
  sectionPlaces(line: number): SectionPlace[];
  /** Move that section to a place; false if it cannot go there. */
  moveSection(line: number, index: number): boolean;
  /** Move that section one step; the new line of its heading, or null. */
  stepSection(line: number, by: -1 | 1): number | null;
  /** The text as it is now, by identity: a drag begun on another version moves nothing. */
  docVersion(): unknown;
  /**
   * Make edits worked out on the version saved with `hash` (offsets in its text, as on disk), as
   * one change in the editor's own undo history, once any input method's composition is over and
   * every save on its way is in. Only on that very version: "moved" when anything was typed or
   * saved here since, so it is worked out again on the note as it is; "unknown" when that version
   * is not one this editor saved or read, or something else (another app, an agent, another tab)
   * changed the note since, so the put-back is shown again rather than made.
   */
  applyEdits(
    hash: string,
    edits: PutBackEdit[],
    /** `seen()` as it was before the put-back was worked out. */
    since: number,
  ): Promise<"applied" | "moved" | "unknown">;
  /**
   * A mark of the versions seen here so far: taken before a put-back is worked out, so a version
   * from elsewhere seen after it shows the put-back again, even when the note is back to the very
   * text it was worked out on.
   */
  seen(): number;
  /** Save now, with these words as the save's reason, as a checkpoint of its own. */
  saveAs(reason: string): Promise<{ saved: boolean; checkpoint?: string }>;
  /** An input method is composing: nothing switches until it is done. */
  composing(): boolean;
  /** The headings as they stand now: lines and positions kept current through every edit. */
  headings(): Heading[];
  /** The text's length, for the share each section holds. */
  docLength(): number;
  /** The note's whole text as the editor holds it, for the filter. */
  text(): string;
  /** Fold or unfold the section under the heading at an index (of `headings()`). */
  foldSection(index: number, want?: boolean): boolean;
  /** Fold every section at a level, or unfold them if all are folded. */
  foldLevel(level: number): "folded" | "unfolded" | null;
  /** Why a section cannot change level by a step, or undefined. */
  levelOff(index: number, by: -1 | 1): string | undefined;
  /** Raise or lower a section and what is under it by one level, as one change. */
  shiftLevel(index: number, by: -1 | 1): boolean;
  /** A new empty heading after a section, the cursor in it. */
  addSectionAfter(index: number): boolean;
  /** Write a link to the heading to the clipboard. */
  copySectionLink(index: number): Promise<string>;
  /** Offer a section to be moved to another note. */
  moveSectionToNote(index: number): void;
}

/**
 * The note's headings for Contents, from a parse of the whole note. The editor parses only around
 * the window at first, so a long note's later headings would be missing: what is parsed so far is
 * shown when the note opens, and the rest of the note is parsed a few milliseconds at a time between keys,
 * then sent again. Each new text starts over; a parse already finished costs nothing.
 */
function outline(
  view: EditorView,
  send: (h: Heading[], complete: boolean) => void,
  opening: boolean,
) {
  const state = view.state;
  const done = ensureSyntaxTree(state, state.doc.length, 0);
  // While writing, the list stays as it was until the whole note is parsed, so it never shrinks
  // for a moment; on opening, what is known is shown at once.
  if (done || opening) send(headingsOf(state, done ?? undefined), !!done);
  if (done) return;
  const step = () => {
    // Another text since: its own outline is on its way.
    if (view.state !== state && view.state.doc !== state.doc) return;
    const tree = ensureSyntaxTree(state, state.doc.length, 8);
    // The folds as they are now: folds restored since the first look are not lost.
    if (tree) send(withFolds(view.state, headingsOf(state, tree)), true);
    else setTimeout(step, 30);
  };
  setTimeout(step, 30);
}

/** One edit of a put-back, on a saved version's text. */
/** The line's Undo: the fields it names, and the reading they were named from. */
export interface PropertiesAsk {
  fields: string[];
  changes: PropertyChange[];
  base: string;
  since: string;
}
/** Done; or a reason shown under the line; or the line is drawn again from a new reading. */
export type PropertiesAnswer =
  | { ok: true }
  | { ok: false; message: string; redraw?: undefined }
  | { ok: false; redraw: true; message?: undefined };

/** What the line under the title shows, and what its Undo sends back. */
export interface AgentProperties {
  changes: PropertyChange[];
  /** The Private rule's reason Undo may not put them back. */
  refused?: string;
  /** The note's hash the margin read. */
  base: string;
  /** The checkpoint the margin compared with. */
  since?: string;
}

export interface PutBackEdit {
  from: number;
  to: number;
  insert: string;
}

type SaveState = "saved" | "editing" | "saving" | "conflict";
type Outcome = "saved" | "conflict" | "failed";

/** The next working-out of each editor's headings after an edit that changed them. */
const outlineTimers = new WeakMap<EditorView, number>();

/** How far above the note's first line, in px, a click still means "before it" (the meta's margin). */
const ABOVE_FIRST = 28;

/** The note's title from its path. */
const titleOfPath = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
/** The writing surface's accessible name, kept to the note's path as it moves. */
const surfaceName = new Compartment();
const nameOf = (path: string) =>
  EditorView.contentAttributes.of({ "aria-label": titleOfPath(path) });

/**
 * The render a note opens with, the same request as the page's so one answer serves both: with
 * night filing on, the months its "Echoes from your daily notes" section keeps folded are left out of it.
 */
export const openingRender = async (note: string) => ({
  note,
  target: "app" as const,
  // Asked once per page, so both wait for the same answer and send the same request.
  ...((await pieceOn("night-filing")) ? { days: daysAsk(note) } : {}),
});

/** Read-only while something is done to the note that typing could get ahead of. */
const editing = new Compartment();
/**
 * Read-only while kept words are saved as a note again (holdStill), apart from `editing`: the end
 * of something else meanwhile (a conflict answered, a put-back) never lets this hold go.
 */
const savingAgain = new Compartment();
/** Night filing's "Echoes from your daily notes" section, while its piece is on. */
const daysPart = new Compartment();
const writable = (yes: boolean) => [EditorView.editable.of(yes), EditorState.readOnly.of(!yes)];
/** A change Pompom makes itself (a put-back), allowed even while the note is held. */
const own = Annotation.define<boolean>();
/** The Echoes section, read-only to all but changes from the file and Pompom's own. */
const echoes = (path: string) =>
  daysSection(path, undefined, (tr) => !!tr.annotation(remote) || !!tr.annotation(own));
/**
 * While the note is held (a move or rename running, a version being set aside), nothing changes
 * its text but Pompom itself: a change from disk, or one marked as Pompom's own. Keys with
 * commands of their own (bold, a task's box, Enter in a list, Backspace after a box, a paste) are
 * stopped here too, so nothing is typed into a note on its way elsewhere.
 */
const heldStill = EditorState.transactionFilter.of((tr) =>
  tr.docChanged && tr.startState.readOnly && !tr.annotation(remote) && !tr.annotation(own)
    ? []
    : tr,
);

/** Leaving, while files put in are being stored: what it waits for; and after a while, a way out. */
const STILL_ADDING = "Adding your files, then leaving this note.";
const LEAVE_WITHOUT =
  "Your files are still being added, so the note stays open. Leave again to go without them.";
const LEAVE_WITHOUT_MS = 20_000;
/** Leaving, or Reload pressed, with words in + New row's fields: said once, then they go. */
const ROW_NOT_ADDED =
  "You began a new row and did not add it. Add it, or leave again to go without it.";
const ROW_NOT_ADDED_RELOAD =
  "You began a new row and did not add it. Add it, or press Reload again to go without it.";
/** Lines that say what is waited for, not a problem: in ink. */
const SAID = new Set([STILL_ADDING, ROW_NOT_ADDED, ROW_NOT_ADDED_RELOAD]);
/** Lines after which the next leave goes: kept in view however far down the note is. */
const ASKED = new Set([LEAVE_WITHOUT, ROW_NOT_ADDED, ROW_NOT_ADDED_RELOAD]);
/** The class of the line above the note. */
const noticeClass = (n: string) =>
  `edit-notice${SAID.has(n) ? " is-said" : ""}${ASKED.has(n) ? " is-asked" : ""}`;
/** Cmd-Z on a capture's addition, when the note is not as the addition left it. */
const NOT_UNDONE = "Not undone: the note changed since. Undo it from History.";
/** Where pasted files will go once stored, carried along as the text around them changes. */
const addSpot = StateEffect.define<{ id: number; pos: number }>();
const dropSpot = StateEffect.define<number>();
const spots = StateField.define<Map<number, number>>({
  create: () => new Map(),
  update(value, tr) {
    let next = value;
    if (tr.docChanged || tr.effects.length) {
      next = new Map();
      for (const [id, pos] of value) next.set(id, tr.changes.mapPos(pos, 1));
      for (const e of tr.effects) {
        if (e.is(addSpot)) next.set(e.value.id, e.value.pos);
        if (e.is(dropSpot)) next.delete(e.value);
      }
    }
    return next;
  },
});
let spotIds = 0;

/** Where a text's properties end (0 when it has none), read as `propertiesEnd` reads a state. */
function frontMatterEnd(text: string): number {
  const fm = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text.slice(0, 20000));
  return fm ? fm[0].length : 0;
}

function headingsOf(state: EditorState, tree = syntaxTree(state)): Heading[] {
  const out: Heading[] = [];
  const folded = new Set<number>();
  foldedRanges(state).between(0, state.doc.length, (from) => void folded.add(from));
  // The properties' closing --- would read as underlining the line above it into a heading.
  const skip = propertiesEnd(state);
  tree.iterate({
    enter: (node) => {
      const m = /^(?:ATX|Setext)Heading(\d)$/.exec(node.name);
      if (!m) return node.name === "Document" ? undefined : false;
      if (node.from < skip) return false;
      // A lone "-" under a line is no underline: not a heading (setext.ts).
      if (node.name.startsWith("Setext") && loneDashLine(state.doc.lineAt(node.to).text))
        return false;
      const line = state.doc.lineAt(node.from);
      const text = line.text.replace(/^\s*#+\s*/, "").replace(/\s+#+\s*$/, "");
      out.push({
        line: line.number,
        from: node.from,
        text,
        label: plainHeading(text),
        level: Number(m[1]),
        foldable: false,
        folded: folded.has(line.to),
      });
      return false;
    },
  });
  // Whether there is anything under each to fold: up to the next heading of any level.
  for (let i = 0; i < out.length; i++) {
    const h = out[i] as Heading;
    const next = out[i + 1];
    h.foldable =
      (!!next && next.level > h.level) ||
      hasBody(state, state.doc.lineAt(h.from).to, next?.from ?? state.doc.length);
  }
  return out;
}

/** Go to a line, put the cursor at its start and scroll it to the top or the middle. */
/** Read, not written in: at rest, or opened ready to write and not touched yet. */
const readingOnly = (state: EditorState) => isResting(state) || isFresh(state);

function goToLineIn(v: EditorView, line: number, where: "start" | "center", focus: boolean) {
  const l = v.state.doc.line(Math.max(1, Math.min(line, v.state.doc.lines)));
  // Parsed to the line first, and taken in with the jump: the lines above it are drawn as they
  // read, so the place does not move once they are.
  ensureSyntaxTree(v.state, l.to, 50);
  const rhythmNow = l.from > v.viewport.to ? finishRhythm(v.state) : null;
  if (rhythmNow) v.dispatch(rhythmNow);
  v.dispatch({
    selection: { anchor: l.from },
    effects: EditorView.scrollIntoView(l.from, { y: where, yMargin: 80 }),
  });
  if (focus) v.focus();
}

/**
 * Go to the heading or block a link's anchor names, where Reading lands on it
 * (docs/one-page-plan.md, 2.5): by the full heading path (`Section#Sub`) and by block id (`^id`),
 * from the render map; a block is tinted for a moment, since its start is not as plain to see as a
 * heading's. False when the note has no such place.
 */
function landOnAnchor(v: EditorView, anchor: string, focus: boolean): boolean {
  const map = v.state.field(renderMap, false) ?? [];
  const b = findAnchorBlock(map, anchor);
  if (b) {
    const first = v.state.doc.lineAt(b.from).number;
    goToLineIn(v, first, "start", focus);
    if (b.kind !== "heading") showLandedLines(v, first, v.state.doc.lineAt(b.to).number);
    return true;
  }
  if (map.length) return false;
  // No render to go by: the heading with the last part's words, from the whole note, since it may
  // be far beyond what is parsed at first.
  const want = anchor.split("#").pop()?.trim().toLowerCase();
  const tree = ensureSyntaxTree(v.state, v.state.doc.length, 200) ?? undefined;
  const h = headingsOf(v.state, tree).find((x) => x.text.trim().toLowerCase() === want);
  if (h) goToLineIn(v, h.line, "start", focus);
  return !!h;
}

export function LiveEditor({
  path,
  changes,
  at,
  autoFocus = true,
  fresh = false,
  atEnd = false,
  typedBefore,
  onHeads,
  onIcon,
  onAgentProperties,
  onPropertiesShown,
  onEdit,
  onSaved,
  control,
  closing,
  hits,
  pictureHit,
  citedRow,
  onBlockToNote,
  isPrivate,
  opened,
  readOnly = false,
}: {
  /** The note's path; for an opened file, its key (opened.ts), never a vault path. */
  path: string;
  changes: { version: number };
  /** A line (L12) or a heading path to open at. */
  at?: string;
  autoFocus?: boolean;
  /** Opened ready to write, but drawn whole until the first key, click or arrow (focus.ts). */
  fresh?: boolean;
  /** With no cursor kept from last time, the cursor goes at the end of the words: a daily note. */
  atEnd?: boolean;
  /** Words typed before the note was there (typed-ahead.ts), taken once as it opens and written at
   * the cursor; `settled` waits for an input method to finish its word. */
  typedBefore?: TypedBefore;
  onHeads?: (heads: Heading[]) => void;
  /** The note's icon, when it opens and as it changes, while the emoji piece is on. */
  onIcon?: (icon: string | undefined) => void;
  /**
   * The agents' changes to the note's properties, each time the margin takes in its facts (at open
   * and at rest): the line under the title (docs/props-agent-line-plan.md, section 3).
   */
  onAgentProperties?: (p: AgentProperties) => void;
  /** Edit properties opened or closed: the line under the title hides while they are open. */
  onPropertiesShown?: (open: boolean) => void;
  /** The text changed: told on every edit, so a pause in typing can be told from the keys. */
  onEdit?: () => void;
  onSaved?: () => void;
  control?: MutableRefObject<LiveControl | undefined>;
  /** Set as the editor closes to what its last save comes to, so what follows can wait for it. */
  closing?: MutableRefObject<Promise<void>>;
  /** Words a search matched, marked in the note until you edit or press Escape. */
  hits?: string[];
  /**
   * A picture whose words a search matched (docs/capture-step5-plan.md, part B item 3): brought
   * into view once the note opens, with the lines holding the words outlined for a few seconds.
   */
  pictureHit?: { path: string; words: string[] };
  /**
   * A table's row an Ask citation rests on (citedRow.ts, docs/ask-tables-plan.md step 3): once the
   * table is drawn, the row in view, its cited cells lit, the cursor after the table.
   */
  citedRow?: string;
  /** A block is to move to another note: its lines, from 1, and what it is. */
  onBlockToNote?: (u: { first: number; last: number; label: string; level?: number }) => void;
  /** Whether the note is private now, as the page last read it. */
  isPrivate?: boolean;
  /**
   * A file opened from outside the vault (docs/markdown-reader-plan.md), edited through its grant:
   * saved on a pause, and with nothing of the vault's (opened.ts).
   */
  opened?: OpenedPlace;
  /** Shown and never written: an opened file Pompom cannot write safely, which says why. */
  readOnly?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const pictureMenu = usePictureMenu(host, path, !!opened);
  /** Every privacy the note has had while open: what Back keeps is for one of them only. */
  const privacies = useRef(new Set<boolean>());
  if (isPrivate !== undefined) privacies.current.add(isPrivate);
  // A site's icon just kept: the links on screen get it without a reload.
  useEffect(() => {
    const again = () => view.current?.dispatch({ effects: redraw.of(null) });
    window.addEventListener("pompom-site-icons", again);
    return () => window.removeEventListener("pompom-site-icons", again);
  }, []);
  const view = useRef<EditorView | null>(null);
  /** The note's path now: a move of the open note changes it while this editor stays. */
  const pathNow = useRef(path);
  // Icon… from the note's menu in Files (18 November 2026): this note's own picker, so the
  // icon is set through the editor and one Cmd-Z undoes it.
  useEffect(() => {
    if (opened || readOnly) return;
    const ask = (e: Event) => {
      const a = (e as CustomEvent<NoteIconAsk>).detail;
      const v = view.current;
      if (a.handled || !v || a.path.normalize("NFC") !== pathNow.current.normalize("NFC")) return;
      // Held still while a move or rename of it runs: Files writes it through `note icon` instead.
      if (v.state.readOnly) return;
      a.handled = true;
      // The focus stays in the note, so the next Cmd-Z there takes the icon out (Claude review:
      // back in Files, Cmd-Z would undo Files' own last change instead).
      pickIcon(v, a.anchor);
    };
    window.addEventListener(NOTE_ICON_ASK, ask);
    return () => window.removeEventListener(NOTE_ICON_ASK, ask);
  }, [opened, readOnly]);
  /**
   * Where a held note went, when the page left it before following (its leaving waits for the
   * words typed meanwhile): they are saved there, while this editor still has the old path.
   */
  const movedTo = useRef<{ from: string; to: string } | undefined>(undefined);
  // Followed (the page is at the new path now): nothing more to redirect.
  if (movedTo.current && movedTo.current.from !== path) movedTo.current = undefined;
  pathNow.current = movedTo.current?.from === path ? movedTo.current.to : path;
  const [state, setState] = useState<SaveState>("saved");
  /** Ends the watch of the rows begun in this editor (tableNewRow.ts). */
  const unwatchRows = useRef<(() => void) | undefined>(undefined);
  /** This editor, to the tab's report of unsaved words (api.ts). */
  const editorId = useRef(`${Math.random()}`);
  /**
   * Words whose saves kept failing while an update reload waited, kept in this browser's storage and
   * read back the same: the reload may go, and they are offered back after it, never written over
   * the file by themselves (docs/version-check-plan.md, draft 4; rules 6 and 15).
   */
  const keptForReload = useRef<string | undefined>(undefined);
  // Words typed and not yet saved, or a clash not yet settled: the tab says so to the server, which
  // never moves to a new version under them, and filing waits to write the note. Cleared when
  // closing, once the last save is answered.
  // Words kept for an update reload whose saves kept failing hold nothing (draft 4): the reload may go.
  useEffect(
    () =>
      holdUnsaved(
        editorId.current,
        state !== "saved" && keptForReload.current === undefined,
        opened ? undefined : path,
      ),
    [state, path, opened],
  );
  const [notice, setNotice] = useState<string>();
  /** Typed here earlier and never saved, offered back. */
  const [draft, setDraft] = useState<Draft | undefined>();
  /** The note as last confirmed on disk by this editor: every save is checked against it. */
  const base = useRef<{ text: string; hash: string } | undefined>(undefined);
  /** The note as another app left it, when both changed it. */
  const [theirs, setTheirs] = useState<{ text: string; hash: string } | undefined>();
  /** "Use the other version" is being carried out: neither choice acts until it is done. */
  const taking = useRef(false);
  const [takingNow, setTakingNow] = useState(false);
  const resolved = useRef(new Map<string, string | null>());
  /** Links whose note exists but whose heading or block does not: Reading draws them as missing. */
  const broken = useRef(new Set<string>());
  /** Text offered back is waiting for an answer: its kept copy is left alone until then. */
  const offered = useRef(false);
  /** This editor's own copy of what it is typing (drafts.ts, typingCopy). */
  const typingRef = useRef<ReturnType<typeof typingCopy> | null>(null);
  /** Both changed the note: nothing is saved until the user chooses. */
  const conflict = useRef(false);
  /** Moves on with every edit, save and choice: a read begun before is out of date. */
  const generation = useRef(0);
  /** A change elsewhere seen while this one was unsaved: looked at once it is saved. */
  const recheck = useRef(false);
  /** The last few versions saved or read here, by hash: a put-back is worked out on one of them. */
  const versions = useRef(new Map<string, string>());
  /** Each version saved or read here counts one; the count at the last from elsewhere. */
  const sightings = useRef(0);
  const lastForeign = useRef(-1);
  /** The next save's own words and checkpoint, for a put-back. */
  const named = useRef<{ reason: string; checkpoint?: string } | undefined>(undefined);
  const engine = useRef<{
    /** `byItself`: no one asked for it, so a word begun meanwhile is not written half typed. */
    flush(byItself?: boolean): Promise<Outcome>;
    reconcile(): void;
    replace(text: string, by?: "you" | "agent" | "another app" | "unknown"): void;
  }>(undefined);
  const heads = useRef(onHeads);
  heads.current = onHeads;
  const icons = useRef(onIcon);
  icons.current = onIcon;
  const agentProps = useRef(onAgentProperties);
  agentProps.current = onAgentProperties;
  const propsShown = useRef(onPropertiesShown);
  propsShown.current = onPropertiesShown;
  const edited = useRef(onEdit);
  edited.current = onEdit;
  /** The headings now, mapped through each edit; read again only when an edit could change them. */
  const outlineNow = useRef<Heading[]>([]);
  /** The note was read whole for the headings in `outlineNow`. */
  const outlineWhole = useRef(false);
  const saved = useRef(onSaved);
  saved.current = onSaved;
  const toNote = useRef(onBlockToNote);
  toNote.current = onBlockToNote;
  const sendHeads = (h: Heading[], whole: boolean) => {
    outlineNow.current = h;
    outlineWhole.current = whole;
    heads.current?.(h);
  };
  /**
   * The headings of the whole note, for an edit that reaches every section: a long note that is
   * still being parsed is parsed to its end first (for up to 200 ms), and an edit that cannot wait
   * for that is refused, never made on a part of the list.
   */
  const wholeHeads = (): Heading[] | null => {
    if (outlineWhole.current) return outlineNow.current;
    const v = view.current;
    if (!v) return null;
    const tree = ensureSyntaxTree(v.state, v.state.doc.length, 200);
    if (!tree) return null;
    const h = headingsOf(v.state, tree);
    sendHeads(h, true);
    return h;
  };

  /** The note as saved, rendered: through the grant for an opened file. */
  const renderSaved = () =>
    opened
      ? renderOpened(opened)
      : call<Rendered>("render", { note: pathNow.current, target: "app" });
  const loadLinks = () =>
    // An opened file's links are the render map's alone: none reaches the vault.
    (opened
      ? Promise.resolve<Links>({
          note: path,
          outgoing: [],
          backlinks: [],
          backlinkCount: 0,
          unlinked: [],
        })
      : call<Links>("links", { note: pathNow.current, mentions: false })
    ).then(
      (l) => {
        const m = new Map<string, string | null>();
        const b = new Set<string>();
        for (const o of l.outgoing) {
          const target = o.raw
            .replace(/^!?\[\[/, "")
            .replace(/\]\]$/, "")
            .replace(/\|.*$/, "")
            .replace(/^!?\[[^\]]*\]\(/, "")
            .replace(/\)$/, "")
            .trim();
          m.set(target, o.to);
          m.set(target.replace(/#.*$/, ""), o.to);
          if (o.to && o.status !== "ok") b.add(target);
        }
        resolved.current = m;
        broken.current = b;
        // Drawn again with what the links lead to.
        view.current?.dispatch({ effects: redraw.of(null) });
      },
      () => {},
    );

  // A link within the note, or Back to one: the editor stays and lands on the place it names.
  const landedAt = useRef(at);
  useEffect(() => {
    if (landedAt.current === at) return;
    landedAt.current = at;
    if (view.current && at && !/^L\d+(?:-\d+)?$/.test(at)) landOnAnchor(view.current, at, false);
  }, [at]);

  // A click in the space just above the note's first line puts the cursor at the start of its
  // words, as Cmd-Up does: whatever the first line holds (a picture, a table, a link or a tag that
  // a click would open, a rule), there is a place to click to write before it (20 October 2026).
  useEffect(() => {
    const card = host.current?.closest<HTMLElement>(".note-card");
    if (!card) return;
    const down = (e: MouseEvent) => {
      const v = view.current;
      if (!v || e.button !== 0 || !(e.target instanceof Element)) return;
      // Only the empty space itself: words there (a banner, the note's facts) keep their clicks.
      if (e.target !== card && !e.target.classList.contains("live-kept")) return;
      const content = v.contentDOM.getBoundingClientRect();
      const first = v.coordsAtPos(v.viewport.from) ?? { top: content.top };
      const top = Math.max(content.top, first.top);
      if (e.clientY >= top || e.clientY < top - ABOVE_FIRST) return;
      if (e.clientX < card.getBoundingClientRect().left || e.clientX > content.right) return;
      e.preventDefault();
      v.focus();
      cursorDocStart(v);
      // Before a picture or a block drawn whole: the line across its top (gapCursor.ts).
      gapIfThere(v);
    };
    card.addEventListener("mousedown", down);
    return () => card.removeEventListener("mousedown", down);
  }, []);

  // A search hit in a picture: the picture outlined, once the note is drawn; again for a new search.
  const pictureKey = pictureHit
    ? [at ?? "", pictureHit.path, ...pictureHit.words].join("\u0000")
    : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: the picture and words, by their key
  useEffect(() => {
    // Back keeps the place it left: no scroll, no ring again (Claude review).
    if (!pictureHit || !host.current || cameBack()) return;
    // The note already open (a hit in it, found from the bar): the editor stays, so it is taken to
    // the picture's line here, which draws the picture to be found (Codex review). A note just
    // opening goes there as it opens.
    const v = view.current;
    const line = at ? /^L(\d+)$/.exec(at) : null;
    if (v && line && v.state.doc.length > 0) goToLineIn(v, Number(line[1]), "center", false);
    return outlinePicture(host.current, pictureHit.path, pictureHit.words);
  }, [pictureKey]);

  // A citation of a table's row (docs/ask-tables-plan.md, step 3). The note opens at the row's line,
  // as any citation does; once the table is drawn for the text as it is now, the table is chosen
  // whole, as a click at its edge chooses it, so it stays drawn and a first key writes after it; the
  // row, found by its row in the file (a sorted view's too), comes into view with its cited words
  // lit, found again in their cells, until the first key or click. A table not drawn, or the row
  // hidden by Show only: the row's line, as it opened, and nothing lit.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the row, by its address
  useEffect(() => {
    const cited = parseRow(citedRow);
    if (!cited || cameBack()) return;
    let done = false;
    let off: (() => void) | undefined;
    let frame = 0;
    let scrolled = false;
    const end = Date.now() + 8000;
    /** The table as chosen here, while it still is. */
    let chosenHere: { from: number; to: number } | undefined;
    // A key or a click before the row is found leaves the note where you took it; after, takes
    // the light off.
    const stop = () => {
      done = true;
      cancelAnimationFrame(frame);
      off?.();
      off = undefined;
      chosenHere = undefined;
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("cut", cut, true);
      window.removeEventListener("compositionstart", stop, true);
      window.removeEventListener("pointerdown", stop, true);
    };
    // A first Backspace, Delete or cut never takes the table you did not choose yourself: it only
    // takes the light off, and the table stays chosen, outlined, for a second to take it (Claude
    // review: one Backspace after the click removed the whole table).
    const stillChosen = () => {
      const sel = view.current?.state.selection;
      return (
        !!chosenHere &&
        sel?.ranges.length === 1 &&
        sel.main.from === chosenHere.from &&
        sel.main.to === chosenHere.to
      );
    };
    const key = (e: KeyboardEvent) => {
      // A modifier pressed on its own is the start of a shortcut, not a key yet: Cmd or Ctrl
      // before X keeps the guard for the X (Codex review: it was let go on the Cmd).
      if (MODIFIER_KEYS.has(e.key)) return;
      const removes =
        e.key === "Backspace" ||
        e.key === "Delete" ||
        ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "x");
      if (removes && stillChosen()) {
        e.preventDefault();
        e.stopPropagation();
      }
      stop();
    };
    // A cut from the menu bar or the right-click menu is guarded as Cmd-X is.
    const cut = (e: ClipboardEvent) => {
      if (stillChosen()) {
        e.preventDefault();
        e.stopPropagation();
      }
      stop();
    };
    // An input method's first composition is a key too.
    window.addEventListener("keydown", key, true);
    window.addEventListener("cut", cut, true);
    window.addEventListener("compositionstart", stop, true);
    window.addEventListener("pointerdown", stop, true);
    const tryLand = () => {
      if (done) return;
      if (Date.now() > end) return stop();
      frame = requestAnimationFrame(tryLand);
      const v = view.current;
      if (!v || v.state.doc.lines < cited.line) return;
      if (!v.state.facet(blocksStay) || !tableEditingOn()) return stop();
      const from = v.state.doc.line(cited.table).from;
      const drawnAt = wholeRanges(v.state).find((r) => r.from === from);
      if (!drawnAt) return;
      const box = v.contentDOM.querySelector<HTMLElement>(
        `.cm-lp-drawn-table[data-from="${from}"]`,
      );
      if (!box) {
        // Drawn only once on screen: brought there first.
        if (!scrolled) v.dispatch({ effects: EditorView.scrollIntoView(from, { y: "center" }) });
        scrolled = true;
        return;
      }
      // The row as answered: at its line while that line is still it, else the one line of the
      // table that is; none, or several, and nothing is lit (Codex review: rows swapped since).
      const doc = v.state.doc;
      const rowLine = rowLineNow(
        cited,
        (n) => (n >= 1 && n <= doc.lines ? doc.line(n).text : undefined),
        cited.table + 2,
        doc.lineAt(drawnAt.to).number,
      );
      if (rowLine === null) return stop();
      const tableEl = box.querySelector("table");
      const tr = tableEl ? trOf(tableEl, rowIndex(cited, rowLine)) : undefined;
      if (!tr || tr.hidden) return stop();
      cancelAnimationFrame(frame);
      // A cell to edit (Overdue's table dates in To do): its column found by its header as drawn,
      // and the cell editor opened there, its cursor at the end of the date; nothing chosen or lit.
      if (cited.edit !== undefined) {
        stop();
        const heads = Array.from(tableEl?.rows[0]?.cells ?? [], (th) => th.textContent ?? "");
        const col = cellToEdit(heads, cited.edit);
        const td = col !== null ? tr.cells[col] : undefined;
        tr.scrollIntoView({ block: "center" });
        if (td) openCellAt(v, box, td);
        return;
      }
      // Chosen whole, as a click at its edge chooses it: a first key, or an input method's
      // composition, writes after it past a blank line (stayKeys.ts), one Cmd-Z taking it out.
      v.dispatch({
        selection: { anchor: drawnAt.from, head: drawnAt.to },
        effects: choose.of(drawnAt),
      });
      chosenHere = { from: drawnAt.from, to: drawnAt.to };
      tr.scrollIntoView({ block: "center" });
      off = lightRanges(cellRanges(tr, cited.cells));
      // Lit until the first key or click, which `stop` hears.
    };
    frame = requestAnimationFrame(tryLand);
    return stop;
  }, [citedRow, at]);

  // A new search that opens the same note marks its own words.
  const hitKey = (hits ?? []).join("\u0000");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the words, by their joined key
  useEffect(() => {
    view.current?.dispatch({ effects: setHits.of(hits ?? []) });
  }, [hitKey]);

  // One editor per note, kept when the note it holds is moved or renamed: its path is read through
  // `pathNow`, so what it saves goes to where the note is now.
  // biome-ignore lint/correctness/useExhaustiveDependencies: made once, when the note opens
  useEffect(() => {
    if (!host.current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running: Promise<Outcome> | null = null;
    let closed = false;
    /**
     * This editor, held open while it is, and its own copy of what it types: no other editor writes
     * over it, and once this one closes it is text from earlier (hunt W, finding 7).
     */
    const editor = holdEditor();
    const copy = typingCopy(editor.owner);
    typingRef.current = copy;
    const keepTyping = copy.keep;
    /** The text when the editor closed, still to be saved. */
    let finalText: string | undefined;
    /** Why the last save failed; and whether the note was gone, so leaving it waits for nothing. */
    let failure: string | undefined;
    let gone = false;
    /** Gone from under unsaved words (LiveControl.detach): never saved at this path again. */
    let detached = false;
    /** The note was private when it opened: what Back keeps is for that note as it was. */
    let wasPrivate = false;
    /** When this editor opened: a rename or the bin since leaves nothing for Back to keep. */
    const openedAt = now();
    let sep = "\n";
    /** Whether the cursor has been in the text yet: Enter at rest goes back to it, or to the end. */
    let wroteHere = false;
    /**
     * Where the cursor was before the ⋯ menu's Edit properties opened the properties, mapped through
     * every edit since, and whether the note was at rest: a second press puts it back (18 November 2026).
     */
    let propsBefore: { selection: EditorSelection; resting: boolean } | undefined;
    /** Hide the properties again, the cursor back where it was before they opened; false if shut. */
    const closeProps = (v: EditorView): boolean => {
      if (!propertiesShown(v.state)) return false;
      // Never mid-word: an input method's choice is finished first.
      if (v.composing || v.compositionStarted) return false;
      const back = propsBefore;
      propsBefore = undefined;
      // Hidden again, the cursor back where it was before they opened; what was typed in them
      // stays, saved as any edit is, and one Cmd-Z still takes it back.
      v.dispatch({
        effects: openProperties.of(false),
        ...(back ? { selection: back.selection, scrollIntoView: true } : {}),
      });
      if (back?.resting) rest(v);
      else v.focus();
      return true;
    };
    /** A daily note's day, so its tasks' times can show late; looked at again each minute. */
    const day = /^Daily\/(\d{4}-\d{2}-\d{2})\.md$/.exec(path)?.[1];
    const ticking = day
      ? setInterval(() => view.current?.dispatch({ effects: redraw.of(null) }), 60_000)
      : undefined;
    const show = (s: SaveState) => {
      if (!closed) setState(s);
      if (s === "conflict") signal({ conflict: true });
      else if (s === "saved") signal({ conflict: false });
    };
    /** The note's text now, as it is written to disk, in its own line endings. */
    const textNow = () => (view.current ? view.current.state.sliceDoc() : finalText);
    /** Text as the editor counts it: one character per line break. */
    const inDoc = (text: string) => (sep === "\r\n" ? text.replace(/\r\n/g, "\n") : text);
    /** Remember a version as saved or read here, keeping the last few. */
    const remember = (v: { text: string; hash: string }, elsewhere = false) => {
      // Last in the order it was last seen, so the oldest seen goes first.
      versions.current.delete(v.hash);
      versions.current.set(v.hash, v.text);
      sightings.current++;
      // Another app, an agent or another tab: a put-back worked out before this is shown again
      // (docs/history-props-plan.md, section 7).
      if (elsewhere) lastForeign.current = sightings.current;
      if (versions.current.size > 6) {
        const oldest = versions.current.keys().next().value as string;
        versions.current.delete(oldest);
      }
      // A card waiting for this version (a capture added here) closes once the editor has it.
      tookVersion(pathNow.current, v.hash);
    };
    /** Put `text` in the editor, changing only what differs, as a change from elsewhere. */
    const replace = (
      text: string,
      by?: "you" | "agent" | "another app" | "unknown",
      /** A put this tab asked for: one step of the history, so one Cmd-Z takes it back. */
      ownStep = false,
      /** That put is a capture's addition: its step's undo is the capture's Undo. */
      capture?: { id: string; hash: string },
    ) => {
      const v = view.current;
      if (!v) return;
      const now = v.state.doc.toString();
      const next = inDoc(text);
      const d = difference(now, next);
      // Only at the lines that differ (an id added at several paragraphs' ends, as filing does, or
      // lines added in two places): one span from the first difference to the last would take in every
      // block between, and the drawing over them with it (19 November 2026: filed paragraphs
      // vanished; 17 December 2026: a picture, under a Chinese word being composed).
      // A capture's addition stays one span: its step remembers where its words are.
      const spanned = { ...d, insert: d.insert.split("\n").join(sep) };
      const changes = capture ? spanned : lineChanges(now, next, v.state.lineBreak);
      // The words being read or written stay where they are on the screen while lines arrive or go
      // above them (rule 15; Move all to today writes at the top of the day's note).
      const place = placeOf(v, d, capture ? undefined : (changes as ChangeSet));
      const tr = v.state.update({
        // A capture's addition is remembered where its words are (captureStep.ts).
        ...(capture ? withAddition(v.state, spanned, capture) : { changes }),
        annotations: [
          ...(ownStep ? [isolateHistory.of("full")] : [Transaction.addToHistory.of(false)]),
          remote.of(true),
          ...(by ? [writtenBy.of(by)] : []),
        ],
      });
      v.dispatch(tr);
      // Never while an input method composes: the page is not moved under its words (rule 15).
      if (place && !v.composing && !v.compositionStarted)
        keepAt(v, tr.changes.mapPos(place.pos, place.side), place.top);
    };
    const inGrant = opened && openedLinks(opened);
    const links: LiveLinks = {
      resolve: (t) =>
        resolved.current.get(t.trim()) ?? resolved.current.get(t.replace(/#.*$/, "").trim()),
      missing: (t) => broken.current.has(t.trim()),
      fileHref: inGrant ? inGrant.fileHref : fileHref,
      go: (to, anchor) => {
        // An opened file's link leads to another file in its grant, never to a note.
        if (inGrant) {
          if (to === opened.file && anchor && view.current) {
            landOnAnchor(view.current, anchor, false);
            landedAt.current = anchor;
          }
          void leaveTo(inGrant.href(to, anchor));
          return;
        }
        // Within this note, landed on at once, so the same link followed twice lands both times.
        if (to === pathNow.current && anchor && view.current) {
          landOnAnchor(view.current, anchor, false);
          // Landed: the address naming it next is not a reason to land again.
          landedAt.current = anchor;
        }
        void leaveTo(noteHref(to, anchor));
      },
      // Cmd-click in the Dock app's window: the note in a new window (3.3). An opened file's
      // links stay in its own window.
      ...(!inGrant && windowHandler()
        ? {
            goNew: (to: string, anchor?: string) => {
              if (!openInNewWindow(noteHref(to, anchor))) void leaveTo(noteHref(to, anchor));
            },
          }
        : {}),
      ...(inGrant
        ? {
            outside: (out: string | undefined) =>
              void choosePanel({
                grant: opened.grant,
                ...(out !== undefined ? { link: out } : {}),
              }),
          }
        : {}),
      peek: (to) => {
        if (inGrant) return links.go(to);
        // Beside the note in the side rail, its own place and marks kept: on the Note screen, and
        // on Today and a day's page, above the To do card (17 November 2026: "a").
        const href = previewHref(to, location.hash, true);
        if (href) location.hash = href;
        else links.go(to);
      },
      open: (target, to, at) => {
        if (inGrant) {
          if (to) void leaveTo(inGrant.href(to));
          return;
        }
        if (to) void leaveTo(noteHref(to));
        else if (to === null)
          // Its name in the trash: the link's card offers it back (trash plan 4.6).
          void makeLinked(view.current ?? undefined, target, at, (m) =>
            setNotice(`${target} was not made: ${m}`),
          );
      },
    };

    /**
     * The margin's facts for the note as saved: asked after a save and when it opens, never per key,
     * and shown only while the editor still holds exactly that text. The checkpoint they are
     * compared with is pinned for as long as the note is open.
     */
    let pinned: string | undefined;
    let marginAsk = 0;
    let marginTimer: ReturnType<typeof setTimeout> | undefined;
    const loadMargin = () => {
      const v = view.current;
      const cur = base.current;
      // Not while a rename or move runs: the note is leaving this path. An opened file has none.
      if (opened || !v || !cur || closed || waiting() || v.state.sliceDoc() !== cur.text) return;
      const doc = v.state.doc;
      const ask = ++marginAsk;
      const seen = seenOf(pathNow.current);
      const unseen = unseenFrom();
      void call<MarginData>("margin", {
        note: pathNow.current,
        ...(pinned ? { since: pinned } : {}),
        ...(seen.tip ? { seen: seen.tip } : {}),
        ...(seen.properties ? { seenProperties: seen.properties } : {}),
        ...(unseen === undefined ? {} : { unseen }),
      }).then(
        (d) => {
          if (closed || ask !== marginAsk || view.current !== v || v.state.doc !== doc) return;
          // The facts are about the file as the server read it: only if that is the text held here.
          if (d.base !== base.current?.hash) return;
          if (!pinned && d.checkpoint) pinned = d.checkpoint.commit;
          showMargin(v, d, doc);
          // What was compared is kept, so each ask goes further until all is told.
          if (d.more) askMarginSoon();
        },
        () => {},
      );
    };

    /**
     * A margin card's put-back, made by the `margin put-back` command in core: it reads the note
     * itself, refuses a stale base and the Private rule, and writes once. Here the note is saved
     * first and held still while it runs; the result is shown as one change, so one Cmd-Z undoes it.
     */
    const putBackBlock = async (ask: PutBackAsk): Promise<PutBackAnswer> => {
      const v = view.current;
      if (!v || waiting())
        return { ok: false, message: "The note is busy. Try again in a moment." };
      const again = (message: string): PutBackAnswer => {
        // Whatever the answer, what the margin shows is asked for again.
        askMarginSoon();
        return { ok: false, message };
      };
      if ((await flush()) !== "saved" || running || v.state.sliceDoc() !== base.current?.text)
        return again("Your latest edits are still being saved. Try again in a moment.");
      const cur = base.current;
      if (!cur || cur.hash !== ask.base || view.current !== v)
        return again("The note changed since this was shown. Look at it again.");
      v.dispatch({ effects: editing.reconfigure(writable(false)) });
      // A look at the disk already on its way is dropped; none is made until this is over.
      putting = true;
      generation.current++;
      // The words put back show at once, drawn over the block while the command writes them (14 November 2026: "it takes 2 - 3 secs for the Put it back to take effect"); the text, its
      // history and what is saved change only once the note holds them (putBackShow.ts).
      const { shown, ...asked } = ask;
      const early = shown && earlierRange(v.state.doc, shown.from, shown.to, shown.insert);
      if (early) v.dispatch({ effects: showEarlier.of(early) });
      const unshow = () => {
        if (view.current === v && early) v.dispatch({ effects: showEarlier.of(null) });
      };
      try {
        const r = await call<{ base: string; text: string }>("margin put-back", {
          note: pathNow.current,
          ...asked,
        });
        if (view.current !== v || v.state.sliceDoc() !== cur.text) {
          // Something moved the text meanwhile: the note on disk is looked at again.
          unshow();
          recheck.current = true;
          return again("The note changed meanwhile. Look at it again.");
        }
        const d = difference(v.state.doc.toString(), inDoc(r.text));
        v.dispatch({
          changes: { ...d, insert: d.insert.split("\n").join(sep) },
          selection: { anchor: Math.min(d.from, d.from + d.insert.length) },
          userEvent: "input.putback",
          // Exactly the server's text, which becomes the saved base: no guard may change it.
          filter: false,
          // Drawn as written now: the early drawing goes in the same step.
          effects: showEarlier.of(null),
          // Your own words, as they were: never another app's change (14 November 2026).
          annotations: [isolateHistory.of("full"), remote.of(true), writtenBy.of("you")],
          scrollIntoView: true,
        });
        base.current = { text: r.text, hash: r.base };
        remember(base.current);
        generation.current++;
        saved.current?.();
        void loadLinks();
        askMarginSoon();
        return { ok: true };
      } catch (e) {
        unshow();
        if (e instanceof CommandFailed && e.code === "conflict") recheck.current = true;
        return again((e as Error).message);
      } finally {
        putting = false;
        if (view.current === v) v.dispatch({ effects: editing.reconfigure(writable(!readOnly)) });
        if (missed || recheck.current) {
          missed = false;
          reconcile();
        }
      }
    };

    /**
     * The line under the title's Undo: `margin put-back-properties` in core works the agents'
     * changes out again and writes once. Writing stays open meanwhile (never the block put-back's
     * pause, rule 15): the answer comes in as a change to the properties alone, laid over anything
     * typed since, so later keys, an input method's word and their undo steps are kept, and the
     * selection and scroll stay. On a conflict the margin is read once more and Undo sent again if the
     * same agents still hold the same fields; otherwise the line is drawn again from that reading
     * (docs/props-agent-line-plan.md, section 3).
     */
    /**
     * The line's Undo under way, from the click until it answers: leaving the note and closing the
     * editor wait for it, so the put-back is never dropped or raced by the last save (Opus review).
     */
    let propsUndo: Promise<unknown> | null = null;
    /** The hashes of this editor's own saves in a row, the oldest first (see the save). */
    let ownSaves: string[] = [];
    /** Whether the note on disk has moved from `hash` only by this editor's own saves since. */
    const onlyOwnSince = (hash: string) =>
      ownSaves.includes(hash) && ownSaves.at(-1) === base.current?.hash;
    const putBackProperties = (ask: PropertiesAsk): Promise<PropertiesAnswer> => {
      if (propsUndo)
        return Promise.resolve({ ok: false, message: "The note is busy. Try again in a moment." });
      const going = putPropertiesBack(ask);
      propsUndo = going;
      const done = () => {
        if (propsUndo === going) propsUndo = null;
      };
      going.then(done, done);
      return going;
    };
    const putPropertiesBack = async (ask: PropertiesAsk): Promise<PropertiesAnswer> => {
      const busy = { ok: false, message: "The note is busy. Try again in a moment." } as const;
      const v = view.current;
      if (!v || waiting() || putting) return busy;
      if ((await flush()) !== "saved" || view.current !== v)
        return {
          ok: false,
          message: "Your latest edits are still being saved. Try again in a moment.",
        };
      const redraw = () => {
        askMarginSoon();
        return { ok: false, redraw: true } as const;
      };
      let { base: asked, since } = ask;
      for (let tries = 0; tries < 2; tries++) {
        // A save on its way ends first: the put-back never runs beside one.
        while (running && view.current === v && !closed) await running;
        const cur = base.current;
        if (!cur || putting || view.current !== v || closed) return busy;
        if (cur.hash !== asked) {
          // The line was drawn before a save of yours: the agents' change is the same one, read
          // again against the note as you saved it, and what you typed since is laid over the
          // put-back as at any Undo (rule 15: Undo never only redraws because you saved).
          const again = tries === 0 ? await stillHeld(ask, asked) : null;
          if (!again) return redraw();
          ({ base: asked, since } = again);
          continue;
        }
        putting = true;
        generation.current++;
        // In the editor's own terms (lines joined by "\n"), whatever the file's line ends.
        const from = inDoc(cur.text);
        /** From the saved text to the editor's, kept up to date while the command writes. */
        const typed = {
          changes: ChangeSet.of([difference(from, v.state.doc.toString())], from.length),
        };
        undoing.add(typed);
        let conflicted = false;
        try {
          const r = await call<{ base: string; text: string }>("margin put-back-properties", {
            note: pathNow.current,
            fields: ask.fields,
            base: asked,
            since,
          });
          const d = difference(from, inDoc(r.text));
          const fits = d.to <= frontMatterEnd(from);
          if (view.current !== v || closed) {
            // Closed while it wrote: the last save waits for this (propsUndo), and saves what was
            // typed laid over the put-back, against the note as the put-back left it.
            const last = finalText === undefined ? undefined : inDoc(finalText);
            if (last !== undefined && fits && last.slice(0, d.to) === from.slice(0, d.to)) {
              const next = last.slice(0, d.from) + d.insert + last.slice(d.to);
              finalText = next.split("\n").join(sep);
              base.current = { text: r.text, hash: r.base };
            }
            return { ok: true };
          }
          // The disk holds the put-back now, whatever the editor does with it.
          base.current = { text: r.text, hash: r.base };
          remember(base.current);
          generation.current++;
          // Only the properties may change, and only where nothing was typed since the save; else
          // the editor's text (your edit in Edit properties) is saved over it and the line redrawn.
          if (!fits || typed.changes.touchesRange(0, d.to)) return redraw();
          v.dispatch({
            changes: ChangeSet.of(
              [{ from: d.from, to: d.to, insert: d.insert.split("\n").join(sep) }],
              from.length,
            ).map(typed.changes),
            // Your own act, one step of its own: one Cmd-Z gives the agent's values back as yours.
            annotations: [isolateHistory.of("full"), remote.of(true), writtenBy.of("you")],
            // Not "input": typing never reaches the hidden properties (keepPropertiesWhole); this
            // is Pompom's own change to them.
            userEvent: "putback.properties",
          });
          saved.current?.();
          void loadLinks();
          askMarginSoon();
          return { ok: true };
        } catch (e) {
          // Whether it was written is not known: the disk is looked at before anything is saved.
          recheck.current = true;
          if (!(e instanceof CommandFailed && e.code === "conflict"))
            return { ok: false, message: (e as Error).message };
          conflicted = true;
        } finally {
          undoing.delete(typed);
          putting = false;
          // What was typed meanwhile is saved now, over the note as the put-back left it; after a
          // conflict or a missed look, the disk is looked at first.
          // A failed Undo too: the words are saved whatever happened (Codex review), the hash check
          // guarding against a write the answer did not report.
          const now = base.current;
          if (view.current === v && !closed && now && (textNow() !== now.text || unsettled()))
            void flush();
          else if (view.current === v && !closed && (missed || recheck.current)) {
            missed = false;
            reconcile();
          }
        }
        if (!conflicted || tries > 0) break;
        const again = await stillHeld(ask);
        if (!again) break;
        ({ base: asked, since } = again);
      }
      return redraw();
    };
    /**
     * The margin read once more, against the same checkpoint: the base to send Undo again with, if
     * the same agents still hold the same fields with the same values, once the editor holds the
     * note the margin read (a change from disk is taken in by reconcile first; a moment is allowed).
     */
    const stillHeld = async (
      ask: PropertiesAsk,
      /**
       * The base the line was drawn against: when only your own saves have moved the note on from it
       * (looked at after the wait, so a Keep mine meanwhile counts), typing since is no reason to stop.
       */
      drawnAt?: string,
    ): Promise<{ base: string; since: string } | null> => {
      try {
        const d = await call<MarginData>("margin", { note: pathNow.current, since: ask.since });
        if (!d.checkpoint) return null;
        /** Your own saves only, since the margin's reading too (typing on can save meanwhile). */
        const ownOnly = () =>
          drawnAt !== undefined && onlyOwnSince(drawnAt) && onlyOwnSince(d.base);
        for (let i = 0; i < 20 && base.current?.hash !== d.base && !ownOnly(); i++) {
          if (closed) return null;
          await new Promise((r) => setTimeout(r, 100));
        }
        const own = ownOnly();
        const at = base.current?.hash;
        if (!at || (at !== d.base && !own) || (!own && textNow() !== base.current?.text))
          return null;
        const now = new Map((d.properties ?? []).map((c) => [c.field, c]));
        // The very change shown, every part of it: else Undo would do something not on the line
        // (Codex review).
        const said = (c: PropertyChange) =>
          JSON.stringify([c.kind, c.names, c.before, c.after, c.added ?? null, c.removed ?? null]);
        const same =
          now.size === ask.changes.length &&
          ask.changes.every((c) => {
            const n = now.get(c.field);
            return n !== undefined && said(n) === said(c);
          });
        // After your own saves only, the Undo goes against the note as you last saved it.
        return same ? { base: own ? at : d.base, since: d.checkpoint.commit } : null;
      } catch {
        return null;
      }
    };

    /**
     * Cmd-Z reached a capture added here (captureStep.ts): its words are out of the editor already,
     * and the capture's Undo (`capture unkeep`, the journal's inverse) takes them and its attachments
     * out of the note on disk, so the capture waits in the tray again. The editor stays writable:
     * nothing is saved and nothing from disk is taken in until the Undo has answered, and what was
     * typed meanwhile is saved then, over the note as the Undo left it. Typing after the addition was
     * undone first, so if that typing was saved, the note is written back to the addition's own
     * version before the Undo. Refused, the words come back where they were, over what was typed
     * since, and the line says where it can be undone instead. One at a time: Cmd-Z waits while one
     * is being made (`undoStep`).
     */
    const unkeepAdded = async (v: EditorView, a: Added, tr: Transaction) => {
      /** What changed in the editor since this undo, so the words can come back where they are. */
      const since = { changes: ChangeSet.empty(tr.state.doc.length) };
      const back = async (why: string) => {
        while (view.current === v && !closed && wordWait.waits())
          await new Promise((r) => setTimeout(r, 40));
        if (view.current === v && !closed) {
          // As no one's change: the note on disk has them still. Your own capture's words, never
          // marked as another app's (Claude's review, 14 November 2026).
          v.dispatch({
            changes: tr.changes.invert(tr.startState.doc).map(since.changes),
            annotations: [Transaction.addToHistory.of(false), remote.of(true), writtenBy.of("you")],
          });
          setNotice(why);
        }
        recheck.current = true;
      };
      undoing.add(since);
      if (putting || waiting()) {
        // Another Undo or put-back is being made (an undo that came another way than Cmd-Z), or the
        // note is held for a move. What is typed while the words wait to come back is still followed
        // (Claude's review).
        returning++;
        await back("Not undone: another change was being made. Undo it from History.").finally(
          () => returning--,
        );
        undoing.delete(since);
        // Waiting for an input method, they may come back after the other Undo has saved the note
        // without them: no one's change, they start no save of their own.
        if (view.current === v && !closed) void flush();
        return;
      }
      putting = true;
      generation.current++;
      let done = false;
      /** Whether the disk held the editor's whole text just before the Undo, nothing here unsaved. */
      let whole = false;
      try {
        // A save on its way ends at its next turn (`putting`), with the note as it was then.
        if (running) await running;
        const cur = base.current;
        // Refused here, it still ends below: saving and leaving wait on `putting` (Codex recheck).
        if (!cur || conflict.current) await back(NOT_UNDONE);
        else {
          // Also when a save after it had no answer: the note may hold words undone here since.
          const lost = unsettled();
          if (cur.hash !== a.hash || lost) {
            // The addition's own version, as the editor had it before this undo.
            const itself = tr.startState.sliceDoc();
            const w = await call<{ hash: string }>("note write", {
              note: pathNow.current,
              text: itself,
              expected: cur.hash,
              ...saveName(cur),
            }).catch(async (e: unknown) => {
              if (e instanceof CommandFailed && (e.code === "unavailable" || e.code === "failed"))
                await mayBeMade(cur, itself);
              // Saves do not get through just now, but the note was at the addition's version: the
              // Undo is still made, and the save after it settles what the note holds.
              if (
                lost &&
                cur.hash === a.hash &&
                e instanceof CommandFailed &&
                e.code !== "conflict"
              )
                return undefined;
              throw e;
            });
            if (w) {
              base.current = { text: itself, hash: w.hash };
              remember(base.current);
            }
          }
          whole = !unsettled() && base.current?.text === tr.startState.sliceDoc();
          const r = await call<{ state: string }>("capture unkeep", { id: a.id });
          if (r.state !== "ready") await back("Not undone in full: it waits for you in History.");
          else done = true;
        }
      } catch (e) {
        await back(
          e instanceof CommandFailed && e.code === "conflict"
            ? NOT_UNDONE
            : `Not undone: ${(e as Error).message}`,
        );
      } finally {
        undoing.delete(since);
      }
      // Undone on disk: the note as the Undo left it is the editor's base, once read.
      if (done) {
        const left = tr.state.sliceDoc();
        const src = await renderSaved().then(
          (n) => n.source,
          () => undefined,
        );
        if (src && inDoc(src.text) === tr.state.doc.toString()) {
          base.current = src;
          remember(src);
          generation.current++;
          saved.current?.();
          void loadLinks();
          askMarginSoon();
        } else {
          // Not read, or changed elsewhere since: the Undo itself went through, so its own version is
          // the text the editor had then, by that text's hash. The disk is looked at below, or once
          // what was typed is saved; a change from elsewhere is then taken in, or said as a conflict.
          // With words here the disk never had (a save that failed before the Undo), that text is no
          // version of the note: the base stays, so they still count as unsaved, and are never
          // replaced by what the disk holds (Gemini's review, 17 December 2026).
          const hash = whole ? await fingerprint(left) : undefined;
          // No hash could be made (fingerprint's other answer is no version the server knows).
          if (hash !== undefined && !hash.startsWith("text:")) {
            base.current = { text: left, hash };
            remember(base.current);
            generation.current++;
          }
          recheck.current = true;
        }
      }
      putting = false;
      // What was typed meanwhile is saved now, whatever is still to be looked at: the hash it is
      // saved over guards a note that is not as thought here, which is then said as a conflict. Left
      // to wait for a look, it was never saved, as a look waits on unsaved words (17 December 2026).
      const cur = base.current;
      if (view.current === v && !closed && cur && (textNow() !== cur.text || unsettled()))
        void flush();
      else if (missed || recheck.current) {
        missed = false;
        reconcile();
      }
    };

    /** After a save, a moment of quiet first: continuous typing saves often, and the margin waits. */
    const askMarginSoon = () => {
      clearTimeout(marginTimer);
      marginTimer = setTimeout(loadMargin, 1200);
    };

    /** Saves Pompom refused while an update reload waits (docs/version-check-plan.md, draft 4). */
    const refused = refusedSaves();
    /** The last save was not taken as sent ("usage"): one the reload, once it starts, wakes. */
    let refusedAsSent = false;
    // A save refused before the build look found the update: the reload starting tries it again,
    // so it is counted and never left holding the reload for ever (Codex review, 27 November 2026).
    // A retry already waiting is left to come at its time: the reload's line is said again on
    // every look that finds the build, which must not undo the slowing (a-request-loop).
    const wakeRefused = () => {
      if (
        refusedAsSent &&
        refused.mayRetryOnReload() &&
        !running &&
        !closed &&
        reloadState() !== undefined
      )
        saveByItself();
    };
    window.addEventListener(RELOAD_EVENT, wakeRefused);
    // Focus, or the reload asked again (the page in sight, Reload pressed, an editor settled): a
    // retry waiting at the slow pace goes now, once, so a server back is not left for 5 minutes.
    const wakeWaiting = () => {
      if (refusedAsSent && !running && !closed && refused.wake()) saveByItself();
    };
    window.addEventListener("focus", wakeWaiting);
    window.addEventListener(RELOAD_ASK_EVENT, wakeWaiting);
    /** Saving tried again after a failure that passes, and how long until the next try. */
    let retry: ReturnType<typeof setTimeout> | undefined;
    let retryMs = 1000;
    /** The line a failed save showed: taken away once a save goes through. */
    let failedNotice: string | undefined;
    /**
     * Texts sent in saves whose answer was lost in passing (Pompom stopping as it saved): such a
     * save may have been made. If the note then holds exactly one of them, it is this editor's own
     * save, not another app's change, and saving goes on from it unseen (hunt W, finding 6). Each
     * names the version it was sent over, and counts only while that is still the base: a base
     * taken in from elsewhere since ends it (Claude's review).
     */
    let unanswered: { over: object; hashes: Set<string> } | undefined;
    /**
     * The name each save over this version goes by, every try of it the same: the server then knows
     * a try that was made, its answer lost, from another window's save of the same words.
     */
    const names = new WeakMap<object, { save: string; attempt: number }>();
    const saveName = (over: object) => {
      const save =
        names.get(over)?.save ??
        Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join("");
      const named = { save, attempt: (names.get(over)?.attempt ?? 0) + 1 };
      names.set(over, named);
      return named;
    };
    /** A save over `over` whose answer does not say whether it was made. */
    const mayBeMade = async (over: object, text: string) => {
      const hash = await fingerprint(text);
      if (unanswered?.over !== over) unanswered = { over, hashes: new Set() };
      unanswered.hashes.add(hash);
      // An opened file's hash is of its own bytes, its line ends and byte mark as they were; its
      // text is read without them, as the editor's is: known by the text too (Gemini's review).
      if (opened) unanswered.hashes.add(`text:${text}`);
    };
    /** Whether such a save may be what the disk holds: the base is then no proof of what is saved. */
    const unsettled = () => unanswered !== undefined && unanswered.over === base.current;
    /** Whether the note on disk is this one, sent by a save whose answer was lost. */
    const sentBefore = (src: { text: string; hash: string }) =>
      unsettled() &&
      (unanswered?.hashes.has(src.hash) || unanswered?.hashes.has(`text:${src.text}`)) === true;
    /** A text's hash as Pompom gives a note's (SHA-256 of its UTF-8), or the text itself without one. */
    const fingerprint = async (text: string) => {
      try {
        const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
        return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
      } catch {
        return `text:${text}`;
      }
    };
    /**
     * Whether there is a note here to save to or choose about: with none (gone, too large, no longer
     * readable) you may leave, your words set aside. A note handed over (`detach`) stays gone.
     */
    const noneHere = (none: boolean) => {
      gone = none || detached;
    };
    /**
     * Whether a note gone from here may be left with its words unsaved: a vault note's are set aside
     * as it closes (`note keep`); an opened file's only copy is this browser's, so it is left once
     * that is there, read back the same (an outside read, 24 December 2026).
     */
    const leftSafely = () => {
      if (!gone) return false;
      const text = textNow();
      if (!opened || text === undefined) return true;
      keepTyping(pathNow.current, text);
      if (copy.holds(pathNow.current, text)) return true;
      failure = "this browser has no room to keep a copy, so copy your words before leaving";
      return false;
    };
    /** The two versions are here to choose between: nothing is tried again until you do. */
    const chooseWith = (src: { text: string; hash: string }) => {
      noneHere(false);
      conflict.current = true;
      // Read here, from elsewhere: Keep mine or Take theirs makes it the base, and a put-back worked
      // out before it is shown, never made silently (review, 22 November).
      remember(src, true);
      setTheirs(src);
      // The line about a save to try again, or a page kept open for it, has had its answer.
      failedNotice = undefined;
      retryMs = 1000;
      setNotice((n) => (n?.startsWith("Not saved") ? undefined : n));
    };
    /** A word being composed, in the note or in a table's cell, holds the saves made by themselves. */
    const wordWait = composeWait(() => {
      const v = view.current;
      return (
        !!v && (v.composing || v.compositionStarted || !!v.state.field(heldTable, false)?.composing)
      );
    });
    const around = host.current;
    around.addEventListener("compositionstart", wordWait.began, true);
    /** Somebody asked for the save that is running, or joined it: it goes on to the end. */
    let waitedOn = false;
    const savedAgain = () => {
      noneHere(false);
      refused.saved();
      refusedAsSent = false;
      keptForReload.current = undefined;
      unanswered = undefined;
      retryMs = 1000;
      if (failedNotice === undefined) return;
      const was = failedNotice;
      failedNotice = undefined;
      if (!closed) setNotice((n) => (n === was ? undefined : n));
    };
    /** Nothing here is unsaved: the server has confirmed it. */
    const settled = (text: string): Outcome => {
      // The browser's copy is no longer needed, unless it is newer typing, perhaps in another
      // editor on this note.
      copy.clearIfSaved(pathNow.current, text);
      savedAgain();
      show("saved");
      return "saved";
    };
    const tryAgain = (ms: number) => {
      clearTimeout(retry);
      if (!closed) retry = setTimeout(saveByItself, ms);
    };
    /** Held back while the note is moved or written by a command: asked again in a moment. */
    const saveLater = (): Outcome => {
      if (textNow() !== base.current?.text || unsettled()) tryAgain(1000);
      return "failed";
    };
    /**
     * Save until what is on disk is what is typed: always the text as it is now, never an older
     * copy, so typing during a save, or undoing back to the saved text, is saved in its turn.
     */
    const flush = (byItself = false): Promise<Outcome> => {
      clearTimeout(timer);
      clearTimeout(retry);
      refused.trying();
      if (!byItself) waitedOn = true;
      if (running) return running;
      if (detached) return Promise.resolve("failed");
      // Held for a move: the note is leaving this path, so nothing is written here. What is typed
      // stays in the editor and is saved at the new path once the move is over.
      if (waiting() && !closed) return Promise.resolve(saveLater());
      // A command is writing the note on purpose (a put-back, a capture's addition undone): its
      // answer is the note's next version, and the editor takes it in then.
      // So are words an undo took out and is putting back: the note is never saved without them.
      if ((putting || returning > 0) && !closed) return Promise.resolve(saveLater());
      waitedOn = !byItself;
      const run: Promise<Outcome> = (async (): Promise<Outcome> => {
        for (let turn = 1; ; turn++) {
          if (detached) return "failed";
          // A command writing the note on purpose: this save ends here, at its next turn.
          if (putting && !closed) return saveLater();
          const text = textNow();
          const cur = base.current;
          if (text === undefined || !cur) return "saved";
          if (conflict.current) return "conflict";
          // Undone or typed back to the base while an answer is missing: that save may have been made,
          // so the base may not be what the disk holds. Sent again over the base, which writes
          // nothing if it is, and finds the save that was made if not (Codex, 17 December 2026).
          if (text === cur.text && !unsettled()) {
            return settled(text);
          }
          // A word begun while the save before was on its way: this one waits for it too, unless
          // somebody asked for a save. Given up here and now, so that one asked for finds none
          // running and makes its own.
          if (turn > 1 && !waitedOn && !closed && wordWait.waits()) {
            running = null;
            show("editing");
            clearTimeout(timer);
            timer = setTimeout(saveByItself, COMPOSE_LOOK_MS);
            return "failed";
          }
          // Words typed since they were kept for the reload: held again, and saving goes on.
          if (keptForReload.current !== undefined && keptForReload.current !== text) {
            keptForReload.current = undefined;
            holdUnsaved(editorId.current, true, opened ? undefined : pathNow.current);
          }
          show("saving");
          // A put-back's save carries its own words, and is a checkpoint of its own.
          const naming = named.current;
          try {
            const r: { hash: string; changedAfter: boolean; checkpoint?: string } = opened
              ? await writeOpened(opened, text, cur.hash, saveName(cur))
              : await call("note write", {
                  note: pathNow.current,
                  text,
                  expected: cur.hash,
                  ...saveName(cur),
                  ...(naming ? { reason: naming.reason, checkpoint: true } : {}),
                });
            if (naming && named.current === naming) {
              named.current = undefined;
              if (r.checkpoint) naming.checkpoint = r.checkpoint;
            }
            // A run of our own saves, each over the one before with nothing from elsewhere between:
            // an Undo on the agents' line drawn before them still stands (stillHeld).
            ownSaves =
              ownSaves.at(-1) === cur.hash && !r.changedAfter
                ? [...ownSaves.slice(-5), r.hash]
                : [cur.hash, r.hash];
            base.current = { text, hash: r.hash };
            remember(base.current);
            generation.current++;
            if (r.changedAfter) recheck.current = true;
            saved.current?.();
            void loadLinks();
            askMarginSoon();
          } catch (e) {
            if (e instanceof CommandFailed && e.code === "conflict") {
              // Not a try of this save's that landed, as far as the server can tell.
              let unread: unknown;
              const now = await renderSaved().catch((e: unknown) => {
                unread = e;
                return undefined;
              });
              // With the words back at the version they were typed on and the note holding those very
              // words, there is nothing to choose between. Holding any others, you choose: a try
              // whose answer was lost may have been made, by itself or with another app's change on
              // top of it, and then what was put back here is not on the disk; what was typed last
              // is never dropped unsaid (Codex, 17 December 2026; an outside read, 24 December 2026).
              if (text === cur.text && now?.source && !closed && now.source.text === text) {
                if (textNow() !== text) {
                  unanswered = undefined;
                  continue;
                }
                recheck.current = true;
                return settled(text);
              }
              // Changed elsewhere too, but that version could not be read just now: there is
              // nothing to choose between yet, so it is a save to try again. The next try is
              // refused the same way, changing nothing, and reads it then.
              if (!now?.source && !closed) {
                // Too large, or no longer readable: that may never pass, so you may leave.
                noneHere(unread instanceof CommandFailed && unread.code !== "unavailable");
                failure = "it was changed somewhere else, and that version could not be read";
                refusedAsSent = false;
                failedNotice =
                  "Not saved yet: this was changed somewhere else, and that version could not be read just now. Your text is kept here, and saving is tried again.";
                setNotice(failedNotice);
                tryAgain(retryMs);
                retryMs = Math.min(retryMs * 2, 30_000);
                show("editing");
                return "failed";
              }
              // Nothing is overwritten, either way, until the user chooses.
              conflict.current = true;
              if (now?.source && !closed) chooseWith(now.source);
              show("conflict");
              return "conflict";
            }
            failure = (e as Error).message;
            if (e instanceof CommandFailed && e.code === "not_found") gone = true;
            // Pompom restarting or an answer cut short passes: saving is tried again by itself,
            // sooner then less often, and the line goes once a save goes through (K0001).
            const passing = e instanceof CommandFailed && e.code === "unavailable";
            // Every attempt over this very base, however many, by its hash (Codex: a few kept could
            // lose the one that landed); a base taken in since, even with the same hash, is another
            // object and ends them all.
            // "failed" too: the note may be written and only what follows have failed.
            if (passing || (e instanceof CommandFailed && e.code === "failed"))
              await mayBeMade(cur, text);
            // Refused, with the words back at the version they were typed on and an earlier answer
            // missing: the note itself says whether that save was made.
            if (
              !passing &&
              !closed &&
              base.current === cur &&
              unsettled() &&
              textNow() === cur.text
            ) {
              const src = (await renderSaved().catch(() => undefined))?.source;
              if (src && base.current === cur && !closed) {
                if (src.hash === cur.hash) {
                  unanswered = undefined;
                  continue;
                }
                chooseWith(src);
                show("conflict");
                return "conflict";
              }
              tryAgain(retryMs);
              retryMs = Math.min(retryMs * 2, 30_000);
            }
            const said = passing
              ? "Not saved yet: Pompom is not answering just now. Your text is kept here, and saving is tried again."
              : `Not saved: ${(e as Error).message.replace(/\.$/, "")}. Your text is kept here.`;
            if (!closed) {
              setNotice(said);
              failedNotice = said;
            }
            if (passing && !closed) {
              tryAgain(retryMs);
              retryMs = Math.min(retryMs * 2, 30_000);
            }
            // Pompom answered and refused, with an update reload waiting (a page older or newer
            // than its server): tried again after 5 seconds, then twice as late each time up to
            // 5 minutes (a-request-loop: never the whole note every 5 seconds for ever), and after
            // three refusals of the same words, once they are kept in this browser and read back
            // the same, the reload may go and offers them back after it (draft 4). Words this
            // browser cannot keep (storage full) keep the line above and are tried at that pace;
            // the next edit tries at once. Never while Pompom is not answering: a
            // reload then would put the browser's error page in place of the note.
            // Only a request Pompom could not take as sent ("usage": a page older or newer than
            // its server), never a note gone, a sign-out or a refusal of the words (Claude's review).
            refusedAsSent = e instanceof CommandFailed && e.code === "usage";
            if (!passing && refusedAsSent && !opened && !closed && reloadState() !== undefined) {
              const next = refused.refused(
                text,
                (t) => !!typingRef.current?.holds(pathNow.current, t),
              );
              if (next === "keep") {
                keptForReload.current = text;
                holdUnsaved(editorId.current, false);
                reloadKeepsWords();
              } else tryAgain(next);
            }
            show("editing");
            return "failed";
          }
        }
      })().finally(() => {
        if (running === run) running = null;
        if (recheck.current) reconcile();
      });
      running = run;
      return run;
    };
    /** A save on a timer: never in the middle of a word an input method is composing. */
    const saveByItself = () => {
      if (closed || !wordWait.waits()) return void flush(true);
      clearTimeout(timer);
      timer = setTimeout(saveByItself, COMPOSE_LOOK_MS);
    };

    /**
     * Look at the note as it is on disk. Taken in only if nothing here is unsaved and nothing has
     * happened since the look began; otherwise looked at again once this text is saved.
     */
    /**
     * Files pasted or dropped: stored as attachments, then embedded where they were put, wherever
     * that place has moved to by the time they are stored.
     */
    const addFiles = (ed: EditorView, files: File[], pos: number) => {
      // Nothing is written into an opened file's folder but the file itself (plan, Reading). A
      // Markdown file put there is one to open: macOS's panel asks for it by name.
      if (opened) {
        const name = files.map((f) => f.name).find((n) => /\.(md|markdown|mdown|mkd)$/i.test(n));
        if (name !== undefined) return void choosePanel({ dropped: name });
        return setNotice(NO_ATTACHING);
      }
      const id = ++spotIds;
      // Said of files before these: these are waited for.
      goWithout = false;
      ed.dispatch({ effects: addSpot.of({ id, pos }) });
      void Promise.all(files.map(attachFile)).then(
        async (embeds) => {
          // Held still (a put-back, a version being taken), the note takes nothing in: the links
          // wait for it, or they would be lost and their place never let go (21 December 2026).
          while (view.current === ed && !closed && ed.state.readOnly)
            await new Promise((r) => setTimeout(r, 40));
          if (view.current !== ed) return;
          const at = ed.state.field(spots).get(id);
          if (at === undefined) return;
          // Let go above the first line, its place is in the properties out of sight: under them.
          const under = propertiesShown(ed.state) ? 0 : propertiesEnd(ed.state);
          const place = Math.min(Math.max(at, under), ed.state.doc.length);
          try {
            ed.dispatch({
              // Pictures put in together make one row (pictureDrop.ts). Dropped on the Echoes
              // section, which is read-only: above it.
              changes: placeFiles(ed.state, place, embeds, sep),
              effects: dropSpot.of(id),
              // Pasted while writing: it lands even if the note was put at rest meanwhile, as a step
              // of its own.
              annotations: [restControl.of(true), isolateHistory.of("full")],
            });
            // All in: the question about leaving without them is over.
            if (!adding(ed)) setNotice((n) => (n === LEAVE_WITHOUT ? undefined : n));
          } catch (e) {
            // The place is let go whatever happens: leaving waits for it.
            ed.dispatch({ effects: dropSpot.of(id) });
            notAdded++;
            setNotice(`Not added: ${(e as Error).message}`);
          }
        },
        (err: Error) => {
          if (view.current === ed) ed.dispatch({ effects: dropSpot.of(id) });
          notAdded++;
          setNotice(`Not added: ${err.message}`);
        },
      );
    };

    /** How many times files put in could not be stored: leaving stays, for the reason to be read. */
    let notAdded = 0;
    /** The last leave asked for was let go of the words in + New row's fields, or there were none. */
    let rowsLeft = false;
    /** Storing them has taken long, and that was said: the next leave goes without them. */
    let goWithout = false;
    const adding = (v: EditorView) => v.state.field(spots).size > 0;
    /**
     * Leaving waits for files being stored, which are in the note only once their link is written
     * (21 December 2026): false if one could not be since `before`, so the page stays and says why.
     */
    const added = async (v: EditorView, before: number): Promise<boolean> => {
      if (!adding(v)) goWithout = false;
      if (goWithout) return true;
      const slow = setTimeout(() => setNotice(STILL_ADDING), 400);
      const until = Date.now() + LEAVE_WITHOUT_MS;
      while (view.current === v && !closed && adding(v) && Date.now() < until)
        await new Promise((r) => setTimeout(r, 40));
      clearTimeout(slow);
      if (view.current === v && !closed && adding(v)) {
        goWithout = true;
        setNotice(LEAVE_WITHOUT);
        announce(LEAVE_WITHOUT);
        return false;
      }
      setNotice((n) => (n === STILL_ADDING ? undefined : n));
      return notAdded === before;
    };

    /** Held by a rename or move: no save and no look at the disk until it is over, then one. */
    let held = false;
    let missed = false;
    /**
     * What was typed since the text last saved, from the moment a hold began until it has been laid
     * over the note as the move left it: the editor stays writable meanwhile, and nothing typed is lost.
     */
    let sinceBase: ChangeSet | null = null;
    /** What changed in the editor since Cmd-Z took out a capture's addition, while its Undo runs. */
    const undoing = new Set<{ changes: ChangeSet }>();
    /** The held note's saving and looking at the disk wait: for the move, then for the hand-over. */
    const waiting = () => held || handingOver;
    /** The same, for the update reload's question (a draft's `waiting` is another thing there). */
    const heldBack = () => waiting();
    let handingOver = false;
    /** A put-back is being made by the command: the disk changes under the editor on purpose. */
    let putting = false;
    /** Words an undo took out that wait to come back (an input method is composing). */
    let returning = 0;
    /** A change heard before the view was made, as its text was read: looked at once it is. */
    let beforeView = false;
    const reconcile = () => {
      const v = view.current;
      const cur = base.current;
      // Held still while a rename or move runs: the note is leaving this path.
      if (waiting() || putting) {
        missed = true;
        return;
      }
      if (!v && !closed) beforeView = true;
      if (!v || !cur || closed) return;
      // A save whose answer is missing may be what the disk holds: no one else's change, so it is
      // settled by the next save, never taken in over what is typed (flush).
      if (conflict.current || running || textNow() !== cur.text || unsettled()) {
        recheck.current = true;
        return;
      }
      recheck.current = false;
      const ticket = generation.current;
      void renderSaved().then(
        (n) => {
          const src = n.source;
          if (!src || closed || src.hash === base.current?.hash) return;
          // A hold began while the disk was being read (a capture going in, a move): the version
          // read may be the one it writes, so it is looked at once the hold is over, when whoever
          // held knows it as theirs (Day-first D: a held Save to today was taken in as a change
          // from elsewhere, out of the history).
          if (waiting() || putting) {
            missed = true;
            return;
          }
          if (ticket !== generation.current || textNow() !== base.current?.text || unsettled()) {
            recheck.current = true;
            return;
          }
          // A put-in is a note's alone; so is a capture added to it from the card.
          const capture = opened ? undefined : takeCaptureAdd(pathNow.current, src.hash);
          const ownStep = opened
            ? undefined
            : capture !== undefined ||
              takePut(pathNow.current, base.current?.text ?? "", src.text, src.hash);
          const step = capture !== undefined ? { id: capture, hash: src.hash } : undefined;
          // What it came in over, so a put the accept names after this can still be its own step.
          takenOver = { hash: src.hash, before: base.current?.text ?? "" };
          base.current = src;
          // Not this tab's own put or capture: a version written elsewhere, so a put-back worked
          // out before it is shown again, never made on its own (docs/history-props-plan.md, 7).
          remember(src, !ownStep);
          generation.current++;
          replace(src.text, src.by, ownStep, step);
          // The links too, so what came in (a capture saved to the open day) is in the pictures a
          // picture opens among, while the note stays at rest (Claude review, 3 December 2026).
          void loadLinks();
          askMarginSoon();
        },
        (e: unknown) => {
          // Gone, such as moved to the trash: nothing to take in. An answer that failed in passing
          // is asked for again, so a change made elsewhere still comes in (K0003).
          if (e instanceof CommandFailed && e.code === "unavailable" && !closed)
            setTimeout(reconcile, 2000);
        },
      );
    };
    /**
     * The note is where it is going and the hold is over, with words typed meanwhile: look at the
     * file as the move left it (links in it may have been rewritten), lay that over what was typed
     * so both stay, and save. Words are never dropped; the editor is not touched while an input
     * method is composing.
     */
    const handOver = async () => {
      handingOver = true;
      missed = false;
      try {
        const v = view.current;
        const cur = base.current;
        if (!v || !cur || closed) return;
        const n = await renderSaved().catch(() => undefined);
        const src = n?.source;
        // Not while words are being composed: the layout stays put until they are in (10 seconds at
        // most, as for a save: Safari can forget to say that a word ended).
        while (view.current === v && !closed && wordWait.waits())
          await new Promise((r) => setTimeout(r, 40));
        if (view.current !== v || closed) return;
        // Your own save, its answer lost: the words it held are no one else's change to lay over.
        if (src && src.hash !== cur.hash && base.current === cur && sentBefore(src)) {
          base.current = src;
          remember(src);
          generation.current++;
          // Nor while the disk may hold such a save, not told from another app's: the save below asks,
          // and theirs is then taken in, or the two are offered.
        } else if (src && src.hash !== cur.hash && sinceBase && !unsettled()) {
          const was = inDoc(cur.text);
          const theirs = lineChanges(was, inDoc(src.text), v.state.lineBreak);
          // What the move changed in the file, mapped over what was typed, so each lands where its
          // own words are now.
          const over = theirs.map(sinceBase);
          // A capture added under the hold while keys were typed (Day-first D, Codex): still one
          // step of the history, whose undo is the capture's Undo, when it is one span.
          const capture = opened ? undefined : takeCaptureAdd(pathNow.current, src.hash);
          let span: { from: number; to: number; insert: string } | undefined;
          let spans = 0;
          over.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
            spans++;
            // In the note's own line endings, so a Windows note's capture stays lines of its own.
            span = {
              from: fromA,
              to: toA,
              insert: inserted.sliceString(0, inserted.length, v.state.lineBreak),
            };
          });
          if (capture !== undefined && spans === 1 && span)
            v.dispatch({
              ...withAddition(v.state, span, { id: capture, hash: src.hash }),
              annotations: [isolateHistory.of("full"), remote.of(true), writtenBy.of("you")],
            });
          // Your own move's change: never marked as another app's (Claude's review).
          else
            v.dispatch({
              changes: over,
              annotations: [
                Transaction.addToHistory.of(false),
                remote.of(true),
                writtenBy.of("you"),
              ],
            });
          base.current = src;
          remember(src);
          generation.current++;
        }
        sinceBase = null;
        const text = textNow();
        if (text !== undefined) keepTyping(pathNow.current, text);
      } finally {
        sinceBase = null;
        handingOver = false;
        reloadAskAgain();
      }
      if (!closed) void flush();
    };
    engine.current = { flush, reconcile, replace };
    // Copy for another AI builds from the note as saved: its sheet saves this editor's typing first.
    const unsaver = opened ? undefined : saverFor(() => pathNow.current, flush);

    /**
     * Leaving the note waits for its words (docs/one-page-plan.md, section 4): a link followed, Back
     * or any other way out waits for the save to succeed, or for a clash to be settled; nothing
     * leaves while an input method composes; a save that fails keeps you on the note, saying why.
     */
    const unguard = guardLeaving((to, from) => {
      const v = view.current;
      if (!v || closed) return true;
      rowsLeft = false;
      placeBeforeLeaving();
      // The same note at another place, or beside a peek: the same editor stays. Only on the Note
      // screen itself: from Today or a day's page, the Note screen given the same note opens another
      // editor and closes this one, so the move waits below like any other (Codex's review of the
      // today-latest plan, 7 December 2026).
      if (to.screen === "note" && from.screen === "note" && to.path === pathNow.current)
        return true;
      // Today or the same day's page, a Preview opened or closed beside it: nothing is left, so
      // nothing waits for a save (rule 15), as on the Note screen.
      if (to.screen === "home" && from.screen === "home") return true;
      if (to.screen === "day" && from.screen === "day" && to.date === from.date) return true;
      if (opened && to.screen === "opened" && to.grant === opened.grant && to.file === opened.file)
        return true;
      // Words in + New row's fields go with the page: said once, and the next leave goes. Not when
      // the page follows this note where it moved, its editor with it, or the note itself is gone.
      const rowsGo = (waited = false): boolean => {
        if (gone || followingTo(to.screen === "note" ? to.path : "")) return true;
        rowsLeft = newRowLetsGo(v, waited);
        if (!rowsLeft) {
          setNotice(ROW_NOT_ADDED);
          announce(ROW_NOT_ADDED);
          showNewRow(v);
        }
        return rowsLeft;
      };
      if (!rowsGo()) return false;
      // Held for a rename or move (setLocked): the page may follow the note, or go elsewhere while
      // the move is answered, as Move.tsx designs it. With nothing typed since the hold began there
      // is nothing to carry; words typed meanwhile wait for the move's answer and are saved where
      // the note is then (MOVE_ANSWERED, below), before the page goes.
      if (waiting()) {
        if (
          followingTo(to.screen === "note" ? to.path : "") ||
          ((!sinceBase || sinceBase.empty) && !unsettled() && !adding(v))
        )
          return true;
        return (async () => {
          // Before the wait: a file refused during it is a reason to stay, to be read.
          const before = notAdded;
          while (view.current === v && !closed && waiting())
            await new Promise((r) => setTimeout(r, 40));
          let o: Awaited<ReturnType<typeof flush>>;
          do {
            if (!(await added(v, before))) return false;
            if (closed || view.current !== v) return true;
            o = await flush();
          } while (
            o === "saved" &&
            !closed &&
            !gone &&
            view.current === v &&
            adding(v) &&
            !goWithout
          );
          // One refused while the save was on its way: its reason stays to be read.
          if (o === "saved" && !gone && !closed && notAdded !== before) return false;
          // One begun or written on while the save was on its way is asked about too.
          if (o === "saved" || closed || leftSafely()) return closed || rowsGo(true);
          setNotice(
            o === "conflict"
              ? "This note was changed in two places. Choose which version to keep before leaving it."
              : `Not saved, so the note stays open: ${failure ?? "the save did not go through"}. Your text is kept here.`,
          );
          return false;
        })();
      }
      // Nothing to wait for: the next page opens at once, in the same turn.
      const composing = () => v.composing || v.compositionStarted;
      if (
        !composing() &&
        !running &&
        !putting &&
        !returning &&
        !propsUndo &&
        !conflict.current &&
        !unsettled() &&
        !adding(v) &&
        textNow() === base.current?.text
      )
        return true;
      return (async () => {
        const before = notAdded;
        let o: Awaited<ReturnType<typeof flush>>;
        // Files put in while the save was on its way are waited for too, then saved.
        do {
          if (!(await added(v, before))) return false;
          // An Undo or put-back being made: its answer first, then what was typed is saved.
          // A word being composed is waited for too, 10 seconds at most, then saved as it is.
          while (view.current === v && (wordWait.waits() || putting || returning || propsUndo))
            await new Promise((r) => setTimeout(r, 40));
          o = await flush();
        } while (
          o === "saved" &&
          !closed &&
          !gone &&
          view.current === v &&
          adding(v) &&
          !goWithout
        );
        if (o === "saved" && !gone && !closed && notAdded !== before) return false;
        if (o === "saved" || closed || leftSafely()) return closed || rowsGo(true);
        setNotice(
          o === "conflict"
            ? "This note was changed in two places. Choose which version to keep before leaving it."
            : `Not saved, so the note stays open: ${failure ?? "the save did not go through"}. Your text is kept here.`,
        );
        return false;
      })();
    });

    // A move of this held note answered: what is typed from now on is saved where it went, even if
    // the page leaves before following it (the leave above waits for those words).
    const key = (p: string) => p.normalize("NFC").toLowerCase();
    const answered = (e: Event) => {
      const m = (e as CustomEvent<{ from: string; to: string }>).detail;
      if (!held || closed || key(m.from) !== key(pathNow.current)) return;
      movedTo.current = { from: pathNow.current, to: m.to };
      pathNow.current = m.to;
      // Words not yet saved go with the note to its new path; saved ones need no copy.
      const text = textNow();
      if (text !== undefined && (text !== base.current?.text || unsettled()))
        keepTyping(m.to, text);
      copy.clear(m.from);
      forgetKept(m.from);
    };
    window.addEventListener(MOVE_ANSWERED, answered);
    // A put into this note whose version came in before the accept said it wrote it: taken in as
    // an outside change, it becomes this editor's own step now, so one Cmd-Z takes it back to the
    // note exactly as it was. Out and in again in one frame: the way out is no one's change, the way
    // in is the agent's, and the selection is kept as it was. (The bar has the keys while a put is
    // made, so nothing is typed in the note meanwhile; if something was, it stays an outside change.)
    let takenOver: { hash: string; before: string } | undefined;
    const putDone = (e: Event) => {
      const v = view.current;
      const b = base.current;
      if ((e as CustomEvent<{ path: string }>).detail.path !== pathNow.current || !v || !b) return;
      if (v.composing || textNow() !== b.text || takenOver?.hash !== b.hash) return;
      if (!putTakenAlready(pathNow.current, inDoc(b.text), b.hash)) return;
      const before = inDoc(takenOver.before);
      const doc = v.state.doc.toString();
      const d = difference(before, doc);
      const sel = v.state.selection;
      v.dispatch({
        changes: { from: d.from, to: d.from + d.insert.length, insert: before.slice(d.from, d.to) },
        // The agent's put, taken out to come back as its own step: not another app's change.
        annotations: [Transaction.addToHistory.of(false), remote.of(true), writtenBy.of("agent")],
      });
      v.dispatch({
        changes: { from: d.from, to: d.to, insert: d.insert },
        selection: sel,
        annotations: [isolateHistory.of("full"), remote.of(true), writtenBy.of("agent")],
      });
    };
    window.addEventListener("pompom-put", putDone);
    // The card's line undid a capture this editor took in as a step (Day-first D): the step is
    // marked out, so a later Cmd-Z never asks for that Undo again nor brings its words back.
    const undoneByLine = (e: Event) => {
      const d = (e as CustomEvent<{ path: string; id: string }>).detail;
      const v = view.current;
      if (v && d.path === pathNow.current)
        v.dispatch({
          ...addedUndoneOutside(d.id),
          annotations: Transaction.addToHistory.of(false),
        });
    };
    window.addEventListener("pompom-capture-undone", undoneByLine);
    // Where the cursor was, for the next time the note opens (resume.ts): on leaving the note, and
    // on closing or reloading the page, when the editor is not closed first.
    // The window's place, read as the page scrolls: once the note is leaving, its editor may be out
    // of the page already and have no place to read.
    let lastPlace: Place | null = null;
    let placeTimer: ReturnType<typeof setTimeout> | undefined;
    const readPlace = (scrolled = 0) => {
      const v = view.current;
      return v?.dom.isConnected ? editorPlace(v, v.state.field(renderMap), scrolled) : null;
    };
    let lastY = window.scrollY;
    const scrolledPlace = () => {
      // Back or Forward waiting for a save: the browser has already scrolled to the other page's
      // place, which is not where you were in this note.
      if (!addressShown()) return;
      lastY = window.scrollY;
      clearTimeout(placeTimer);
      placeTimer = setTimeout(() => {
        if (addressShown()) lastPlace = readPlace() ?? lastPlace;
      }, 200);
    };
    // Read as you leave, while the note is still drawn: the note may never have been scrolled, or
    // have been written in since it was. On Back or Forward the browser has already scrolled to the
    // other page's place, with this note's lines still drawn where they were: read from there.
    const placeBeforeLeaving = () => {
      if (addressShown()) {
        lastPlace = readPlace() ?? lastPlace;
        return;
      }
      // The editor measures itself as it is asked, and may move the window as it does: asked once
      // for that, then read with the window where it has come to rest.
      readPlace();
      lastPlace = readPlace(window.scrollY - lastY) ?? lastPlace;
    };
    // The place to keep: as it is now, or as it was left once the window is at another page's.
    const placeKept = () => (addressShown() ? readPlace() : null) ?? lastPlace;
    window.addEventListener("scroll", scrolledPlace, { passive: true });
    // Kept only once you have done something here: a key, a click or a scroll of your own. A visit
    // that only opened the note (at a link's heading, say) leaves the place you last left.
    let touched = false;
    // The cursor put somewhere by the reader in this visit (a click, a key, typing): where a copy
    // brought in opens (placeLine). Opening alone, at a heading or a remembered place, does not count.
    let cursorPut = false;
    const yours = () => {
      touched = true;
    };
    window.addEventListener("wheel", yours, { passive: true });
    window.addEventListener("touchmove", yours, { passive: true });
    const keepPlace = () => {
      const v = view.current;
      if (!v || !touched) return;
      const r = v.state.selection.main;
      const line = v.state.doc.lineAt(r.head);
      keepCursor(pathNow.current, {
        anchor: r.anchor,
        head: r.head,
        line: line.number,
        column: r.head - line.from,
        lineHash: textHash(line.text),
        textHash: textHash(v.state.doc.toString()),
        place: placeKept(),
      });
    };
    window.addEventListener("pagehide", keepPlace);

    let stopDim: (() => void) | undefined;
    let stopWriting: (() => void) | undefined;
    // Left while its text is still on the way: the reads are broken off, and hold no connection.
    const readsOff = new AbortController();
    const asked = (first: boolean, signal: AbortSignal) =>
      // Shared with the page's own only the first time: one that hangs would be shared for good.
      opened
        ? renderOpened(opened, undefined, first, signal)
        : call<Rendered>("render", { note: pathNow.current, target: "app", parts: "text" }, signal);
    // What is on, asked once however often the text is: they share one answer (`pieces`).
    const piecesOn = () =>
      Promise.all([
        // Whether drawn blocks stay drawn (docs/code-and-pictures-plan.md, section 1): the piece
        // is read with the note, so the editor is made once, with it or without it.
        pieceOn("code-and-pictures").catch(() => false),
        // Spell check and word completion, a piece too, read the same way.
        pieceOn("spelling").catch(() => false),
        // Repeating tasks: whether the editor's tick writes the next occurrence (repeatTick.ts).
        pieceOn("repeating-tasks").catch(() => false),
        // Lists' markers always drawn, the caret kept out of them (docs/list-writing-plan.md).
        pieceOn("list-writing").catch(() => false),
        // Emoji drawn in the emoji font in the source lines too (live/emoji.ts).
        pieceOn("emoji").catch(() => false),
        // Links drawn while writing (docs/links-drawn-plan.md).
        pieceOn("links-drawn").catch(() => false),
      ]);
    // A word being composed in Today's field is finished before the note is read, and one begun
    // since before the focus moves to the editor: never broken off.
    // With none, the note is asked for at once: what the page asks for next never goes before it.
    const composing = typedBefore?.settled();
    // Asked until it answers: a first read that failed or hung left nothing to write in.
    const noWords = "This note's words have not come yet. Trying again.";
    const slow = "Pompom is slow to answer. This note opens as soon as it does.";
    let slowTimer: ReturnType<typeof setTimeout> | undefined;
    const text = () =>
      untilRead(asked, {
        closed: () => closed,
        final: (e) =>
          e instanceof CommandFailed && !["unavailable", "busy", "failed"].includes(e.code),
        waiting: () => setNotice(noWords),
        left: readsOff.signal,
      });
    const read = async () => {
      // In this order: the text's request goes first.
      const words = text();
      const on = piecesOn();
      const n = await words;
      // The text is here and only what is on is not: said too, or the place stays blank in silence.
      slowTimer = setTimeout(() => setNotice(slow), besideAfter(1));
      if (closed) clearTimeout(slowTimer);
      const settings = await on.finally(() => clearTimeout(slowTimer));
      return [n, ...settings] as const;
    };
    const answer = (composing ? composing.then(read) : read()).then(
      (r) => typedBefore?.settled()?.then(() => r) ?? r,
    );
    const opening = answer.then(
      ([n, stay, spell, repeating, lists, emoji, linksOn]) => {
        if (emoji) loadEmojiWhenIdle();
        const src = n.source;
        if (!host.current || closed) return;
        if (!src) throw new Error("The note's answer held no text for its editor");
        setNotice((now) => (now === noWords || now === slow ? undefined : now));
        base.current = src;
        remember(src);
        sep = src.text.includes("\r\n") && !/(^|[^\r])\n/.test(src.text) ? "\r\n" : "\n";
        wasPrivate = n.meta.private;
        const parent = host.current;
        // Back to a note left a moment ago (below): at rest if it was left at rest. After an update
        // reload, the note as the old page left it, the same way, when the file is still the text it
        // held (docs/update-reload-plan.md); if not, the cursor and place come back as on any reload.
        const reloadedAs = cameBack() || opened ? undefined : takeReloaded(path);
        // The file changed meanwhile (another app, a sync): its text wins, and the selection and
        // place are carried over onto it (reloadKeep.ts), without the undo history.
        const left = cameBack()
          ? takeKept(path)
          : reloadedAs && (reloadedAs.hash !== src.hash || reloadedAs.text !== src.text)
            ? carriedOnto(reloadedAs, src.text)
            : reloadedAs;
        const leftAtRest = !!left && !left.writing && left.private === n.meta.private;
        const extensions = [
          EditorState.lineSeparator.of(sep),
          // Before `editing`: the first of the two to say read-only is the one that counts.
          savingAgain.of([]),
          editing.of(writable(!readOnly)),
          heldStill,
          // At rest unless opened to be written in; only controls, Pompom and other apps change
          // the text at rest.
          restingState(
            !autoFocus || leftAtRest,
            (tr) => !!tr.annotation(remote) || !!tr.annotation(own),
          ),
          // The keys of a note at rest: the block cursor, and the one layer that moves it.
          blockCursor,
          restKeys,
          spots,
          history(),
          // A capture's addition, so its Cmd-Z is the capture's Undo (captureStep.ts).
          additionSteps,
          // Without its own keys: Enter is Obsidian's, below, and Backspace deletes one
          // character, as in Obsidian, rather than a whole list mark.
          // Pompom's own paste of an address over words (keys.ts) makes the link, line by line.
          markdown({
            base: markdownLanguage,
            addKeymap: false,
            pasteURLAsLink: false,
            extensions: [bomHeading],
          }),
          closeBrackets(),
          // An opened folder's own files after `[[`; the @ menu's dates and notes are the vault's.
          // After `[[Note#`, that note's headings; after `[[#`, this note's own. An opened file
          // offers only its own: its links' notes are not the vault's.
          opened
            ? linkCompletion(findOpenedTargets(opened), [
                emoji ? slashSourceOf({ emoji: true }) : slashSource,
                ...(emoji
                  ? [emojiSource({ tone: emojiTone, upTo: drawableUpTo, use: useOf })]
                  : []),
                headingCompletion({ find: async () => [] }),
              ])
            : linkCompletion(
                findLinkTargets,
                [
                  emoji ? slashSourceOf({ emoji: true }) : slashSource,
                  atSource({ findNotes: findLinkTargets }),
                  ...(emoji
                    ? [emojiSource({ tone: emojiTone, upTo: drawableUpTo, use: useOf })]
                    : []),
                  headingCompletion({
                    find: (name, text) => findLinkHeadings(name, pathNow.current, text),
                  }),
                  // After `#` your tags; in the properties, keys and the values used before (15.2).
                  tagCompletion(factSource(() => pathNow.current)),
                  propertyCompletion(factSource(() => pathNow.current)),
                ],
                // The Create row's note, made at once; the writer stays here, writing on.
                (name) =>
                  void call(
                    "note new",
                    linkNoteName(name, pathNow.current, view.current?.state.doc.toString()),
                  ).then(
                    () => {},
                    (e: Error) => setNotice(`${name} was not made: ${e.message}`),
                  ),
                // Whether a name already reaches a note, as core's resolver reads a link from this
                // note (an alias, a file name other than its title, a note past search's first
                // eight): then no Create row (Stream A's hunt, 4 December 2026).
                (name) =>
                  call<{ reaches: boolean }>("link reaches", {
                    link: name,
                    from: pathNow.current,
                  }).then((r) => r.reaches),
              ),
          writingHint,
          ...(typedBefore?.today ? [blankToday] : []),
          searchHits(hits ?? []),
          trashCard,
          linkSource.of(() => pathNow.current),
          clicks({
            links,
            findNotes: opened ? findOpenedTargets(opened) : findLinkTargets,
            showTag: (tag) => {
              void leaveTo(
                inGrant ? inGrant.tagHref(tag) : `#/search?q=${encodeURIComponent(`#${tag}`)}`,
              );
            },
          }),
          livePreview(links, stay, linksOn),
          listMarks(lists),
          listGuides(lists),
          // A click on a marker selects its item; a drag from it moves the item (markerClicks.ts).
          markerClicks(lists),
          listKeys(lists),
          // A composition the browser never ended stops deafening the editor at the next key.
          staleComposition,
          listStarts(lists),
          // A selection of whole items taken away takes its lines; numbers count on (listNumbers.ts).
          listNumbers(lists),
          ...(emoji ? [emojiMarks, iconWatch((i) => icons.current?.(i)), iconHint] : []),
          ...(opened
            ? []
            : [
                titleLinks({
                  path: () => (pieceKnown("link-titles") ? pathNow.current : null),
                  flush: () => flush(),
                  saved: () => base.current,
                }),
              ]),
          // A copy carries the Markdown alone; Copy formatted adds the HTML (copy.ts).
          richCopy,
          // Cmd-F: Pompom's own find, of the words as shown (find.ts).
          findInNote(),
          // Every heading, for a screen reader, though only some lines are in the page (outline.ts).
          headingsForReaders,
          // The Echoes from your daily notes section night filing keeps: quiet headings, months folded.
          // Drawn from the first frame when the server has said already; else added once it does.
          daysPart.of(!opened && pieceKnown("night-filing") ? echoes(path) : []),
          // A typed task line's day, offered from its words as the cursor leaves its line, or at rest.
          // Never for an opened file: it never becomes tasks, reminders or Today's (plan, Privacy).
          // A reminder your own typed words asked for is set by itself, the line saved as typed first (A3).
          opened
            ? []
            : taskOffers(
                () => pathNow.current,
                async () =>
                  (await engine.current?.flush(true)) === "saved"
                    ? (base.current?.hash ?? null)
                    : null,
              ),
          // Cmd-Shift-O: a short list of this note's headings to jump to (headingJump.ts).
          headingSource.of({
            headings: () => wholeHeads() ?? outlineNow.current,
            goTo: (h, focus) => {
              const ed = view.current;
              if (ed) goToLineIn(ed, h.line, "center", focus);
            },
          }),
          headingJump,
          goToAnchor.of((ed, anchor) => {
            landOnAnchor(ed, anchor, false);
          }),
          // A link out of an opened file: macOS's panel there (openPanel.ts).
          opened && links.outside ? outsideLink.of(links.outside) : [],
          // The note's own text rendered again after an edit, read-only, for the blocks
          // drawn from Reading's HTML.
          renderText.of((text) => {
            // Folded months left out, as when the note opened (daysSection.ts).
            if (opened)
              return renderOpened(opened, text).then((r) => ({
                blocks: r.blocks,
                links: r.links,
                html: r.html,
              }));
            const days = view.current && daysNow(view.current.state);
            // While the note is moved or renamed its old path may be gone at any moment, and a
            // render asked there is "no note". So it is asked once the note is let go, where the
            // note is by then, and only if its words are still the editor's: words typed in a
            // private note and taken out again are never sent under a public path. One already on
            // its way and refused is made up for by the render that follows the move.
            const ed = view.current;
            const doc = ed?.state.doc;
            const ask = async (): Promise<Rendered> => {
              if (held) {
                while (held && !closed) await new Promise((r) => setTimeout(r, 40));
                if (ed?.state.doc !== doc) throw new Error("The words have changed since.");
              }
              if (closed || detached) throw new Error("The note is not open here any more.");
              return call<Rendered>("render", {
                note: pathNow.current,
                target: "app",
                text,
                ...(days ? { days } : {}),
              });
            };
            return ask().then((r) => ({
              blocks: r.blocks,
              links: r.links,
              html: r.partial ? undefined : r.html,
            }));
          }),
          ...(day ? [noteDay.of(day)] : []),
          noteTitle.of(titleOfPath(path)),
          // The writing surface is named by the note's title, so a screen reader says which note.
          surfaceName.of(nameOf(path)),
          // No inline predictions or writing suggestions while writing, in any browser or the Dock
          // app's window (docs/dock-step3-plan.md, 3.5; rule 15): only what was asked for shows.
          // The page's <html> says the same for every other field.
          EditorView.contentAttributes.of({ writingsuggestions: "false" }),
          // Fixing clear typos and completing words, if switched on: before Escape and Tab below,
          // which they take only while a completion shows (assist.ts).
          // No automatic edit in an opened file, typo fixes included: only what is typed changes.
          assist({
            fix: !opened && writingNow().fix_typos,
            complete: writingNow().complete_words,
            phrases: writingNow().complete_phrases,
            // How the note stands against its file, so its own words being written are left out
            // of its phrases (docs/completion-plan.md, section 2).
            saved: () => ({
              revision: base.current?.hash,
              dirty: !view.current || view.current.state.sliceDoc() !== base.current?.text,
            }),
          }),
          // Escape puts the note at rest, so the page's own keys work again, such as [ and ]
          // between days on Today; with a list of suggestions showing, it closes the list instead.
          Prec.highest(
            keymap.of([
              {
                key: "Escape",
                run: (ed) => {
                  if (completionStatus(ed.state) === "active") return false;
                  // Open properties close first, the cursor back where it was (20 November
                  // 2026: "Escape closes").
                  if (closeProps(ed)) return true;
                  // The margin's hint was showing: this Escape closed it and does nothing else.
                  if (marginHintTookEscape(ed)) return true;
                  rest(ed, { land: true });
                  return true;
                },
              },
            ]),
          ),
          // The suggestion list's keys first, so Enter accepts a note offered after `[[`; the
          // @ menu's own Enter rule comes before them.
          ...(emoji ? [emojiKeys] : []),
          slashKeys(emoji ? slashSourceOf({ emoji: true }) : slashSource),
          atKeys,
          Prec.highest(keymap.of(completionKeymap)),
          obsidianKeys,
          selectionBar,
          askOrigin.of(() => pathNow.current),
          handoverFrom.of(() => (opened ? undefined : pathNow.current)),
          blockMover({
            toNote: (u) => toNote.current?.(u),
            story: (at) => view.current && openMarginStory(view.current, at),
          }),
          listFolds(path),
          growKeys(),
          killRing(),
          levelKeys(wholeHeads),
          margin,
          // Dim the rest: the other blocks fade while writing, if the setting is on (dim.ts).
          dimming(dimOn()),
          // Spelling: faint marks under finished words that may be misspelt, and their card (spelling.ts).
          spell
            ? spelling(
                writingNow().spelling,
                () => pathNow.current,
                () => held,
              )
            : [],
          // No recurring tasks in an opened file: ticking one never writes the next (Codex review 3).
          repeatingOn.of(repeating && !opened),
          steadyLine,
          putBackVia.of(putBackBlock),
          EditorView.updateListener.of((u) => {
            const open = propertiesShown(u.state);
            if (open !== propertiesShown(u.startState)) propsShown.current?.(open);
          }),
          propertiesTo.of((d) =>
            agentProps.current?.({
              changes: d.properties ?? [],
              ...(d.propertiesRefused ? { refused: d.propertiesRefused } : {}),
              base: d.base,
              ...(d.checkpoint ? { since: d.checkpoint.commit } : {}),
            }),
          ),
          earlierShown,
          indentUnit.of("\t"),
          // Tab never renumbers a list in an opened file: only what is typed changes.
          opened ? plainTabKeys : tabKeys,
          wrapSelection,
          keymap.of([
            {
              key: "Mod-s",
              run: () => {
                void flush();
                return true;
              },
            },
            ...withoutMoveLine(defaultKeymap),
            // Shift with the undo chord redoes on every system, as at rest (restKeys.ts); found
            // on Windows, where Ctrl-Shift-Z did nothing while writing (2 November 2026).
            { key: "Mod-Shift-z", run: redoStep, preventDefault: true },
            // One addition's Undo at a time; redo passes over one taken out (captureStep.ts).
            ...historyKeymap.map((b) =>
              b.run === redo
                ? { ...b, run: redoStep }
                : b.run === undo
                  ? { ...b, run: undoStep }
                  : b.run === undoSelection
                    ? { ...b, run: undoSelectionStep }
                    : b.run === redoSelection
                      ? { ...b, run: redoSelectionStep }
                      : b,
            ),
          ]),
          EditorView.lineWrapping,
          theme,
          completionTheme,
          EditorView.updateListener.of((u) => {
            if (propsBefore && u.docChanged)
              propsBefore = { ...propsBefore, selection: propsBefore.selection.map(u.changes) };
            // Closed, however they closed: nothing left to put back.
            if (!propertiesShown(u.state) && propertiesShown(u.startState)) propsBefore = undefined;
            if (!wroteHere && u.focusChanged && u.view.hasFocus) wroteHere = true;
            if (u.transactions.some((t) => t.annotation(Transaction.userEvent) !== undefined))
              touched = true;
            if (
              u.transactions.some(
                (t) =>
                  t.annotation(Transaction.userEvent) !== undefined &&
                  (t.docChanged || t.selection),
              )
            )
              cursorPut = true;
            // The mascot reads along while the note is at rest (mood.ts): from when it came to rest,
            // by Escape, Done writing or a click away; a focus moving while at rest keeps the time.
            // A note just opened and not yet written in is read as one at rest (focus.ts).
            const restingNow = readingOnly(u.state);
            if (restingNow !== readingOnly(u.startState) || (u.focusChanged && !restingNow))
              signal({ restingSince: restingNow && document.hasFocus() ? Date.now() : undefined });
            // A fold or unfold, here or from Contents: the headings' marks follow.
            if (
              !u.docChanged &&
              u.transactions.some((t) =>
                t.effects.some((e) => e.is(foldEffect) || e.is(unfoldEffect)),
              )
            ) {
              const next = withFolds(u.state, outlineNow.current);
              if (next !== outlineNow.current) {
                outlineNow.current = next;
                heads.current?.(next);
              }
            }
            if (!u.docChanged) return;
            edited.current?.();
            // Typed while the note is held: remembered as a change from the text last saved.
            if (sinceBase) sinceBase = sinceBase.compose(u.changes);
            // Typed while a capture's addition is being undone: remembered from the undo on.
            for (const s of undoing) s.changes = s.changes.compose(u.changes);
            const moved = outlineChange(u) === "moved";
            // Moved with the text either way, so a line in the list still points into the note.
            outlineNow.current = mapHeadings(outlineNow.current, u.changes, u.state);
            if (!moved || !outlineWhole.current) {
              // The headings themselves changed (a heading typed, or a fence that turns the
              // rest of the note into code): worked out after the key's frame, once typing
              // pauses for a moment, so Contents never redraws inside a keystroke. Until then
              // the list is not the note's, so an edit that reaches every section reads it again.
              outlineWhole.current = false;
              const v = u.view;
              clearTimeout(outlineTimers.get(v));
              outlineTimers.set(
                v,
                window.setTimeout(() => outline(v, sendHeads, false), 120),
              );
            }
            // Cmd-Z reached a capture's addition: the capture's Undo takes it out on disk.
            const t0 = u.transactions.length === 1 ? u.transactions[0] : undefined;
            const undone = t0 && !opened ? additionUndoneBy(t0) : undefined;
            if (t0 && undone) {
              void unkeepAdded(u.view, undone, t0);
              return;
            }
            // Taken in from elsewhere: already on disk.
            if (u.transactions.some((t) => t.annotation(remote))) {
              signal({ changedAt: Date.now(), text: u.state.sliceDoc() });
              return;
            }
            typed(() => view.current?.state.sliceDoc() ?? "");
            generation.current++;
            const text = u.state.sliceDoc();
            // Kept until a save of it is confirmed; never cleared here, as a save may be on its way.
            keepTyping(pathNow.current, text);
            // Typing after words were kept for an update reload: held again at once (Claude's review).
            if (keptForReload.current !== undefined && keptForReload.current !== text) {
              keptForReload.current = undefined;
              holdUnsaved(editorId.current, true, opened ? undefined : pathNow.current);
            }
            if (!conflict.current) show("editing");
            clearTimeout(timer);
            timer = setTimeout(saveByItself, opened ? OPENED_SAVE_AFTER_MS : SAVE_AFTER_MS);
          }),
          EditorView.domEventHandlers({
            paste: (e, ed) => {
              const files = [...(e.clipboardData?.files ?? [])];
              if (!files.length) {
                // Text with line breaks takes the note's own line ending.
                const text = e.clipboardData?.getData("text/plain") ?? "";
                if (isResting(ed.state)) return true;
                if (ed.state.readOnly) return false;
                // Copied list lines take the level of the empty line or item they land on.
                const listed = listPasted(ed.state, text.replace(/\r\n?/g, "\n"));
                if (listed) {
                  const insert = ed.state.toText(listed.insert.replace(/\n/g, sep));
                  e.preventDefault();
                  ed.dispatch({
                    changes: { from: listed.from, to: ed.state.selection.main.to, insert },
                    selection: { anchor: listed.from + insert.length },
                    userEvent: "input.paste",
                  });
                  return true;
                }
                if (!/[\r\n]/.test(text)) return false;
                e.preventDefault();
                ed.dispatch(ed.state.replaceSelection(text.replace(/\r\n?|\n/g, sep)), {
                  userEvent: "input.paste",
                });
                return true;
              }
              if (ed.state.readOnly || isResting(ed.state)) return true;
              addFiles(ed, files, ed.state.selection.main.head);
              return true;
            },
            // Files dropped on the note go where they were let go, as pasted ones do (12
            // October 2026: dropping a file did nothing).
            dragover: (e) => {
              const types = e.dataTransfer?.types ?? [];
              if (!["Files", NOTE_DRAG, FILE_DRAG].some((t) => types.includes(t))) return false;
              e.preventDefault();
              if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
              return true;
            },
            drop: (e, ed) => {
              // At rest, files from the Mac and notes from the Files panel are put where they are let
              // go, which starts writing there (12 October 2026: dropping a file did nothing);
              // any other drop, such as dragged words, does nothing.
              if (isResting(ed.state)) {
                const types = e.dataTransfer?.types ?? [];
                if (!["Files", NOTE_DRAG, FILE_DRAG].some((t) => types.includes(t))) {
                  e.preventDefault();
                  return true;
                }
                ed.focus();
              }
              // A note dragged from the Files panel is written as a link, a file as an embed.
              const dragged =
                e.dataTransfer?.getData(NOTE_DRAG) || e.dataTransfer?.getData(FILE_DRAG);
              if (dragged) {
                e.preventDefault();
                // A vault note's link means nothing in a file outside the vault.
                if (opened || ed.state.readOnly || isResting(ed.state)) return true;
                try {
                  const item = JSON.parse(dragged) as { path: string; link?: string };
                  const name = item.path.slice(item.path.lastIndexOf("/") + 1);
                  // A file's embed as the Files panel wrote it (links/file-link.ts: enough of its
                  // path to be the one), never rebuilt from its name (Codex review).
                  const text = e.dataTransfer?.getData(NOTE_DRAG)
                    ? `[[${name.replace(/\.md$/i, "")}]]`
                    : typeof item.link === "string" && /^!\[/.test(item.link)
                      ? item.link
                      : fileEmbed(item.path);
                  const at =
                    ed.posAtCoords({ x: e.clientX, y: e.clientY }) ?? ed.state.selection.main.head;
                  ed.dispatch({
                    changes: { from: at, insert: text },
                    selection: { anchor: at + text.length },
                    userEvent: "input.drop",
                  });
                } catch {
                  // Not one of ours.
                }
                return true;
              }
              const files = [...(e.dataTransfer?.files ?? [])];
              if (!files.length) return false;
              e.preventDefault();
              // A Markdown file let go on an opened file, read only or at rest included: one to
              // open, through macOS's panel (Codex review).
              const md = opened ? droppedMarkdown(e.dataTransfer) : undefined;
              if (md !== undefined) {
                void choosePanel({ dropped: md });
                return true;
              }
              if (ed.state.readOnly || isResting(ed.state)) return true;
              const at = ed.posAtCoords({ x: e.clientX, y: e.clientY });
              addFiles(ed, files, at ?? ed.state.selection.main.head);
              return true;
            },
          }),
        ];
        // Back to a note left a moment ago: its editor as it was, with the cursor, the selection and
        // the undo history, if the file is still the text it held. If it changed meanwhile (another
        // app, an agent, a block moved), the change is in and the undo history is not.
        const resume =
          left &&
          left.private === n.meta.private &&
          left.hash === src.hash &&
          left.text === src.text
            ? left
            : undefined;
        // A kept state that no longer reads (made by an older version of Pompom): the text as it is.
        let made: EditorState | undefined;
        if (resume)
          try {
            made = EditorState.fromJSON(
              resume.json,
              { extensions },
              { history: historyField, restSteps, additions, tableViews },
            );
          } catch {
            made = undefined;
          }
        // Its selection at least, if that still reads (the text is the same), or as carried onto a
        // file changed across an update reload.
        const selFrom =
          resume ?? (reloadedAs && left?.private === n.meta.private ? left : undefined);
        let keptSelection: EditorSelection | undefined;
        if (selFrom && !made)
          try {
            const sel = EditorSelection.fromJSON(
              (selFrom.json as { selection?: unknown }).selection,
            );
            if (sel.ranges.every((r) => r.to <= src.text.length)) keptSelection = sel;
          } catch {
            keptSelection = undefined;
          }
        // Where its pictures lead, from their shapes: drawn on the first frame, not when the
        // note's links arrive (the Whiskers opening check, rule 17).
        if (n.pictures)
          for (const [t, to] of pictureTargets(src.text, n.pictures)) resolved.current.set(t, to);
        const v = new EditorView({
          parent,
          state:
            made ?? EditorState.create({ doc: src.text, selection: keptSelection, extensions }),
        });
        view.current = v;
        guardSteps(v, { busy: () => putting || waiting(), say: setNotice });
        // An update reload is about to come (api.ts): kept as Back keeps it, only when everything
        // here is saved and settled, and never for an opened file, which holds the reload instead
        // (docs/update-reload-plan.md); a private note's too, as decided (2 November 2026). Kept, the editor stops taking keys until the
        // page goes, so nothing typed in between is lost; if it does not go, the writing comes back.
        // A move-load (docs/stale-page-plan.md, 5): an opened file answers ready too, the guard
        // having just saved it, its entry under its own key (opened.ts), as Back keeps it.
        askBeforeReload(editorId.current, (move) => {
          // Held, for a reason that does not pass by itself (an opened file outside the vault, a
          // clash not settled, a note held back, read-only, its privacy changed): the reload stops
          // looking until this editor or the page changes (a-request-loop: it asked the server
          // twice a second meanwhile). Waited for, for one that passes (refusedSave.ts).
          const hold = reloadHold({
            move,
            opened: !!opened,
            current: view.current === v,
            conflict: conflict.current,
            heldBack: heldBack(),
            readOnly: !!readOnly,
            privacyChanged: ![...privacies.current].every((p) => p === wasPrivate),
            busy:
              !base.current ||
              !!running ||
              putting ||
              v.state.field(spots).size > 0 ||
              ((v.state.sliceDoc() !== base.current.text || unsettled()) &&
                !(
                  keptForReload.current === v.state.sliceDoc() &&
                  typingRef.current?.holds(pathNow.current, keptForReload.current)
                )),
          });
          if (hold) return hold;
          // Fields being filled under a table: a reload no one asked for waits for Add or Cancel;
          // a move's goes only where leaving was let go of them; Reload pressed asks, once.
          if (newRowTyped(v)) {
            if (move ? !rowsLeft : !reloadAskedFor()) return "held";
            if (!move && !newRowLetsGo(v)) {
              setNotice(ROW_NOT_ADDED_RELOAD);
              announce(ROW_NOT_ADDED_RELOAD);
              showNewRow(v);
              // This press is answered: the next one is another.
              askOver();
              return "held";
            }
          }
          if (!base.current) return "wait";
          // Words kept for the reload (draft 4): nothing of this editor is carried over, so the
          // new page opens the note as it is on disk and offers the kept words back, never
          // putting them in the note by itself.
          const unsavedKept = v.state.sliceDoc() !== base.current.text || unsettled();
          const entry = unsavedKept
            ? undefined
            : {
                path: pathNow.current,
                route: location.hash,
                kept: {
                  json: v.state.toJSON({ history: historyField, restSteps, additions, tableViews }),
                  text: base.current.text,
                  hash: base.current.hash,
                  writing: !isResting(v.state),
                  place: placeKept(),
                  private: wasPrivate,
                },
              };
          v.dispatch({ effects: editing.reconfigure(writable(false)) });
          return {
            entry,
            undo: () => {
              if (view.current === v)
                v.dispatch({ effects: editing.reconfigure(writable(!readOnly)) });
            },
          };
        });
        // A page left by navigation while behind its server (docs/stale-page-plan.md, 11): this
        // editor as closing it would keep it for Back, saved and settled, or nothing.
        keepOpenOnLeave(editorId.current, () => {
          if (
            closed ||
            view.current !== v ||
            !base.current ||
            conflict.current ||
            running ||
            waiting() ||
            unsettled() ||
            v.state.sliceDoc() !== base.current.text ||
            ![...privacies.current].every((p) => p === wasPrivate)
          )
            return undefined;
          return {
            openedAt,
            entry: {
              path: pathNow.current,
              route: location.hash,
              kept: {
                json: v.state.toJSON({ history: historyField, restSteps, additions, tableViews }),
                text: base.current.text,
                hash: base.current.hash,
                writing: !isResting(v.state),
                place: placeKept(),
                private: wasPrivate,
              },
            },
          };
        });
        // Each picture's shape, before the first frame is painted: its space is held as it loads.
        if (n.pictures && Object.keys(n.pictures).length)
          v.dispatch({ effects: addShapes.of(n.pictures) });
        writeOnFocus(v);
        if (pieceKnown("night-filing") === undefined)
          void pieceOn("night-filing").then((on) => {
            if (on && view.current === v)
              v.dispatch({ effects: daysPart.reconfigure(echoes(path)) });
          });
        // The setting follows the note's menu and the settings page, and a hand edit of pompom.yaml.
        stopDim = onDim(() => {
          if (view.current === v) v.dispatch({ effects: setDimmed.of(dimOn()) });
        });
        void loadDim();
        stopWriting = onWriting(() => {
          if (view.current === v) {
            const w = writingNow();
            v.dispatch({
              effects: [
                setSpelling.of(w.spelling),
                setAssist.of({
                  fix: !opened && w.fix_typos,
                  complete: w.complete_words,
                  phrases: w.complete_phrases,
                }),
              ],
            });
          }
        });
        void loadWriting();
        // At rest as it opens, on screen: the mascot may read along (mood.ts).
        if (isResting(v.state) && document.hasFocus()) signal({ restingSince: Date.now() });
        // Opened from its text alone (docs/one-page-plan.md, step 3): the render follows, the
        // same request as the page's, and its blocks are drawn for the text it was made from; if
        // the text has moved on meanwhile, the editor's own text is rendered instead.
        const openedDoc = v.state.doc;
        const openedGen = v.state.field(renderGen);
        let landing: { at: string; selection: EditorSelection } | undefined;
        void (
          opened
            ? renderOpened(opened, undefined, true)
            : openingRender(pathNow.current).then((input) =>
                call<Rendered>("render", input, undefined, true),
              )
        ).then(
          (whole) => {
            if (closed || view.current !== v || !whole.blocks) return;
            // A newer map already drawn (asked for anew after a change elsewhere, such as a picture
            // landing as the note opens): this older answer, shapes and all, is never laid over it
            // (a-late-picture). One asked for but not yet drawn is not waited for: this one draws
            // now and that one follows. A change heard before this asked is never answered from an
            // older request (api.ts, heardVaultChange).
            const newer = v.state.field(mapGen) > openedGen;
            if (v.state.doc === openedDoc && whole.source?.text === src.text) {
              if (!newer)
                v.dispatch({
                  effects: [
                    setMap.of({
                      blocks: whole.blocks,
                      ...(whole.links ? { links: whole.links } : {}),
                      // Not the whole note's when folded months were left out: no formatted copy.
                      ...(whole.partial ? {} : { html: whole.html }),
                      gen: openedGen,
                      doc: v.state.doc,
                    }),
                    // Shapes of pictures the quick text did not know, in the same step as the map.
                    ...(whole.pictures && Object.keys(whole.pictures).length
                      ? [addShapes.of(whole.pictures)]
                      : []),
                  ],
                });
              // Not if a newer place was asked for meanwhile (Codex review).
              if (
                landing &&
                landedAt.current === landing.at &&
                v.state.selection.eq(landing.selection)
              )
                landOnAnchor(v, landing.at, autoFocus !== false && v.hasFocus);
            } else v.dispatch({ effects: refreshMap.of(null) });
          },
          () => {
            // Not rendered: the note stays as written, drawn as the editor draws it, until an edit.
          },
        );
        // The note may have changed on disk after its text was read and before there was a view to
        // take the change in (a-late-picture): looked at now, once.
        if (beforeView) {
          beforeView = false;
          reconcile();
        }
        // Reachable from the page, for the benchmark against Obsidian's editor and the tests.
        (host.current as HTMLElement & { liveView?: EditorView }).liveView = v;
        outline(v, sendHeads, true);
        unwatchRows.current = watchNewRows(v, () => {
          setNotice((n) => (n === ROW_NOT_ADDED || n === ROW_NOT_ADDED_RELOAD ? undefined : n));
          // Added or cancelled: an update's reload that waited for it looks again.
          if (!newRowTyped(v)) reloadAskAgain();
        });
        // For the speed checks: the note is on screen, ready to write in.
        document.body.dataset.noteShown = path;
        // Typed here earlier and never saved: moved to its own slot and offered back, until put
        // back or discarded, while what is typed now is kept as usual.
        const takeIn = (d: KeptDraft) => {
          // One offer at a time: with one already waiting, this text is set aside in recent saves
          // on the Mac instead, so neither is lost. An opened file has no recent saves on the Mac:
          // its copy stays where it is, offered once the waiting one is answered (Codex: taking
          // the offer's slot lost the words waiting there).
          if (drafts.offered(path)) {
            if (opened) return;
            void call("note keep", { note: pathNow.current, text: d.text, why: "unsaved" }).then(
              () => drafts.removeIfSame(d),
              () => {},
            );
          } else if (drafts.offer(path, d.text, d.at)) drafts.removeIfSame(d);
          // The offer's slot could not be written (storage full): the copy stays where it is,
          // and for a note it goes to recent saves on the Mac too, removed only once kept there
          // (Codex review, 27 November 2026: its only copy must never be removed unread).
          else if (!opened)
            void call("note keep", { note: pathNow.current, text: d.text, why: "unsaved" }).then(
              () => drafts.removeIfSame(d),
              () => {},
            );
        };
        const showWaiting = () => {
          const waiting = drafts.offered(path);
          if (waiting && waiting.text !== src.text) {
            offered.current = true;
            setDraft(waiting);
          } else if (waiting) drafts.clearOffered(path);
        };
        // Words another editor still open is typing in this note (another tab) are that editor's,
        // on its screen: neither offered here as text from earlier nor taken from it (finding 7).
        const offerKept = (kept: KeptDraft[]) =>
          void Promise.all(kept.map((d) => drafts.heldByOpenEditor(d, editor.owner))).then(
            (held) => {
              if (closed || view.current !== v) return;
              // A waiting offer the note already holds is answered: its slot is free.
              if (drafts.offered(path)?.text === src.text) drafts.clearOffered(path);
              kept.forEach((was, i) => {
                if (held[i]) return;
                // Read again: its editor may have typed on after the first look, then closed
                // (Codex: the first look's words would be offered and the last ones removed).
                const d = drafts.reread(was);
                if (!d) return;
                if (d.text === src.text) drafts.removeIfSame(d);
                else takeIn(d);
              });
              showWaiting();
            },
          );
        const kept = drafts.typedIn(path, editor.owner);
        if (kept.length === 0) showWaiting();
        else offerKept(kept);
        // Words left under the address this note had before it moved while it was not open: found by
        // Pompom's own record of the move, and offered here (21 December 2026).
        if (!opened)
          void drafts
            .carryMoved(path, async (from) => {
              // The record of moves is At hand's: with that piece off there is no one to ask.
              if (!(await pieceOn("at-hand"))) return null;
              const r = await call<{ movedTo?: string }>("recent check", {
                path: from,
                once: true,
              });
              return r.movedTo;
            })
            .then((carried) => {
              if (!carried || closed || view.current !== v || pathNow.current !== path) return;
              offerKept(drafts.typedIn(path, editor.owner));
            });
        /**
         * The heading at a row of Contents, if its line still holds it. Contents may show the list
         * from before an edit that changed the headings (it is worked out again on a pause): then
         * the whole note is read again and the heading with those words nearest its old place is
         * taken, or none.
         */
        const headAt = (i: number): Heading | null => {
          const h = outlineNow.current[i];
          return h ? headLike(h) : null;
        };
        /** The heading `h` names in the note now: itself, or the nearest with its words. */
        const headLike = (h: Heading): Heading | null => {
          const holds = (x: Heading) =>
            x.from <= v.state.doc.length && headingText(v.state.doc.lineAt(x.from).text) === x.text;
          if (outlineWhole.current && holds(h)) return h;
          const all = wholeHeads();
          let best: Heading | null = null;
          for (const x of all ?? [])
            if (
              x.text === h.text &&
              holds(x) &&
              (!best || Math.abs(x.from - h.from) < Math.abs(best.from - h.from))
            )
              best = x;
          return best;
        };
        /** A fold from Contents waiting for the note to be parsed: the latest one asked. */
        let pendingFold: object | null = null;
        if (control)
          control.current = {
            openProperties() {
              const end = propertiesEnd(v.state);
              if (v.state.readOnly) return false;
              if (!end) {
                // Longer than the fold reads: shown as written, so only the cursor goes there.
                const long = propertiesAt(v.state.doc.toString());
                if (long.kind !== "block" || long.from === long.to) return false;
                v.focus();
                v.dispatch({
                  selection: { anchor: v.state.doc.lineAt(long.to - 1).to },
                  scrollIntoView: true,
                });
                return true;
              }
              // At the end of the last property, ready to change it or add one: never in the id.
              const at = v.state.doc.lineAt(lastPropertyEnd(v.state, end));
              propsBefore = { selection: v.state.selection, resting: readingOnly(v.state) };
              // Focused first, so the browser's own cursor cannot be read back over this one;
              // shown next, then the cursor: while hidden they are stepped over whole.
              v.focus();
              v.dispatch({ effects: openProperties.of(true) });
              v.dispatch({
                selection: { anchor: at.to },
                effects: EditorView.scrollIntoView(at.from, { y: "center" }),
              });
              return true;
            },
            closeProperties() {
              return closeProps(v);
            },
            addProperty() {
              if (propertiesEnd(v.state)) return this.openProperties();
              // Read as the parser reads them: an empty block takes the new line inside it, and
              // nothing goes above one that nothing closes, where its own properties, a private tag
              // among them, would turn into words (rule 8).
              const had = propertiesAt(v.state.doc.toString());
              if (had.kind === "open") return false;
              if (had.kind === "block" && had.from !== had.to) return this.openProperties();
              // Held (a put-back or a clash being settled): nothing is written, as for opening.
              if (v.state.readOnly) return false;
              // Out of rest first: at rest an edit is refused (restGuard).
              if (isResting(v.state)) v.dispatch({ effects: resting.reconfigure(restExt(false)) });
              propsBefore = { selection: v.state.selection, resting: false };
              v.focus();
              // Fences at the top with one empty line between, the cursor on it; one Cmd-Z. In the
              // note's own line ends (the editor splits an insert on its separator only), and after
              // a byte order mark, which stays the file's first character.
              v.dispatch({
                changes:
                  had.kind === "block"
                    ? { from: had.from, insert: sep }
                    : { from: had.start, insert: ["---", "", "---", ""].join(sep) },
                // The editor counts a line break as one, whatever the separator.
                selection: { anchor: had.kind === "block" ? had.from : had.start + 4 },
                effects: [openProperties.of(true), EditorView.scrollIntoView(0, { y: "start" })],
                // Not "input": the title's guard (keepTitleWhole) would move typed text after it.
                userEvent: "add.properties",
              });
              return propertiesShown(v.state);
            },
            propertiesOpen() {
              return propertiesShown(v.state);
            },
            putBackProperties,
            // Into the text if you are writing; a note at rest stays at rest.
            goToLine(line, where = "start", focus = !isResting(v.state)) {
              goToLineIn(v, line, where, focus);
            },
            showFile(path) {
              const text = v.state.doc.toString();
              const body = propertiesEnd(v.state);
              const name = (p: string) => p.slice(p.lastIndexOf("/") + 1).toLowerCase();
              // An embed not known to the note's resolved links yet (typed since the save): by its
              // file name, which is what a link names.
              const want = name(path);
              const hit = embedsIn(text, links, (t) =>
                name(t.replace(/[#|].*$/, "").trim()) === want ? path : undefined,
              ).find((e) => e.path === path && e.from >= body);
              if (!hit) return false;
              const folded: { from: number; to: number }[] = [];
              foldedRanges(v.state).between(hit.from, hit.from, (from, to) => {
                if (from <= hit.from && hit.from <= to) folded.push({ from, to });
              });
              if (folded.length) v.dispatch({ effects: folded.map((f) => unfoldEffect.of(f)) });
              const line = v.state.doc.lineAt(hit.from).number;
              goToLineIn(v, line, "center", true);
              showFileLanded(v, line);
              return true;
            },
            topLine() {
              const rect = v.dom.getBoundingClientRect();
              const block = v.lineBlockAtHeight(Math.max(0, -rect.top + 90));
              return v.state.doc.lineAt(block.from).number;
            },
            placeLine() {
              // The cursor's line once the reader has put it somewhere in this visit, in view or
              // not: reaching Bring a copy at the top of the page scrolls the window there, which
              // moves the view and not the place (found by its browser test, 3 December 2026).
              // Otherwise the start: the window has already left wherever it was being read.
              if (!cursorPut) return 1;
              return v.state.doc.lineAt(v.state.selection.main.head).number;
            },
            flush: () => flush().then((o) => o === "saved"),
            headings: () => outlineNow.current,
            docLength: () => v.state.doc.length,
            text: () => v.state.sliceDoc(),
            // Not parsed to the end within the moment a click may take (a fence typed in a long
            // note, on a slow or busy machine): folded once it is, rather than nothing done.
            foldSection: (i, want) => {
              const h = headAt(i);
              if (h) return foldSection(v, h.line, want);
              const clicked = outlineNow.current[i];
              if (outlineWhole.current || !clicked) return false;
              // The heading clicked, found again by its words (the list may change meanwhile);
              // a second click while one waits takes its place, so two never cancel out.
              const ticket = {};
              pendingFold = ticket;
              whenParsed(v, () => {
                if (pendingFold !== ticket) return;
                pendingFold = null;
                const again = headLike(clicked);
                if (again) foldSection(v, again.line, want);
              });
              return true;
            },
            foldLevel: (level) => {
              const h = wholeHeads();
              if (h) return foldLevel(v, h, level);
              const ticket = {};
              pendingFold = ticket;
              whenParsed(v, () => {
                if (pendingFold !== ticket) return;
                pendingFold = null;
                const again = wholeHeads();
                if (again) foldLevel(v, again, level);
              });
              return null;
            },
            levelOff: (i, by) => {
              const h = wholeHeads();
              return h ? levelOff(h, i, by) : "Still reading the note";
            },
            shiftLevel: (i, by) => {
              const h = wholeHeads();
              return h ? shiftLevel(v, h, i, by) : false;
            },
            addSectionAfter: (i) => {
              const h = wholeHeads();
              return h ? addSectionAfter(v, h, i) : false;
            },
            copySectionLink: (i) => {
              const h = headAt(i);
              return h ? copySectionLink(v, h) : Promise.resolve("Nothing here");
            },
            moveSectionToNote: (i) => {
              const h = headAt(i);
              const all = wholeHeads();
              const at = h && all ? all.findIndex((x) => x.from === h.from) : -1;
              if (!h || !all || at < 0 || v.state.readOnly) return;
              const last = v.state.doc.lineAt(
                Math.max(h.from, (all[sectionNext(all, at)]?.from ?? v.state.doc.length + 1) - 1),
              ).number;
              const ends = v.state.doc.line(last).to;
              if (echoRuns(v.state).some((e) => e.from < ends && e.to > h.from))
                return setNotice(
                  "Echoes stay in this note, so a section that holds them does too.",
                );
              toNote.current?.({ first: h.line, last, label: "Section", level: h.level });
            },
            savedHash: () => base.current?.hash,
            // Not the hold itself: a move with nothing typed has nothing to keep (Codex's review).
            unsaved: () =>
              !!running ||
              unsettled() ||
              v.composing ||
              v.compositionStarted ||
              returning > 0 ||
              (base.current !== undefined && v.state.sliceDoc() !== base.current.text),
            sectionPlaces: (line) => sectionPlaces(v, line),
            moveSection: (line, index) => moveSectionTo(v, line, index),
            stepSection: (line, by) => stepSection(v, line, by),
            docVersion: () => v.state.doc,
            seen: () => sightings.current,
            async applyEdits(hash, edits, since) {
              // After any input method's composition: never in the middle of a word being formed.
              for (let waited = 0; v.composing && waited < 30_000; waited += 25)
                await new Promise((r) => setTimeout(r, 25));
              if (v.composing || view.current !== v) return "moved";
              // Every save on its way, and anything typed since, saved first, so it stays in the
              // editing session and never becomes part of the put-back's own checkpoint, which its
              // Undo would take out. A save in flight is waited for even when the text is back to
              // what was saved.
              for (let round = 0; round < 3; round++) {
                if ((await flush()) !== "saved") return "moved";
                if (!running && v.state.sliceDoc() === base.current?.text) break;
              }
              if (v.composing || view.current !== v) return "moved";
              if (running || v.state.sliceDoc() !== base.current?.text) return "moved";
              // Changed by something other than this editor since it was worked out, even back
              // to the same text: shown, never worked out again on its own (plan, section 7).
              if (lastForeign.current > since) return "unknown";
              // Made only on the very version it was worked out on: anything typed or saved here
              // since means it is worked out again, so its checks for text already elsewhere, near
              // copies and block ids are made on the note as it is.
              if (base.current?.hash !== hash)
                return versions.current.has(hash) ? "moved" : "unknown";
              const now = v.state.sliceDoc();
              // Offsets as the editor counts them, one character per line break.
              const crlf = sep === "\r\n";
              const inEditor = (p: number) =>
                crlf ? p - (now.slice(0, p).match(/\r\n/g)?.length ?? 0) : p;
              v.dispatch({
                changes: edits.map((e) => ({
                  from: inEditor(e.from),
                  to: inEditor(e.to),
                  insert: e.insert,
                })),
                userEvent: "input.putback",
                annotations: [isolateHistory.of("full"), own.of(true)],
                // Exactly the edits worked out: no guard of the writer's typing (the title line,
                // block ids, drawn blocks, the properties) may move or drop a part of it, which
                // would then be saved as put back (review, 22 November 2026).
                filter: false,
              });
              return "applied";
            },
            async saveAs(reason) {
              const naming: { reason: string; checkpoint?: string } = { reason };
              named.current = naming;
              const o = await flush();
              if (named.current === naming) named.current = undefined;
              return {
                saved: o === "saved",
                ...(naming.checkpoint ? { checkpoint: naming.checkpoint } : {}),
              };
            },
            composing: () => v.composing || v.compositionStarted,
            resting: () => isResting(v.state),
            rest() {
              // Never mid-word: an input method's choice is finished first (Codex review).
              if (v.composing || v.compositionStarted) return;
              rest(v);
            },
            resume() {
              if (!wroteHere) {
                const end = v.state.doc.length;
                v.dispatch({ selection: { anchor: end }, scrollIntoView: true });
              }
              v.focus();
            },
            find() {
              v.dispatch({ effects: setFind.of({ query: "", current: 0 }) });
            },
            checkSpelling() {
              void nextMark(v, true);
            },
            pickIcon(anchor, back) {
              pickIcon(v, anchor, back);
            },
            holdStill(still) {
              if (view.current === v)
                v.dispatch({ effects: savingAgain.reconfigure(still ? writable(false) : []) });
            },
            detach() {
              detached = true;
              gone = true;
              // Nothing is tried again from here: the page says what happened to the note.
              const was = failedNotice;
              failedNotice = undefined;
              if (was !== undefined) setNotice((n) => (n === was ? undefined : n));
            },
            setLocked(locked) {
              if (locked) {
                held = true;
                (host.current as HTMLElement | null)?.setAttribute("data-held", "true");
                // The text last saved, and what is typed on it already: the start of the record.
                const cur = base.current;
                if (cur) {
                  const was = inDoc(cur.text);
                  const d = difference(was, v.state.doc.toString());
                  sinceBase = ChangeSet.of(
                    d.from === d.to && d.insert === "" ? [] : [d],
                    was.length,
                  );
                } else sinceBase = null;
                return;
              }
              if (!held) return;
              held = false;
              reloadAskAgain();
              (host.current as HTMLElement | null)?.removeAttribute("data-held");
              // Typed meanwhile: laid over the note as the move left it, then saved. Otherwise a
              // look at the disk skipped while held is made now.
              if (sinceBase && (textNow() !== base.current?.text || unsettled())) void handOver();
              else {
                sinceBase = null;
                // A save of ours still unanswered, its next try skipped by the hold: tried now.
                if (unsettled()) void flush();
                if (missed) {
                  missed = false;
                  reconcile();
                }
              }
            },
          };
        // Opened at a line found by search, or at a heading.
        const line = at ? /^L(\d+)(?:-(\d+))?$/.exec(at) : null;
        const back = left && left.private === n.meta.private;
        // Opened anew, ready to write: drawn whole until the first key, click or arrow, the cursor
        // in all the same. Back is as it was left.
        // The focus is never taken from a field, a menu or a dialog you went to while the note was
        // coming (the command bar, a rename): the note opens at rest instead. From a click on a row
        // of Files (the focus left where it was) or a link it is taken; never from the note's own
        // title or menu (Codex review), nor from the Files tree while it holds the focus (its Enter,
        // or a click after its key put the focus there): the focus stays in the tree
        // (docs/files-panel-plan.md, keyboard and focus; found by the Linux runner, where the
        // note came in before the test looked). A note just made to be written in takes it from those.
        const free = () => {
          const on = document.activeElement;
          return (
            !on?.closest(
              "input, textarea, select, [contenteditable='true'], [role='dialog'], [role='menu'], [role='tree']",
            ) || !!on.closest(".live-editor")
          );
        };
        // Before the focus is judged: the field they were typed in goes as they are taken.
        const typing = typedBefore?.typing();
        const writing = typedBefore?.writing();
        const ahead = typedBefore?.take();
        // Nor does a note just made take it from the command bar, opened again while it was coming,
        // or from the sheet opened over it (Copy for another AI): the next keys, Cmd-Enter among
        // them, are theirs (18 December 2026).
        const inBar = sheetOpen() || !!document.activeElement?.closest(".bar-backdrop");
        const take = autoFocus && !inBar && !typedBefore?.left() && (!fresh || free());
        if (autoFocus && !take && !back) rest(v);
        if (fresh && take && !back) v.dispatch({ effects: openFresh.of(null) });
        if (back) {
          // Back where you were: the words at the top of the window, then writing if you were.
          if (!made)
            setNotice(
              reloadedAs
                ? "Pompom was updated. Undo starts again from here."
                : "This note changed while you were away. Its undo history was cleared.",
            );
          if (left.writing && !typedBefore?.left() && free()) v.focus();
          // Left writing, but a field has the focus now: at rest, never editable and unfocused.
          else if (left.writing) rest(v);
          const place = left.place;
          if (place && !ahead) {
            // Put back once laid out, and again once the fonts are in, unless you have moved since:
            // a key, a click, a scroll or a new selection leaves the page where you took it.
            let frames = 0;
            let placedAt: number | undefined;
            const show = () => {
              if (view.current !== v) return;
              if (showEditorPlace(v, place)) placedAt = window.scrollY;
              else if (frames++ < 20) requestAnimationFrame(show);
            };
            requestAnimationFrame(show);
            const sel = v.state.selection;
            void document.fonts.ready.then(() =>
              setTimeout(
                () =>
                  view.current === v &&
                  !touched &&
                  (placedAt === undefined || Math.abs(window.scrollY - placedAt) < 2) &&
                  v.state.selection.eq(sel) &&
                  showEditorPlace(v, place),
                250,
              ),
            );
          }
        } else if (line) {
          control?.current?.goToLine(Number(line[1]), "center", take);
          // A range: lines a block was moved to, tinted for a moment.
          if (line[2]) showLandedLines(v, Number(line[1]), Number(line[2]));
        } else if (at) {
          landOnAnchor(v, at, take);
          // Landed before the render came, by the heading's words alone: landed again by the full
          // path or the block id once it comes, unless you have moved since.
          landing = { at, selection: v.state.selection };
        } else {
          // Where the cursor was when the note was last left; a daily note at the end of its last
          // words, where the day is added to; any other at the start of the text, after the
          // properties, which stay folded (21 October 2026).
          const text = v.state.doc.toString();
          const kept = readCursor(path);
          const was = kept ? findCursor(kept, text) : null;
          const fm = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n)*/.exec(text)?.[0].length ?? 0;
          const end = Math.max(fm, text.replace(/\s+$/, "").length);
          // The caret only: a selection left behind would greet you with its bar.
          if (was) v.dispatch({ selection: { anchor: was.head } });
          else if (atEnd && end > fm) v.dispatch({ selection: { anchor: end } });
          else v.dispatch({ selection: { anchor: wordsStart(v.state) } });
          if (take) v.focus();
          const place = was?.place;
          if (place && !ahead) {
            // As Back puts a place back: once laid out, and again once the fonts are in, unless
            // you have moved since.
            // A scroll of any kind since (the wheel, the scroll bar, a key) leaves the page where it is.
            let frames = 0;
            let placedAt: number | undefined;
            const show = () => {
              if (view.current !== v) return;
              if (showEditorPlace(v, place)) placedAt = window.scrollY;
              else if (frames++ < 20) requestAnimationFrame(show);
            };
            requestAnimationFrame(show);
            const sel = v.state.selection;
            void document.fonts.ready.then(() =>
              setTimeout(
                () =>
                  view.current === v &&
                  !touched &&
                  (placedAt === undefined || Math.abs(window.scrollY - placedAt) < 2) &&
                  v.state.selection.eq(sel) &&
                  showEditorPlace(v, place),
                250,
              ),
            );
          } else if (was || (atEnd && end > fm))
            requestAnimationFrame(() => {
              if (view.current !== v) return;
              const head = v.state.selection.main.head;
              v.dispatch({
                effects: EditorView.scrollIntoView(head, { y: was ? "center" : "nearest" }),
              });
            });
          // Come back to with nothing kept (left unsaved, or long ago): from the top, as a note
          // opened anew; the page did not scroll there, waiting for a place to be put back.
          if (cameBack()) window.scrollTo(0, 0);
        }
        // However the note opened, at rest too (the bar opened meanwhile): what was typed is never
        // dropped, and never written over a selection.
        if (ahead) {
          // After the words the day has already, as a paragraph of its own, as it was typed: never
          // in the middle of a line where the cursor was last. In a note just made they go on from
          // the cursor, in the words they were typed after (typed-into.ts).
          const onFrom = typedBefore?.atCursor?.() ? v.state.selection.main.head : undefined;
          const last = v.state.doc.toString().trimEnd().length;
          const start = wordsStart(v.state);
          const after = onFrom === undefined && last > start;
          // The whole of the last line: two spaces at its end are a line break the user wrote.
          const from = onFrom ?? (after ? v.state.doc.lineAt(last).to : start);
          // A file of properties or a title alone may end without a new line; after properties the
          // editor makes it itself (afterProperties.ts).
          const glued =
            onFrom === undefined &&
            from > 0 &&
            v.state.doc.lineAt(from).from < from &&
            !closingLine(v.state);
          // In lines, whatever the file's own line endings (toText splits only on those).
          const gap = after ? "\n\n" : glued ? "\n" : "";
          // Above a section Pompom keeps at the day's end (the echoes), as typing there goes.
          // Asked with a mark in the words' place: they may begin with new lines themselves.
          const mark = "\0";
          const put = after ? placeBeside(v.state, from, mark) : { from, insert: mark };
          const [above = "", below = ""] = (put.insert === mark ? gap + mark : put.insert)
            .replaceAll("\r\n", "\n")
            .split(mark);
          const words = Text.of(`${above}${ahead}${below}`.split("\n"));
          const at = put.from + above.length;
          v.dispatch({
            changes: { from: put.from, insert: words },
            // The cursor, or what is selected, as in the field.
            selection: typing
              ? { anchor: at + typing.anchor, head: at + typing.head }
              : { anchor: at + ahead.length },
            // A paragraph of its own is put in as it is: what typing at a line's end does (a block's
            // id moved along with it) would give the day's last words' id to these.
            filter: !after,
            userEvent: "input.type",
            annotations: restControl.of(true),
            scrollIntoView: true,
          });
          // Still being typed, though the note was left at rest before: the next letters go in too.
          if (typing && free()) v.focus();
        } else if (writing && free()) v.focus();
        void loadLinks();
        loadMargin();
      },
      (e: Error) => {
        // Closed since: the field may be a later visit's, its own read still to come.
        if (closed) return;
        typedBefore?.unread();
        setNotice(
          e instanceof CommandFailed && e.code === "not_found"
            ? `There is no note at ${path}.`
            : e.message,
        );
      },
    );
    // The editor could not be made: said, never a blank place with "Saved" over it. Never "reload":
    // words typed while Today opened are in its field only, and going to another page adds them to
    // the day (typed-ahead.ts, `leave`). The fault itself still reaches the console.
    opening.catch((e: unknown) => {
      if (!closed && !view.current)
        setNotice(
          "This note could not be opened for writing. Go to another note and come back to try again.",
        );
      throw e;
    });
    return () => {
      readsOff.abort();
      clearTimeout(slowTimer);
      unguard();
      unsaver?.();
      askBeforeReload(editorId.current, undefined);
      keepOpenOnLeave(editorId.current, undefined);
      stopDim?.();
      stopWriting?.();
      window.removeEventListener(MOVE_ANSWERED, answered);
      window.removeEventListener("pompom-put", putDone);
      window.removeEventListener("pompom-capture-undone", undoneByLine);
      // Closing: what is typed is saved; if it cannot be, it is kept in recent saves and in this
      // browser, and offered back when the note next opens. An Enter still waiting for the @ menu's
      // answer goes in first, so it is in what is saved.
      if (view.current) endAtWait(view.current);
      finalText = view.current?.state.sliceDoc();
      const v = view.current;
      keepPlace();
      window.removeEventListener("pagehide", keepPlace);
      window.removeEventListener("scroll", scrolledPlace);
      window.removeEventListener("wheel", yours);
      window.removeEventListener("touchmove", yours);
      clearTimeout(placeTimer);
      // Kept for Back only when saved and with nothing pending: never with unsaved words or a clash.
      if (
        v &&
        base.current &&
        !conflict.current &&
        !running &&
        !unsettled() &&
        !waiting() &&
        v.state.sliceDoc() === base.current.text &&
        // Its privacy changed while it was open: the undo history may hold words written under
        // the other (Codex review).
        [...privacies.current].every((p) => p === wasPrivate)
      )
        keepState(
          pathNow.current,
          {
            json: v.state.toJSON({ history: historyField, restSteps, additions, tableViews }),
            text: base.current.text,
            hash: base.current.hash,
            writing: !isResting(v.state),
            // The editor is out of the page by now: the place read as you left.
            place: placeKept(),
            private: wasPrivate,
          },
          openedAt,
        );
      closed = true;
      window.removeEventListener(RELOAD_EVENT, wakeRefused);
      window.removeEventListener("focus", wakeWaiting);
      window.removeEventListener(RELOAD_ASK_EVENT, wakeWaiting);
      editor.release();
      unwatchRows.current?.();
      around.removeEventListener("compositionstart", wordWait.began, true);
      clearTimeout(retry);
      clearTimeout(marginTimer);
      if (ticking) clearInterval(ticking);
      view.current?.destroy();
      view.current = null;
      if (control) control.current = undefined;
      // The line's Undo under way is answered first: what was typed is saved over it.
      const last = (propsUndo ?? Promise.resolve())
        .catch(() => {})
        .then(() => flush())
        .then(async (o) => {
          const text = finalText;
          if (o === "saved" || text === undefined || opened) return;
          // Already kept in this browser as it was typed; also set aside in recent saves on the Mac.
          await call("note keep", { note: pathNow.current, text, why: "unsaved" }).catch(() => {});
        })
        .finally(() => holdUnsaved(editorId.current, false));
      if (closing) closing.current = last;
    };
  }, []);

  // The note was moved or renamed under this editor: it carries on at the new path, and takes in
  // what the move changed in it (links rewritten) as a change from disk, outside its undo history.
  const firstPath = useRef(path);
  useEffect(() => {
    if (firstPath.current === path) return;
    // Words kept in this browser under the old path are for a path that is not there now; so is
    // what Back would bring back.
    forgetKept(firstPath.current);
    typingRef.current?.clear(firstPath.current);
    // Words offered and not answered yet go along: this may be their only copy.
    drafts.moveOffered(firstPath.current, path);
    firstPath.current = path;
    document.body.dataset.noteShown = path;
    view.current?.dispatch({ effects: surfaceName.reconfigure(nameOf(path)) });
    engine.current?.reconcile();
  }, [path]);

  // The mascot reads along while you read (mood.ts, docs/one-page-plan.md, section 5): a scroll of
  // yours at rest (the wheel, a touch, the page keys), never one Pompom makes; and not while the
  // window is elsewhere.
  useEffect(() => {
    const atRest = () => {
      const v = view.current;
      return !!v && readingOnly(v.state);
    };
    const scrolled = () => {
      if (atRest()) signal({ scrolledAt: Date.now() });
    };
    const keys = (e: KeyboardEvent) => {
      if (/^(PageUp|PageDown|Home|End|ArrowUp|ArrowDown| )$/.test(e.key)) scrolled();
    };
    const away = () => signal({ restingSince: undefined });
    const back = () => {
      if (atRest()) signal({ restingSince: Date.now() });
    };
    window.addEventListener("wheel", scrolled, { passive: true });
    window.addEventListener("touchmove", scrolled, { passive: true });
    window.addEventListener("keydown", keys);
    window.addEventListener("blur", away);
    window.addEventListener("focus", back);
    return () => {
      window.removeEventListener("wheel", scrolled);
      window.removeEventListener("touchmove", scrolled);
      window.removeEventListener("keydown", keys);
      window.removeEventListener("blur", away);
      window.removeEventListener("focus", back);
    };
  }, []);

  // Changed somewhere else: taken in when nothing here is unsaved, outside the undo history.
  // Not as the editor is made, when nothing has changed yet: a change heard before its view exists
  // is looked at once it does (reconcile's beforeView).
  const versionAtStart = useRef(changes.version);
  // biome-ignore lint/correctness/useExhaustiveDependencies: on each change in the vault
  useEffect(() => {
    if (changes.version === versionAtStart.current) return;
    engine.current?.reconcile();
    // Something the drawing depends on may have changed elsewhere: drawn again.
    view.current?.dispatch({ effects: refreshMap.of(null) });
  }, [changes.version]);

  /** Keep this version, over the other app's; theirs stays in the note's history. */
  const keepMine = () => {
    const v = view.current;
    if (!v || !theirs || taking.current) return;
    base.current = theirs;
    setTheirs(undefined);
    conflict.current = false;
    reloadAskAgain();
    generation.current++;
    // What was said about the clash, or a try that failed, is over with it.
    setNotice(undefined);
    setState("editing");
    void engine.current?.flush();
    // Back to writing, where the user was; a note at rest stays at rest.
    if (!isResting(v.state)) v.focus();
  };
  /**
   * Take the other app's version, once this one is safely kept in recent saves. One choice at a
   * time: until it is answered neither button acts, so a late answer never lands on a newer clash.
   */
  const takeTheirs = async () => {
    const v = view.current;
    if (!v || !theirs || taking.current) return;
    taking.current = true;
    setTakingNow(true);
    try {
      await takeVersion(v, theirs);
    } finally {
      taking.current = false;
      setTakingNow(false);
    }
  };
  const takeVersion = async (v: EditorView, theirs: { text: string; hash: string }) => {
    // Nothing can be typed while this version is being set aside, so nothing typed is left out.
    v.dispatch({ effects: editing.reconfigure(writable(false)) });
    try {
      // A task ticked or an image arriving meanwhile still changes the text: set that aside too.
      let mine = v.state.sliceDoc();
      const aside = opened ? drafts.aside(path) : undefined;
      for (let round = 0; ; round++) {
        // An opened file's version waits in this browser, offered back when it next opens.
        // Not kept there (no room), nothing is taken: the words on screen may be the only copy.
        if (aside) {
          if (!aside(mine)) throw new Error("this browser has no room to keep it.");
        } else await call("note keep", { note: path, text: mine });
        if (view.current !== v || v.state.sliceDoc() === mine) break;
        if (round >= 3) throw new Error("the text kept changing");
        mine = v.state.sliceDoc();
      }
    } catch (e) {
      if (view.current === v) v.dispatch({ effects: editing.reconfigure(writable(!readOnly)) });
      setNotice(`Your version could not be set aside, so nothing changed: ${(e as Error).message}`);
      return;
    }
    if (view.current !== v) return;
    v.dispatch({ effects: editing.reconfigure(writable(!readOnly)) });
    base.current = theirs;
    setTheirs(undefined);
    conflict.current = false;
    reloadAskAgain();
    generation.current++;
    engine.current?.replace(theirs.text);
    typingRef.current?.clear(path);
    setNotice(undefined);
    setState("saved");
    signal({ conflict: false });
    // Changed again while the choice was open or being made: what is on disk now comes in.
    engine.current?.reconcile();
    if (!isResting(v.state)) v.focus();
  };
  /** Put back text typed here earlier and never saved; it is saved over the note as it is now. */
  const putBack = () => {
    const v = view.current;
    if (!v || !draft) return;
    // Whole, its Echoes section with it: the copy kept is let go only once its words are here.
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: draft.text },
      annotations: [restControl.of(true), isolateHistory.of("full"), own.of(true)],
    });
    if (!v.state.doc.eq(v.state.toText(draft.text)))
      return setNotice("Not put back. Your text is still kept here.");
    offered.current = false;
    drafts.settle(path, draft);
    setDraft(undefined);
    if (!isResting(v.state)) v.focus();
  };

  return (
    <>
      <div className={`live-state live-${state}`} aria-live="polite">
        {state === "saved"
          ? "Saved"
          : state === "saving"
            ? "Saving…"
            : state === "editing"
              ? "Editing"
              : "Changed in two places"}
      </div>
      {state === "conflict" ? (
        <div className="draft-notice live-conflict-notice">
          <p className="draft-message">
            This note was changed somewhere else while you were editing it here. Nothing is saved
            until you choose.
          </p>
          <div className="draft-actions">
            <button type="button" disabled={takingNow} onClick={keepMine}>
              Keep my version
            </button>
            <button type="button" disabled={takingNow} onClick={() => void takeTheirs()}>
              Use the other version
            </button>
          </div>
        </div>
      ) : null}
      {draft ? (
        <div className="draft-notice">
          <p className="draft-message">
            You have text in this note that was not saved, from{" "}
            {new Date(draft.at).toLocaleString("en-GB")}.
          </p>
          <div className="draft-actions">
            <button type="button" onClick={putBack}>
              Put it back
            </button>
            <button
              type="button"
              onClick={() => {
                offered.current = false;
                drafts.settle(path, draft);
                setDraft(undefined);
              }}
            >
              Discard it
            </button>
          </div>
        </div>
      ) : null}
      {notice ? (
        // A wait is not a problem: said in ink.
        <p className={noticeClass(notice)}>{notice}</p>
      ) : null}
      <div className="live-editor" ref={host} />
      {pictureMenu}
    </>
  );
}
