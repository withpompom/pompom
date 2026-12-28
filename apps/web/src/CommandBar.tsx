// The command bar: one box on every screen, opened with Cmd-K. It opens empty, on recent notes,
// with the last search as the first row (Enter or Alt-Up puts it back); results come as you
// type, from this Mac's own index. Enter opens a note at the matching passage, Shift-Enter peeks
// at it beside the note you are reading, Tab lists every match inside the selected note,
// Cmd-Enter makes a note with the words typed. Text pasted into it, more than a few words, can go
// straight to today's note, or become a new note named by its first line. With a note open,
// `move` and a folder moves it.

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { shownWords } from "../../../packages/core/src/tasks/shown-words.ts";
import {
  type AskAnswer,
  type AskProgress,
  type AskSource,
  type AskState,
  AskView,
  askAnnouncement,
  askFooter,
  askFor,
  citedCellsOf,
  citedWordsOf,
  NO_KEY,
  sourceAt,
} from "./AskView.tsx";
import { AtHandRows, openHandRow, useAtHand } from "./AtHandList.tsx";
import { CommandFailed, call, openPdfAt, pieceKnown, type SearchResult } from "./api.ts";
import { forgetKeptAsk, keepShowing, keptAsk } from "./askKept.ts";
import type { AtHandRow } from "./atHand.ts";
import { addPin, isPinnedNow } from "./atHandTab.ts";
import { addToWords, BarAddRow, type ListedTable, type RowAdded, tableName } from "./BarAddRow.tsx";
import {
  BarSwitch,
  type Flipped,
  flipSetting,
  openSetting,
  useBarSettings,
  whereOf,
} from "./BarSettings.tsx";
import { enterIsControls } from "./barKeys.ts";
import { ClipFetch, isAddress } from "./ClipFetch.tsx";
import { SAID, SAID_NAMES, type Said } from "./captureData.ts";
import type { CitedCell } from "./citedRow.ts";
import { captureFiles, pastedFiles } from "./DropCapture.tsx";
import { requestFileDays } from "./FilingCard.tsx";
import { failedWords } from "./failLine.ts";
import { focusEditor } from "./focusEditor.ts";
import { GRAPH_PRINT, graphPrintable } from "./GraphPrint.tsx";
import { openHandover, sheetOpen } from "./handover.ts";
import { FileDrawing, Magnifier } from "./icons.tsx";
import { addTaskKeyShown, keysHere } from "./keysHere.ts";
import { modName, showTab, TAB_KEYS, type Tab, useLeftFor } from "./leftColumn.ts";
import { notePut } from "./live/putInto.ts";
import {
  announceMoved,
  FolderRows,
  folderLabel,
  folderRows,
  holdFor,
  type MoveQuestion,
  type MoveTarget,
  moveNote,
  pickable,
  useFolders,
} from "./Move.tsx";
import { signal } from "./mascot/signals.ts";
import { gettingLine, type MeaningShown, offerLine, useMeaning } from "./meaningBar.ts";
import { type FoundRow, OnThisMacSection, onAMac, useOnThisMac } from "./OnThisMac.tsx";
import type { OpenedGrantRow } from "./OpenedPage.tsx";
import { isOpenKey, openKeyName } from "./openKey.ts";
import { choosePanel } from "./openPanel.ts";
import { Passage } from "./Passage.tsx";
import { inPicture, openPictureAlone, pictureHitHref } from "./pictureHit.ts";
import { pinShownNotice, unpinWithUndo } from "./pinNotice.ts";
import { Quoted } from "./Quoted.tsx";
import { looksLikeQuestion, titleMatches } from "./question.ts";
import { RowIcon } from "./RowIcon.tsx";
import {
  dayName,
  dayStepHref,
  hitWords,
  moveInPlace,
  noteHref,
  notePageHref,
  noteStillOpening,
  noteWords,
  openedHref,
  openNotePath,
  parseRoute,
  previewHref,
  withoutPreview,
} from "./route.ts";
import { useStillReading } from "./stillReading.ts";
import { typeInto } from "./typed-into.ts";
import { usePiece } from "./usePiece.ts";
import { writeIn } from "./writeNext.ts";

const WHY: Record<SearchResult["why"], string> = {
  title: "Title",
  heading: "Heading",
  text: "Text",
  typo: "Close spelling",
  day: "Daily note",
  pdf: "In the PDF",
  picture: "In the picture",
  meaning: "Meaning",
};

interface Match {
  text: string;
  highlights: [number, number][];
  /** How it is shown, where that differs from the note's own words. */
  shown?: { text: string; highlights: [number, number][] };
  headingPath: string[];
  line: number;
}
interface Recent {
  path: string;
  title: string;
  icon?: string | null;
  folder: string;
}

/** Earlier searches, newest first, kept in this browser only. Storage can be refused. */
const earlier = {
  key: "pompom.searches",
  read(): string[] {
    try {
      const v = JSON.parse(localStorage.getItem(this.key) ?? "[]") as unknown;
      return Array.isArray(v)
        ? v.filter((x): x is string => typeof x === "string").slice(0, 20)
        : [];
    } catch {
      return [];
    }
  },
  add(q: string) {
    try {
      const all = [q, ...this.read().filter((x) => x !== q)].slice(0, 20);
      localStorage.setItem(this.key, JSON.stringify(all));
    } catch {
      // No storage: nothing to remember.
    }
  },
};

/**
 * A note's name from pasted words: their first line with words in it, without Markdown's marks
 * or the characters a name cannot hold, cut at a word near 60 characters.
 */
export function nameFromText(text: string): string {
  const line = text.split(/\r?\n/).find((l) => /[\p{L}\p{N}]/u.test(l)) ?? "";
  let name = line
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[.\]\s+)?|\d{1,9}[.)]\s+)*/u, "")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are taken out
    .replace(/[/\\:*?"<>|#^[\]\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "")
    .trim();
  // Cut by characters, not UTF-16 units, so an emoji or a rare Chinese character stays whole.
  const chars = Array.from(name);
  if (chars.length > 60) {
    const cut = chars.slice(0, 60).join("");
    const space = cut.lastIndexOf(" ");
    name = (space > 30 ? cut.slice(0, space) : cut).trim();
  }
  // Windows refuses a name ending in a dot or a space, and the names of its devices.
  name = name.replace(/[.\s]+$/u, "");
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name)) name = `${name} note`;
  return name || "Pasted";
}

const WORD =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/** Small words a title does not end on: "about the" is cut back to before them. */
const TRAILING =
  /\s+(?:a|an|the|of|to|in|on|at|for|with|about|and|or|but|by|from|as|is|are|was|that|this)$/i;
const ADDRESS = /^<?(?:https?:\/\/|www\.)\S+>?$/i;

/** Markdown's marks off one line: its block marks, emphasis, code, and links as their words. */
function bareLine(line: string): string {
  const heading = /^\s{0,3}#{1,6}\s+/.test(line);
  return (
    line
      // A heading keeps its number ("2. Results"); a list item's marker goes.
      .replace(
        heading ? /^\s{0,3}#{1,6}\s+/ : /^\s*(?:>\s*|[-*+]\s+(?:\[.\]\s+)?|\d{1,9}[.)]\s+)*/u,
        "",
      )
      .replace(/\s+#+\s*$/, "")
      .replace(/!?\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/(\*\*|\*|~~|==|`)(?=\S)(.+?)(?<=\S)\1/g, "$2")
      // Underscores only at a word's edge, so snake_case stays as it is.
      .replace(/(?<![\p{L}\p{N}_])(__?)(?=\S)(.+?)(?<=\S)\1(?![\p{L}\p{N}_])/gu, "$2")
      .trim()
  );
}

/** How many words some text holds, a Chinese, Japanese or Korean character counting as half. */
function weightOf(text: string): number {
  let n = 0;
  for (const m of text.matchAll(WORD)) n += CJK.test(m[0]) ? 0.5 : 1;
  return n;
}

/**
 * At most `most` words of some text (a Chinese, Japanese or Korean character counting as half a
 * word, so about sixteen of them), ending on a whole Chinese word where the text has one, and cut
 * back from a small word left at the end.
 */
function firstWords(text: string, most: number): string {
  let n = 0;
  let end = 0;
  for (const m of text.matchAll(WORD)) {
    n += CJK.test(m[0]) ? 0.5 : 1;
    if (n > most) break;
    end = (m.index ?? 0) + m[0].length;
  }
  if (end >= text.trimEnd().length) return text.trim();
  // Cut inside a run of Chinese: back to the end of a whole word, as the browser cuts them.
  if (CJK.test(text[end - 1] ?? "") && CJK.test(text[end] ?? "") && "Segmenter" in Intl) {
    let edge = 0;
    for (const w of new Intl.Segmenter("zh", { granularity: "word" }).segment(text)) {
      if (w.index + w.segment.length > end) break;
      edge = w.index + w.segment.length;
    }
    if (weightOf(text.slice(0, edge)) >= 2) end = edge;
  }
  let cut = text.slice(0, end).trim();
  // "about the" goes whole; one word is always left.
  while (TRAILING.test(cut) && cut.replace(TRAILING, "").trim())
    cut = cut.replace(TRAILING, "").trim();
  return cut;
}

/**
 * Where a long first line breaks naturally: a sentence's end, a comma, a colon, a semicolon, a
 * dash, a bracket or "which", the first that leaves at least three words (four Chinese
 * characters). A dot after a short word or inside one (Dr., e.g., U.S.) ends no sentence, and an
 * address's colon is no break.
 */
function firstClause(line: string): string | undefined {
  const BREAK = /[.!?](?=\s|$)|[。！？，,；;（(]|[:：](?!\/\/)|\s[-–—]\s|[—–](?!\d)|\s+which\s/giu;
  for (const m of line.matchAll(BREAK)) {
    const at = m.index ?? 0;
    const before = line.slice(0, at);
    if (m[0] === ".") {
      const word = /(\S+)$/.exec(before)?.[1] ?? "";
      if (word.length < 3 || word.includes(".") || /^\d+$/.test(word)) continue;
    }
    // A sentence's end may leave two words; any other break, three.
    if (weightOf(before) >= (/^[.!?。！？]$/u.test(m[0]) ? 1.9 : 2.9)) return before.trim();
  }
  return undefined;
}

/**
 * A title for a pasted new note, by a local rule (3 November 2026): its title in properties,
 * or a heading that comes first; else a short first line that reads as a title (about 60
 * characters at most, no closing full stop); else the first sentence, cut at its first natural
 * break, about eight words at most. A line that is only a web address is passed over. Shown to be
 * edited before the note is made; nameFromText makes it a name a file can have.
 */
export function titleFromText(text: string): string {
  let lines = text.split(/\r?\n/);
  // Properties at the top: their title, or nothing from them.
  if (/^﻿?---\s*$/.test(lines[0] ?? "")) {
    const close = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l));
    if (close > 0) {
      const title = lines
        .slice(1, close)
        .map((l) => /^title:\s*(.+)$/i.exec(l)?.[1])
        .find(Boolean);
      const t = title?.trim().replace(/^(["'])(.*)\1$/, "$2");
      if (t) return ruleName(t);
      lines = lines.slice(close + 1);
    }
  }
  const worded = lines.filter((l) => /[\p{L}\p{N}]/u.test(l));
  const firstLine = worded.find((l) => !ADDRESS.test(l.trim())) ?? "";
  // Only an address: its site's name.
  if (!firstLine) {
    const host = /^<?(?:https?:\/\/)?(?:www\.)?([^/\s>]+)/i.exec(worded[0]?.trim() ?? "")?.[1];
    return nameFromText(host ?? text);
  }
  const first = bareLine(firstLine);
  if (!first) return nameFromText(text);
  if (/^\s{0,3}#{1,6}\s+\S/.test(firstLine)) return ruleName(first);
  // Short: about 60 characters at most, and so about 24 Chinese ones (twelve words' worth).
  if (Array.from(first).length <= 60 && weightOf(first) <= 12 && !/[.。!！,，;；、…]$/u.test(first))
    return ruleName(first.replace(/[:：]$/u, ""));
  return ruleName(firstWords(firstClause(first) ?? first, 8));
}

/** The rule's title as a name: what a name cannot hold changed, cut at a word near 60 characters. */
function ruleName(title: string): string {
  let name = typedName(title);
  const chars = Array.from(name);
  if (chars.length > 60) {
    const cut = chars.slice(0, 60).join("");
    const space = cut.lastIndexOf(" ");
    name = typedName(space > 30 ? cut.slice(0, space) : cut);
  }
  return name || "Pasted";
}

/**
 * A title typed for the note, as a name a file can have: only what a name cannot hold is changed,
 * nothing taken from its start or cut from its end.
 */
export function typedName(title: string): string {
  const name = title
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are taken out
    .replace(/[/\\:*?"<>|#^[\]\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.\s]+$/u, "");
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name) ? `${name} note` : name;
}

/** Pasted text counts as something to keep, not to search for, when it is more than a phrase. */
/** Pasted text kept for today's note; one web address is offered as Clip this page instead. */
const isKeepable = (text: string, clipping: boolean) =>
  !(clipping && isAddress(text)) && (text.includes("\n") || text.trim().length > 80);

/** Where the user is: the note they are reading, if any. */
function readingNow(): string | undefined {
  const r = parseRoute(location.hash);
  return r.screen === "note" ? r.path : undefined;
}

/**
 * The note a task asked for here is about: the note open, or the day's note on Today, so a task
 * asked for while a private note or a private day is open stays in it.
 */
function taskFrom(): string | undefined {
  const r = parseRoute(location.hash);
  if (r.screen === "note") return r.path;
  if (r.screen === "day") return `Daily/${r.date}.md`;
  if (r.screen === "home") {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    return `Daily/${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.md`;
  }
  return undefined;
}

const atLine = (line: number) => (line > 0 ? `L${line}` : undefined);

/** A task's day as the preview shows it: "Fri 9 Oct". */
function taskDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(new Date(y, m - 1, d));
}

/** A day with its year, as the bar offers its daily note: "Fri 29 Jan 2027". */
const dayWithYear = (day: string) => `${taskDay(day)} ${day.slice(0, 4)}`;

/**
 * The focus, taken by the bar while it is open, given back when it closes on the same page: to the
 * note being written, at its caret, or to what had it (17 December 2026: the next letters typed
 * went nowhere). Gone to another page, or taken by what the bar opened, it is left alone.
 */
function useFocusBack(open: boolean) {
  const before = useRef<{ el: Element | null; page: string } | undefined>(undefined);
  // Read as the bar is first drawn, before its box takes the focus.
  if (open && !before.current)
    before.current = {
      el: document.activeElement,
      page: withoutPreview(),
    };
  // Before the next key can come: no letter falls between the bar and the note.
  useLayoutEffect(() => {
    const was = before.current;
    if (open || !was) return;
    before.current = undefined;
    if (document.activeElement !== document.body || withoutPreview() !== was.page) return;
    // Nothing had it, or, opened with the mouse, the bar's button: the note is what is being written.
    const nothing = !was.el || was.el === document.body || !!was.el.closest(".command-bar");
    const writing = nothing
      ? window.matchMedia("(hover: hover)").matches &&
        !!document.querySelector('.note-card .cm-content[contenteditable="true"]')
      : // Its words themselves, not a task's box or another control drawn among them.
        was.el === document.querySelector(".live-editor .cm-content") || !was.el?.isConnected;
    if (writing && focusEditor()) return;
    if (was.el instanceof HTMLElement && was.el.isConnected && was.el !== document.body)
      was.el.focus({ preventScroll: true });
  }, [open]);
}

/** The bar in the top bar; it opens over the screen. */
export function CommandBar({ version }: { version: number }) {
  const [open, setOpen] = useState(false);
  useFocusBack(open);
  // Watched from the page's start, so a search begun in the middle of a reading says it at once.
  useStillReading(version);
  // Opened ready for a paste, from Today's "Paste something": empty, saying what a paste does.
  const [forPaste, setForPaste] = useState(false);
  // Opened from the empty Captures tray's "Clip a web page": empty, asking for an address.
  const [forClip, setForClip] = useState(false);
  // Opened from "Ask about this" in the editor's selection bar: the question's start is written
  // in; nothing is asked until Ask is pressed.
  const [about, setAbout] = useState<{ text: string; from: string | undefined } | undefined>();
  // Opened from Settings' "Search your notes for …": the words written in.
  const [words, setWords] = useState<string | undefined>();
  useEffect(() => {
    const go = () => {
      setForPaste(true);
      setOpen(true);
    };
    const ask = (e: Event) => {
      const d = (e as CustomEvent<{ about: string; from?: string }>).detail;
      // Nothing left to quote once Markdown's marks are gone (only an image, say): the bar opens
      // with no chip (Claude review).
      setAbout(d.about ? { text: d.about, from: d.from } : undefined);
      setOpen(true);
    };
    const clip = () => {
      setForClip(true);
      setOpen(true);
    };
    const find = (e: Event) => {
      setWords((e as CustomEvent<{ words: string }>).detail.words);
      setOpen(true);
    };
    window.addEventListener("pompom-paste", go);
    window.addEventListener("pompom-ask", ask);
    window.addEventListener("pompom-search", find);
    window.addEventListener("pompom-clip", clip);
    return () => {
      window.removeEventListener("pompom-clip", clip);
      window.removeEventListener("pompom-paste", go);
      window.removeEventListener("pompom-ask", ask);
      window.removeEventListener("pompom-search", find);
    };
  }, []);
  return (
    <>
      <button
        type="button"
        className="command-bar"
        aria-label="Find or create a note, or ask anything"
        title="Find or create a note, or ask anything"
        onClick={() => setOpen(true)}
      >
        <Magnifier />
        <span className="command-bar-hint" aria-hidden="true">
          <span className="hint-long">Find or create a note, or ask anything</span>
          <span className="hint-short">Find, create or ask</span>
          <span className="hint-tiny">Search</span>
        </span>
        <kbd>{keysHere("Cmd K")}</kbd>
      </button>
      <OpenKey onOpen={() => setOpen(true)} />
      {open ? (
        <Panel
          version={version}
          forPaste={forPaste}
          forClip={forClip}
          {...(about ? { about } : {})}
          {...(words !== undefined ? { words } : {})}
          onClose={() => {
            setOpen(false);
            setForPaste(false);
            setForClip(false);
            setAbout(undefined);
            setWords(undefined);
            signal({ searching: false });
          }}
        />
      ) : null}
    </>
  );
}

/** "The day before" and "The day after", on Today or a day's page (7 December 2026): [ and ]
 * move a day only at rest, so these step a day from the bar while writing too. */
const DAY_STEPS: { by: -1 | 1; label: string; key: string; words: string[] }[] = [
  {
    by: -1,
    label: "The day before",
    key: "[",
    words: ["the day before", "day before", "previous day"],
  },
  { by: 1, label: "The day after", key: "]", words: ["the day after", "day after", "next day"] },
];

const SHOWS: { tab: Tab; label: string }[] = [
  { tab: "files", label: "Show files" },
  { tab: "at-hand", label: "Show Desk" },
  { tab: "contents", label: "Show contents" },
];

function OpenKey({ onOpen }: { onOpen: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      // Cmd-K on a Mac; there Ctrl-K cuts to the end of the line while writing (live/killRing.ts).
      const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? e.metaKey : e.ctrlKey;
      // Cmd-P too (18 October 2026): the bar is what P is for in an editor, and the browser's
      // print stays in the note's "…" menu.
      const letter = e.key.toLowerCase();
      if (mod && !e.altKey && (letter === "k" || (letter === "p" && !e.shiftKey))) {
        e.preventDefault();
        onOpen();
        return;
      }
      // Cmd-O, and on a Mac Cmd-Option-O, which Safari leaves to the page (openKey.ts): "Open a
      // file or folder…", macOS's own open panel (the browser's own Open File is no use in Pompom).
      // A key an editor's keymap already took is theirs.
      if (
        !e.defaultPrevented &&
        isOpenKey(e, /Mac|iPhone|iPad/.test(navigator.platform)) &&
        pieceKnown("opened-files")
      ) {
        e.preventDefault();
        void choosePanel();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onOpen]);
  return null;
}

function Panel({
  version,
  onClose,
  forPaste = false,
  forClip = false,
  about,
  words: asked,
}: {
  version: number;
  onClose: () => void;
  forPaste?: boolean;
  forClip?: boolean;
  about?: { text: string; from: string | undefined };
  /** Words to search for at once. */
  words?: string;
}) {
  const stillReading = useStillReading(version);
  // The Ask conversation shown when the bar last closed, back just as it was (11 November
  // 2026), when the bar is opened plainly: not for a paste, a clip, Ask about this or a search.
  const [restored] = useState(() =>
    asked === undefined && !about && !forPaste && !forClip ? keptAsk() : undefined,
  );
  // The words "Ask about this" quoted, shown as a chip; the box itself starts empty.
  const [quoted, setQuoted] = useState(about);
  const filingOn = usePiece("night-filing");
  const printOn = usePiece("graph-print");
  const relatedOn = usePiece("related-notes");
  const meaningOn = usePiece("search-meaning");
  // At hand replaces Recent notes while its piece is on (docs/at-hand-plan.md, section 7).
  const handOn = usePiece("at-hand");
  // The Graph has no Contents (29 November 2026), so the bar does not offer it there.
  const onGraphNow = useLeftFor((l) => l.graph);
  // Clip this page shows its page on the capture card, so it is offered while Captures is on too.
  const clipperPiece = usePiece("clipper");
  const capturePiece = usePiece("capture");
  const clipperOn = clipperPiece && capturePiece;
  // Opened by Clip a page (Today's button, the Captures tray): the bar waits for an address, as
  // Clip, until Esc takes it back to search (Desk's look at the shots, 30 November 2026).
  const [clipReady, setClipReady] = useState(forClip);
  // Any Markdown file: what is opened from outside the vault reopens from here (decision 2).
  const openedOn = usePiece("opened-files");
  const bridgeOn = usePiece("chatbot-bridge");
  // Add to … (docs/smart-table-plan.md, section 6): "Add to Renewals" finds the vault's tables.
  const tablesOn = usePiece("tables");
  const [addTables, setAddTables] = useState<{ q: string; tables: ListedTable[] }>();
  const [addActive, setAddActive] = useState(0);
  const [addingTo, setAddingTo] = useState<ListedTable>();
  const [rowAdded, setRowAdded] = useState<RowAdded & { problem?: string; undone?: boolean }>();
  const [undoing, setUndoing] = useState(false);
  const [grants, setGrants] = useState<OpenedGrantRow[]>([]);
  useEffect(() => {
    if (!openedOn) return;
    let live = true;
    call<{ grants: OpenedGrantRow[] }>("opened list", {}).then(
      (r) => live && setGrants(r.grants),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [openedOn]);
  /**
   * "Open a file or folder…": macOS's own panel; off a Mac, "Open a file…" and "Open a folder…",
   * since the systems' dialogs pick one kind. The bar closes, and a quiet line waits for it.
   */
  const openFile = (kind?: "file" | "folder") => {
    close();
    void choosePanel(kind && !onAMac() ? { kind } : {});
  };
  /** An address being fetched to clip: the waiting line shows in place of the results. */
  const [clipping, setClipping] = useState<string | undefined>();
  // The bar opens empty, so the recent notes show (5 November 2026: opening on the last search
  // hid them). The last search is offered as the first row instead, and Alt-Up still brings it.
  const [lastSearch] = useState(() =>
    asked !== undefined || about || forPaste || forClip ? undefined : earlier.read()[0],
  );
  const [query, setQuery] = useState(asked ?? restored?.query ?? "");
  // On this Mac: files and folders elsewhere found by name, asked only after a key typed in this
  // opening of the bar (a reopened bar shows its kept words but asks nothing), on a Mac.
  // Not while an input method is still composing: romanised pinyin is not the name (Claude review).
  const [typedHere, setTypedHere] = useState(false);
  const [composingText, setComposingText] = useState(false);
  const { answer: macFind, again: macFindAgain } = useOnThisMac(
    query,
    openedOn && onAMac() && typedHere && !composingText,
  );
  useEffect(() => signal({ searching: query.trim() !== "" }), [query]);
  /**
   * A row found On this Mac reached by the arrows: Down from the bar's last row enters the section,
   * Up from its first leaves it. Never the bar's own choice: a new answer or new words drop it.
   */
  const [macAt, setMacAt] = useState<number | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: new words or a new answer drop the place
  useEffect(() => setMacAt(undefined), [query, macFind]);
  const macRows = macFind?.rows ?? [];
  const macRow = macAt === undefined ? undefined : macRows[macAt];
  useEffect(() => {
    if (macAt !== undefined)
      panel.current?.querySelector(".bar-mac-row.active")?.scrollIntoView({ block: "nearest" });
  }, [macAt]);
  // The notes text search found; Close in meaning's rows join them below (`results`).
  const [textResults, setResults] = useState<SearchResult[]>([]);
  const [recent, setRecent] = useState<Recent[]>([]);
  const [active, setActive] = useState(0);
  const [insideAnswer, setInside] = useState<{
    q: string;
    path: string;
    /** The note's title as its row showed it when asked, for the column while the next is asked. */
    title: string;
    matches: Match[];
    total: number;
  }>();
  // The matches inside a note show beside the results only when there is room.
  const [wide, setWide] = useState(() => window.matchMedia("(min-width: 861px)").matches);
  useEffect(() => {
    const m = window.matchMedia("(min-width: 861px)");
    const on = () => setWide(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  /** Tab moved the keys into the matches inside the selected note. */
  const [inNote, setInNote] = useState<number | undefined>();
  const [pasted, setPasted] = useState<string | undefined>();
  // The title a pasted new note will have, shown and editable above New note: the local rule's
  // until it is changed, for the words pasted then.
  const [titleTyped, setTitleTyped] = useState<{ for: string; title: string } | undefined>();
  // Worked out once per paste, not on every render: a long paste takes milliseconds.
  const ruleTitle = useMemo(() => (pasted === undefined ? "" : titleFromText(pasted)), [pasted]);
  const pasteTitle = titleTyped && titleTyped.for === pasted ? titleTyped.title : ruleTitle;
  // While the title has the focus, Enter there makes the note: the key line says so.
  const [inTitle, setInTitle] = useState(false);
  const [notice, setNotice] = useState<string | undefined>();
  /** Put back, beside the bar's line, for an At hand row found in the Trash. */
  // Put back, shown only beside the words it was said with: any other notice leaves it behind.
  const [handPutBack, setHandPutBack] = useState<{ words: string; put: () => void } | undefined>();
  /** The note this tab showed when the bar opened: At hand leaves it out. */
  const openedAt = useRef(readingNow());
  const [phone, setPhone] = useState(() => window.matchMedia("(max-width: 600px)").matches);
  useEffect(() => {
    const m = window.matchMedia("(max-width: 600px)");
    const on = () => setPhone(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  // Where the box stands in the list of earlier searches: -1 for words of its own (or none).
  const [history, setHistory] = useState(-1);
  /** An answer asked for (step 16): shown in place of the results, with a tab back to them. */
  const [asking, setAsking] = useState<AskState | undefined>(
    restored ? { status: "done", answer: restored.answer } : undefined,
  );
  /**
   * Whether a model key is set, looked at each time the panel opens: without one, Ask says how to
   * add it and asks nothing of the server, rather than failing (agent users, K0006).
   */
  const provider = useRef<Promise<{ keySet: boolean; asks?: { name: string } }> | undefined>(
    undefined,
  );
  const askTicket = useRef(0);
  /** The Ask under way showed its answer as it was written (part L). */
  const draftShown = useRef(false);
  /** Stops an Ask on its way, so a question left behind is never sent later. */
  const askStop = useRef<AbortController | undefined>(undefined);
  const stopAsk = () => {
    askTicket.current++;
    askStop.current?.abort();
    askStop.current = undefined;
  };
  useEffect(() => () => askStop.current?.abort(), []);
  /** Whether a key is set, once known: the Ask row goes first only when it surely is. */
  const [keySet, setKeySet] = useState<boolean | undefined>();
  /** Whether provider status has answered at all, so a held Enter never waits on it for ever. */
  const [keyKnown, setKeyKnown] = useState(false);
  /** Who answers Ask, by the provider's name: said on the row before anything goes, and on each answer. */
  const [asksName, setAsksName] = useState("Claude");
  /** Whether this browser has been told where Ask's words go: once, until an Ask starts. */
  const [toldWhere, setToldWhere] = useState(askToldWhere);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on opening; stopAsk uses refs only
  useEffect(() => {
    provider.current = call<{ keySet: boolean; asks?: { name: string } }>("provider status", {});
    // Handled by Ask if it is chosen; opening the bar alone must not leave a rejection.
    provider.current.then(
      (s) => {
        setKeySet(s.keySet);
        setKeyKnown(true);
        if (s.asks?.name) setAsksName(s.asks.name);
      },
      () => setKeyKnown(true),
    );
    return () => {
      stopAsk();
    };
  }, []);
  const [tab, setTab] = useState<"answer" | "notes">(restored?.tab ?? "answer");
  const [askActive, setAskActive] = useState(0);
  /** Answer or Notes: the keys go back to the search box, as the follow-up box may have had them. */
  const toTab = (t: "answer" | "notes") => {
    setTab(t);
    input.current?.focus();
  };
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef(0);
  const q = query.trim();
  // A question's last word followed by a space is finished, as with its mark ("due " never
  // "duel", Codex round 3): the space goes to the search too.
  const searchQ = /\s$/u.test(query) && looksLikeQuestion(q) ? `${q} ` : q;
  // Ask about this, before the question is typed: the bar is Ask's, so no rows are offered; it
  // says what to do instead (12 November 2026: it looked like search).
  const aboutOnly = !!quoted && !q && !asking;
  // Clip, before an address: no notes listed, only what to do (it looked like search).
  const clipOnly = clipReady && clipperOn && !q && !clipping && !asking && !pasted && !quoted;
  // With the box empty, the rows are the last search (when there is one) and the recent notes.
  const lastRow = !q && lastSearch && !aboutOnly && !clipOnly ? 1 : 0;
  const hand = useAtHand(handOn, openedAt.current);
  const [handGone, setHandGone] = useState<Set<string>>(() => new Set());
  const handKey = (r: AtHandRow) => `${r.what}:${r.target}:${r.line ?? ""}:${r.title}`;
  // Six rows on a phone, eight elsewhere; a row found gone when chosen is taken out.
  const handRows =
    handOn && !aboutOnly && !clipOnly
      ? (hand?.rows ?? []).filter((r) => !handGone.has(handKey(r))).slice(0, phone ? 6 : 8)
      : [];
  const handAt = q || !handOn ? undefined : handRows[active - lastRow];
  const recentRows = aboutOnly || clipOnly ? [] : recent;
  const recentAt = q || handOn ? undefined : recentRows[active - lastRow];
  /** The note under the selection with the box empty: a recent note, or an At hand note row. */
  const emptyNote = recentAt?.path ?? (handAt?.what === "note" ? handAt.target : undefined);
  // Each choice of a row has its number: closing the bar, typing, moving to another page or
  // choosing again ends it, so a check that answers late never acts over what you did since.
  const handChoice = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the words changing ends a choice
  useEffect(() => {
    handChoice.current++;
  }, [q]);
  useEffect(() => {
    const end = () => {
      handChoice.current++;
    };
    window.addEventListener("hashchange", end);
    return () => {
      window.removeEventListener("hashchange", end);
      handChoice.current = Number.NaN;
    };
  }, []);
  const chooseHand = (r: AtHandRow, beside = false) => {
    const mine = ++handChoice.current;
    void openHandRow(
      r,
      {
        close,
        openNote,
        peek,
        say: (words, putBack) => {
          setNotice(words);
          setHandPutBack(putBack ? { words, put: putBack } : undefined);
        },
        drop: (x) => setHandGone((g) => new Set(g).add(handKey(x))),
        current: () => handChoice.current === mine,
        since: hand?.now,
      },
      beside,
    );
  };
  const lastChosen = lastRow === 1 && active === 0;
  /** The last search back in the box, where Alt-Up would have put it. */
  const putBackLast = () => {
    if (!lastSearch) return;
    setQuery(lastSearch);
    setHistory(0);
    input.current?.focus();
  };

  // `move` and a folder, with a note open: the folders to move it to, and Enter moves it there.
  const here = openNotePath(location.hash);
  const moveWords = here ? /^move(?:\s+(.*))?$/i.exec(q) : null;
  const moving = moveWords !== null;
  const folderData = useFolders(here, moving);
  const hereFolder = here?.includes("/") ? here.slice(0, here.lastIndexOf("/")) : "";
  const moveRows = moving ? folderRows(folderData, moveWords?.[1] ?? "", hereFolder) : [];
  const movePicks = pickable(moveRows);
  const [moveActive, setMoveActive] = useState(0);
  const [moveQuestion, setMoveQuestion] = useState<MoveQuestion>();
  const moveBusy = useRef(false);
  // "Show files" and "Show contents": the left column's two tabs, from the keyboard or the mouse.
  const lq = q.toLowerCase();
  const shows = SHOWS.filter(
    (w) =>
      lq.length >= 2 &&
      (w.tab !== "at-hand" || handOn) &&
      (w.tab !== "contents" || !onGraphNow) &&
      (w.label.toLowerCase().startsWith(lq) ||
        (lq.length >= 3 && w.label.slice(5).toLowerCase().startsWith(lq))),
  );
  const showing = shows.length > 0 && lq.startsWith("sh");
  // "Open a file or folder…", and the files and folders opened before whose names match.
  // Off a Mac, two rows, each offered while the words fit it; Enter takes the first.
  const openKinds: ("file" | "folder")[] = onAMac()
    ? "open a file or folder".startsWith(lq) || lq === "open file"
      ? ["file"]
      : []
    : [
        ...("open a file".startsWith(lq) || lq === "open file" ? (["file"] as const) : []),
        ...("open a folder".startsWith(lq) || lq === "open folder" ? (["folder"] as const) : []),
      ];
  const openOffered = openedOn && lq.length >= 3 && openKinds.length > 0;
  const openedMatches =
    openedOn && lq.length >= 2
      ? grants.filter((g) => g.name.toLowerCase().includes(lq)).slice(0, 5)
      : [];
  // "Suggest echoes" (24 November 2026, the card's own button), or "file my days" as before:
  // the Echoes card on Today, looking at once (night filing, on request).
  const filing =
    filingOn &&
    lq.length >= 2 &&
    ["suggest echoes", "echoes", "file my days"].some((w) => w.startsWith(lq));
  // "Print the graph": the Graph's Print this view, from the bar, on the Graph screen.
  const printOffered =
    printOn &&
    !filing &&
    lq.length >= 3 &&
    parseRoute(location.hash).screen === "graph" &&
    graphPrintable() &&
    ("print the graph".startsWith(lq) || "print this view".startsWith(lq));
  // "The day before" and "The day after", on Today or a day's page; Enter takes the first offered.
  // From six letters, so "next", "the" or "day" still find a note so called (Claude review).
  const daySteps =
    lq.length >= 6 && !filing && !printOffered && dayStepHref(location.hash, 1) !== undefined
      ? DAY_STEPS.filter((s) => s.words.some((w) => w.startsWith(lq)))
      : [];
  const dayStepOffered = daySteps.length > 0;
  const stepDay = (by: -1 | 1) => {
    const to = dayStepHref(location.hash, by);
    close();
    if (to) location.hash = to;
  };
  const printGraph = () => {
    close();
    window.dispatchEvent(new CustomEvent(GRAPH_PRINT));
  };
  // "Related notes: get the file": the rail's Get it, here too, so Not now never hides it for good.
  const getRelated =
    relatedOn &&
    !filing &&
    lq.length >= 3 &&
    ("related notes".startsWith(lq) || lq.startsWith("related"));
  const startRelated = () => {
    close();
    try {
      localStorage.removeItem("pompom.related.not-now");
    } catch {
      // Nothing kept.
    }
    void call("related get", {}).catch(() => {});
  };
  // "Search by meaning (suggested): get the file", typed, while the file is neither here nor coming: so a no, at
  // the install or with Not now, never hides it for good (search by meaning plan, section 3).
  const meaningTyped =
    meaningOn &&
    !filing &&
    !getRelated &&
    lq.length >= 3 &&
    ("search by meaning".startsWith(lq) || lq.startsWith("search by meaning"));
  /**
   * The file's state for the typed words: its size in MB while missing, undefined while here,
   * coming or unknown; `known` once the server has answered for this episode of typing.
   */
  const [meaningFile, setMeaningFile] = useState<{ known: boolean; missing?: number }>({
    known: false,
  });
  const meaningMissing = meaningFile.missing;
  const typedMissing = meaningTyped && meaningMissing !== undefined;
  const startMeaning = () => {
    setMeaningFile({ known: true });
    close();
    void call("meaning get", {}).catch(() => {});
  };
  // "Clip this page": one web address typed or pasted (Clip this page, preview additions section 2).
  const clipOffered = clipperOn && !clipping && isAddress(q);
  // The bar as Clip: waiting for an address, or one typed or pasted (the same state either way).
  // Not under a quoted chip (Ask's words), nor with a file found on this Mac chosen (Sonnet review).
  const clipAddress = clipOffered && !quoted && !macRow;
  const clipMode = clipOnly || clipAddress;
  const addWords = tablesOn ? addToWords(q) : undefined;
  useEffect(() => {
    if (addWords === undefined) return;
    let live = true;
    void call<{ tables: ListedTable[] }>("tables list", {
      ...(addWords ? { find: addWords } : {}),
      limit: 5,
    }).then(
      (r) => {
        if (!live) return;
        setAddTables({ q, tables: r.tables });
        setAddActive(0);
      },
      () => {
        if (live) setAddTables({ q, tables: [] });
      },
    );
    return () => {
      live = false;
    };
  }, [q, addWords]);
  const addOffered =
    addWords !== undefined && !addingTo && addTables?.q === q && addTables.tables.length > 0;
  const addRows = addOffered ? (addTables?.tables ?? []) : [];
  const startClip = () => setClipping(q.trim());
  /** Clip, before an address: Esc gives the bar back to search, the focus kept in its box. */
  const backToSearch = () => {
    setClipReady(false);
    input.current?.focus();
  };
  const fileDays = () => {
    close();
    // The filing card asked for on Today, in memory: Today drawn in place (docs/stale-page-plan.md, 2).
    if (location.hash !== "#/" && location.hash !== "") {
      moveInPlace("#/");
      location.hash = "#/";
    }
    requestFileDays();
  };
  // "Pin this note" and "Unpin this note" (docs/at-hand-tab-plan.md, section 2), over `pin add` and
  // `pin remove`, while a note is open; which one by the At hand tab's kept pins.
  const pinnedHere = here ? isPinnedNow(here) === true : false;
  const pinOffered =
    handOn &&
    !!here &&
    lq.length >= 3 &&
    (pinnedHere ? "unpin this note" : "pin this note").startsWith(lq);
  const pinHere = () => {
    if (!here) return;
    const path = here;
    close();
    if (pinnedHere)
      void unpinWithUndo(path).then((r) => pinShownNotice(path, false, r.problem, r.undo));
    else
      void addPin({
        path,
        kind: "note",
        title: path.replace(/^.*\//, "").replace(/\.md$/i, ""),
      }).then((problem) => pinShownNotice(path, true, problem));
  };
  const [showActive, setShowActive] = useState(0);
  const doShow = (tab: Tab) => {
    close();
    showTab(tab, true);
  };
  const moveTo = movePicks[Math.min(moveActive, movePicks.length - 1)]?.path;
  const moveThere = async (target: MoveTarget) => {
    if (!here || moveBusy.current) return;
    if (target.folder === hereFolder && target.name === undefined)
      return setNotice("This note is already there.");
    moveBusy.current = true;
    setMoveQuestion(undefined);
    try {
      const r = await moveNote(here, target, holdFor(here));
      if ("question" in r) setMoveQuestion(r.question);
      else {
        close();
        announceMoved(r.moved, r.release);
      }
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      moveBusy.current = false;
    }
  };

  useEffect(() => {
    // A conversation brought back has its follow-up box, which took the keys as before.
    if (!document.activeElement?.closest(".ask-follow")) {
      input.current?.focus();
      input.current?.select();
    }
    call<{ notes: Recent[] }>("notes", { limit: 8 }).then(
      (r) => setRecent(r.notes),
      () => {},
    );
  }, []);

  // Each edit of the box is a new generation (docs/ask-plan.md, "Bound to the exact text"): what
  // has arrived for it, whether the selection was chosen by the arrows or the pointer, and an Enter
  // pressed before the answers came. Nothing carries over to new text.
  const [arrived, setArrived] = useState<{
    search?: { q: string; ok: boolean };
    task?: { q: string; ok: boolean };
  }>({});
  /** The selection was moved by hand in this generation: arriving answers never move it. */
  const chosen = useRef(false);
  const [, setChosenDrawn] = useState(0);
  /** The Ask row chosen by hand. */
  const [askPicked, setAskPicked] = useState(false);
  /** The Copy for another AI row chosen by hand: the last row, never the bar's own choice. */
  const [copyPicked, setCopyPicked] = useState(false);
  /**
   * Keep as an answer (docs/chatbot-bridge-plan.md, 4.3): the chatbots shown under the Pasted
   * panel's button, and a short paste, which stays a search, remembered so its row can offer it.
   */
  const [answerFrom, setAnswerFrom] = useState(false);
  const [shortPaste, setShortPaste] = useState<string | undefined>();
  const firstChatbot = useRef<HTMLButtonElement>(null);
  const keepingAnswer = useRef(false);
  /** The result chosen by hand, by its note, so new results never leave it pointing elsewhere. */
  const chosenPath = useRef<string | undefined>(undefined);
  /** Enter pressed before both answers for the text arrived: carried out when they do. */
  const held = useRef<{ q: string; shift: boolean } | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new text is a new generation
  useEffect(() => {
    chosen.current = false;
    chosenPath.current = undefined;
    chosenSetting.current = undefined;
    setChosenDrawn((n) => n + 1);
    setAskPicked(false);
    setCopyPicked(false);
    held.current = undefined;
    // An emptied box starts again at its first row: the last search, or the newest note.
    if (!q) setActive(0);
  }, [q]);
  /** The setting chosen under the notes, by id, and the ids shown now. */
  const chosenSetting = useRef<string | undefined>(undefined);
  const settingIds = useRef<string[]>([]);
  /** Whether the pointer really moved, not just had rows drawn under it. */
  const pointerAt = useRef("");
  const pointerMoved = useRef(false);
  /** The pointer is on a row below Close in meaning, which then waits (section 3). */
  const [pointerBelow, setPointerBelow] = useState(false);
  /**
   * The row chosen was last chosen by the arrows, not by the pointer: a row below Close in meaning
   * chosen by the keys holds it back; one the pointer chose holds it only while the pointer is there.
   */
  const choiceByKeys = useRef(false);
  /** Where the focus was when the arrows last chose a row, until the next Tab (barKeys.ts). */
  const arrowsFrom = useRef<EventTarget | undefined>(undefined);
  const [, setPointerTook] = useState(0);
  const pointerInList = useRef("");
  /** The arrows or the pointer chose a row: the Ask row, or a result. */
  const choose = (ask: boolean, i?: number) => {
    setMacAt(undefined);
    chosen.current = true;
    setChosenDrawn((n) => n + 1);
    setAskPicked(ask);
    setCopyPicked(false);
    chosenPath.current = ask ? undefined : results[i ?? active]?.path;
    // A setting is chosen by its id, so a late answer or a list that grows never moves the choice.
    const at = (i ?? active) - results.length;
    chosenSetting.current = !ask && at >= 0 ? settingIds.current[at] : undefined;
    if (i !== undefined) setActive(i);
  };
  /** The arrows or the pointer chose the Copy for another AI row. */
  const chooseCopy = () => {
    setMacAt(undefined);
    chosen.current = true;
    setChosenDrawn((n) => n + 1);
    setAskPicked(false);
    setCopyPicked(true);
    chosenPath.current = undefined;
    chosenSetting.current = undefined;
  };

  // Which answer the rows on screen show, marked once React has put them in the page, for the
  // speed benches: a mark set before that would time less than what is seen.
  // With how many rows, so a bench knows whether a note is selected and its matches will be asked.
  const [drawn, setDrawn] = useState<{ ticket: number; rows: number }>();
  useLayoutEffect(() => {
    if (!drawn) return;
    document.body.dataset.searchRows = String(drawn.rows);
    document.body.dataset.searchDrawn = String(drawn.ticket);
  }, [drawn]);

  // Every keystroke asks, and so does a change to the vault; an older answer arriving late is dropped.
  // biome-ignore lint/correctness/useExhaustiveDependencies: ask again when the vault changes
  useEffect(() => {
    const ticket = ++latest.current;
    if (!q) {
      setResults([]);
      return;
    }
    // A keystroke replaced is cancelled, so the server does not search it on its main thread
    // (docs/ask-followups-plan.md, section 6); its answer was dropped here anyway.
    const stop = new AbortController();
    call<{ results: SearchResult[] }>(
      "search",
      { query: searchQ, limit: 12, pdfs: true, pictures: true },
      stop.signal,
    ).then(
      (r) => {
        if (ticket !== latest.current) return;
        setResults(r.results);
        // A row chosen by hand stays chosen; otherwise the first, or the note the words name.
        if (!chosen.current) {
          const named = r.results.findIndex((x) =>
            titleMatches(q, [x.title, ...(x.aliases ?? [])]),
          );
          setActive(Math.max(0, named));
          setInNote(undefined);
        } else {
          // The note chosen, where it is now; if it is gone, the nearest row still there. A row
          // close in meaning chosen stays chosen under the new text results (Claude's review).
          const at = r.results.findIndex((x) => x.path === chosenPath.current);
          const near = meaningRowsNow.current
            .filter((m) => !r.results.some((x) => x.path === m.path))
            .findIndex((m) => m.path === chosenPath.current);
          if (at < 0 && near >= 0) setActive(r.results.length + near);
          else if (at < 0) {
            // A setting chosen has no note: it is kept by its own id, below.
            const hadNote = chosenPath.current !== undefined;
            setActive((a) => Math.max(0, Math.min(r.results.length - 1, a)));
            setInNote(undefined);
            chosenPath.current = undefined;
            // A note chosen that has gone, with no text results left: the bar's own choice
            // again, so no row close in meaning becomes chosen by itself.
            if (hadNote && r.results.length === 0) chosen.current = false;
          } else setActive(at);
        }
        setArrived((a) => ({ ...a, search: { q, ok: true } }));
        setDrawn({ ticket, rows: r.results.length });
      },
      () => {
        if (ticket === latest.current) setArrived((a) => ({ ...a, search: { q, ok: false } }));
      },
    );
    return () => stop.abort();
  }, [q, searchQ, version]);

  // Words that name a day or time could be a task (step 18): the line it would add, shown in blue
  // and dashed under the box, added with Ctrl-T. The note you were on is kept as it was when the
  // preview was made.
  const [task, setTask] = useState<{
    day: string;
    time?: string;
    text: string;
    for: string;
    remind?: string;
  }>();
  // Words that are a day and nothing else ("jan 29", 明天): that day's daily note is offered first,
  // made under its own name if it is not there yet (22 October 2026).
  const [onlyDay, setOnlyDay] = useState<{ days: string[]; for: string }>();
  /** Which of the days offered is chosen: a weekday said on that weekday offers two, today first. */
  const [dayAt, setDayAt] = useState(0);
  /** The arrows went to the notes found, so Enter opens a note rather than the day. */
  const [pastDay, setPastDay] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new query offers the day first
  useEffect(() => {
    setPastDay(false);
    setDayAt(0);
  }, [q]);
  const taskTicket = useRef(0);
  useEffect(() => {
    const ticket = ++taskTicket.current;
    if (!q || asking || pasted) {
      setTask(undefined);
      setOnlyDay(undefined);
      return;
    }
    const t = setTimeout(() => {
      call<{
        found: boolean;
        day?: string;
        time?: string;
        text?: string;
        remind?: string;
        onlyDay?: string;
        alsoDay?: string;
      }>("task preview", {
        words: q,
      }).then(
        (r) => {
          if (ticket !== taskTicket.current) return;
          setOnlyDay(
            r.onlyDay
              ? { days: r.alsoDay ? [r.onlyDay, r.alsoDay] : [r.onlyDay], for: q }
              : undefined,
          );
          setTask(
            r.found && r.day && r.text
              ? {
                  day: r.day,
                  text: r.text,
                  for: q,
                  ...(r.time ? { time: r.time } : {}),
                  ...(r.remind ? { remind: r.remind } : {}),
                }
              : undefined,
          );
          setArrived((a) => ({ ...a, task: { q, ok: true } }));
        },
        // A failed preview counts as no day and no task.
        () => {
          if (ticket === taskTicket.current) setArrived((a) => ({ ...a, task: { q, ok: false } }));
        },
      );
    }, 150);
    return () => clearTimeout(t);
  }, [q, asking, pasted]);
  const from = useRef(taskFrom());
  const adding = useRef(false);
  // The task added is exactly the one previewed: its words, day and time as shown, never read again.
  const addTask = async () => {
    if (!task || task.for !== q || adding.current) return;
    adding.current = true;
    try {
      const r = await call<{ path: string; day: string; time?: string }>("task add", {
        words: task.text,
        on: task.day,
        ...(task.time ? { at: task.time } : {}),
        ...(task.remind ? { remind: task.remind } : {}),
        ...(from.current ? { from: from.current } : {}),
      });
      setNotice(undefined);
      setTask(undefined);
      setQuery("");
      setDone(`Added to ${r.path.replace(/\.md$/i, "")}${r.time ? ` at ${r.time}` : ""}.`);
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      adding.current = false;
    }
  };
  const [done, setDone] = useState<string | undefined>();

  // Close in meaning (docs/search-by-meaning-plan.md, section 3): under the text results, asked
  // once text search has answered these words. What it shows waits while the keys or the pointer
  // are on a row below it, so nothing moves under them (`holdMeaning`, set further down).
  const meaning = useMeaning(
    q,
    arrived.search?.q === q && arrived.search.ok ? textResults.map((r) => r.path) : undefined,
    version,
  );
  const holdMeaning = useRef(false);
  /** The rows close in meaning drawn now, for the search's answer to find a chosen one among. */
  const meaningRowsNow = useRef<SearchResult[]>([]);
  const [meaningDrawn, setMeaningDrawn] = useState<MeaningShown>();
  useEffect(() => {
    if (!holdMeaning.current && meaning.shown !== meaningDrawn) setMeaningDrawn(meaning.shown);
  });
  const meaningNow = meaningDrawn?.q === q ? meaningDrawn : undefined;
  // A note text search now finds too is shown once, with the text results.
  const meaningRows = useMemo(
    () => (meaningNow?.rows ?? []).filter((m) => !textResults.some((r) => r.path === m.path)),
    [meaningNow, textResults],
  );
  meaningRowsNow.current = meaningRows;
  // The file's state, asked afresh whenever the words are typed and whenever the section's own
  // offer or download comes or goes, so Get it there never leaves a stale typed row (Codex, step 8).
  const meaningShownState = meaningNow?.getting ? "getting" : meaningNow?.offer ? "offer" : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again as the section changes
  useEffect(() => {
    if (!meaningTyped) {
      setMeaningFile({ known: false });
      return;
    }
    let on = true;
    const ask = new AbortController();
    // A server slow to answer never holds Enter for long: after two seconds the file counts as
    // here, and Enter does what it would do without these words (Codex recheck).
    const late = setTimeout(() => {
      if (on) setMeaningFile((f) => (f.known ? f : { known: true }));
    }, 2000);
    call<{ model: string; size: number }>("meaning status", {}, ask.signal).then(
      (s) => {
        if (on)
          setMeaningFile({
            known: true,
            ...(s.model === "missing" || s.model === "damaged"
              ? { missing: Math.round(s.size / 1_000_000) }
              : {}),
          });
      },
      () => {
        if (on) setMeaningFile({ known: true });
      },
    );
    return () => {
      on = false;
      ask.abort();
      clearTimeout(late);
    };
  }, [meaningTyped, meaningShownState]);
  /**
   * The typed words are recognised and the file is missing: Enter gets it, whichever offer shows
   * (the typed row, or the section's own), unless the arrows or the pointer chose another row
   * (Codex, step 8, findings 2 and 3). While the file is coming, neither.
   */
  const meaningAction = typedMissing && !meaningNow?.getting;
  // The typed row only where the section's own offer is not showing: one offer at a time.
  const getMeaning = meaningAction && !meaningNow?.offer;
  /** The rows the keys go through: the notes text search found, then those close in meaning. */
  const results = useMemo(
    () => (meaningRows.length ? [...textResults, ...meaningRows] : textResults),
    [textResults, meaningRows],
  );
  // A row chosen by hand is followed by its note when a new meaning answer reorders the rows
  // (Codex review); text search's own answers do this in the search above. Before the paint, so
  // a reordered choice is never drawn on the wrong row for a frame (Stream A's report, 13
  // November 2026).
  // biome-ignore lint/correctness/useExhaustiveDependencies: followed when the rows change
  useLayoutEffect(() => {
    if (!chosen.current || chosenPath.current === undefined) return;
    const at = results.findIndex((r) => r.path === chosenPath.current);
    if (at >= 0) {
      if (at !== active) setActive(at);
      return;
    }
    // The note chosen has gone: the bar's own choice again, never the row now in its place
    // (Codex's recheck).
    chosen.current = false;
    chosenPath.current = undefined;
    setInNote(undefined);
    setActive(0);
  }, [results]);
  /**
   * A row close in meaning is never the bar's own choice, only the keys' or the pointer's; and
   * once the note chosen has gone from the rows, no row is drawn chosen in its place, even in the
   * render before the effect above lets the choice go (a ref, so letting go draws nothing again).
   */
  const choiceGone =
    chosen.current &&
    chosenPath.current !== undefined &&
    !results.some((r) => r.path === chosenPath.current);
  const rowChosen = (i: number) => i < textResults.length || (chosen.current && !choiceGone);

  // Every match inside the selected note, shown beside the results.
  const selected = rowChosen(active) ? results[active] : undefined;
  /** A PDF's page selected: it opens in the browser's viewer, with no matches inside to list. */
  const selectedPdf = selected?.kind === "pdf" ? selected : undefined;
  /** A picture's words selected: it opens where it is shown, with no matches inside to list. */
  const selectedPicture = selected?.kind === "picture" ? selected : undefined;
  const selectedPath = selectedPdf || selectedPicture ? undefined : selected?.path;
  // Asked only once the results for these words have come: until then the note selected is the one
  // chosen for the words before, and asking for it would queue beside the search that matters.
  const answered = arrived.search?.q === q && arrived.search.ok;
  // The matches inside a note, only for the words in the box and the note selected now: never an
  // earlier word's, nor the note selected before while the new one's answer is on its way.
  const inside =
    insideAnswer?.q === q && insideAnswer.path === selectedPath ? insideAnswer : undefined;
  // While the note now selected has its matches on the way, the last note's for these same words
  // stay in the column, under their own title and dimmed, so the column never empties and the
  // results beside it never reflow as the arrows move (12 November 2026). Never another
  // query's, and never under the new note's title.
  const insideWaiting =
    !inside && selectedPath !== undefined && insideAnswer?.q === q && insideAnswer.matches.length
      ? insideAnswer
      : undefined;
  /** Its name as the list beside says it: a daily note by its day. */
  const selectedTitle = selected ? (dayName(selected.path) ?? selected.title) : "";
  // Asked again when the vault changes too, so an edited note's matches and lines stay true.
  // biome-ignore lint/correctness/useExhaustiveDependencies: ask again when the vault changes
  useEffect(() => {
    if (!selectedPath || !q) {
      setInside(undefined);
      return;
    }
    if (!answered) return;
    let live = true;
    call<{ inside: { path: string; matches: Match[]; total: number } }>("search", {
      query: searchQ,
      inside: selectedPath,
      limit: 20,
    }).then(
      (r) => live && setInside({ ...r.inside, q, title: selectedTitle }),
      // A failed answer leaves no earlier note's matches waiting as if this one's were coming.
      () => live && setInside(undefined),
    );
    return () => {
      live = false;
    };
  }, [selectedPath, q, searchQ, answered, version]);
  // The column beside the results, brought back to its top when another note's matches arrive.
  const insideBox = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (inside?.path && insideBox.current) insideBox.current.scrollTop = 0;
  }, [inside?.path]);
  // Marked once the matches inside are in the page, for the speed benches.
  const insideDrawn = useRef(0);
  useLayoutEffect(() => {
    if (inside) document.body.dataset.insideDrawn = String(++insideDrawn.current);
  }, [inside]);

  // A click outside the panel closes it.
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      // The Copy for another AI sheet over the bar is the bar's own: a click in it leaves the bar.
      if (sheetOpen()) return;
      // Add to …'s values list and calendar stand over the bar but belong to its fields; a press
      // on something its own handler has already taken away (a value chosen) is not outside.
      const target = e.target as HTMLElement;
      if (!target.isConnected || target.closest?.(".tk-values, .tk-datepick")) return;
      if (panel.current && !panel.current.contains(e.target as Node)) close();
    };
    document.addEventListener("mousedown", down);
    return () => document.removeEventListener("mousedown", down);
  });
  // Escape closes it too when focus has left the panel, such as after a link in it was followed.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || sheetOpen()) return;
      if ((e.target as HTMLElement).closest?.(".tk-values, .tk-datepick")) return;
      if (panel.current && !panel.current.contains(e.target as Node)) close();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  });

  const close = () => {
    held.current = undefined;
    if (q) earlier.add(q);
    onClose();
  };
  /** Closed for a row found On this Mac: words typed for it are not kept (markdown-reader-plan). */
  const closeUnkept = () => {
    held.current = undefined;
    onClose();
  };
  /** A row found On this Mac, opened by the keys as by a click: the bar closes before the panel. */
  const openFound = (row: FoundRow, folder = false) => {
    closeUnkept();
    void choosePanel({ found: row.id, ...(folder && !row.folder ? { foundFolder: true } : {}) });
  };
  const openNote = (path: string, at?: string, hl?: string[], row?: string) => {
    close();
    location.hash = noteHref(path, at, hl, undefined, row);
  };
  /** A hit in a picture's words: in the note that shows it, at the picture, or the picture alone. */
  const openPicture = (r: SearchResult, hl: string[]) => {
    const href = pictureHitHref(r, hl);
    close();
    if (href) location.hash = href;
    else void openPictureAlone(r.path, hl);
  };
  /** The words a result matched, in its passage and the match chosen inside it, to mark. */
  const words = (...from: (Match | undefined)[]) => [
    ...new Set(from.flatMap((p) => (p ? hitWords(p) : []))),
  ];
  /** Read `path` beside the page open, a note or a day; an Ask citation's `words` lit there (part B). */
  const peek = (path: string, words?: string, at?: string, row?: string) => {
    const beside = previewHref(path, location.hash, false, { words, row });
    if (!beside) return openNote(path, at, undefined, row);
    close();
    location.hash = beside;
  };
  /** Ask for an answer from your notes: two model calls, only when asked for. */
  const startAsk = async () => {
    // Anything done now replaces an Enter still waiting.
    held.current = undefined;
    if (!q || pasted) return;
    void askAfresh(q, quoted);
  };
  /** A first question: a new thread, with nothing of any earlier one. */
  const askAfresh = async (question: string, about?: typeof quoted) => {
    stopAsk();
    // A new question replaces the conversation kept for the bar's next opening, so one left by
    // Escape before it cannot come back in its place (docs/ask-way-back-plan.md, section 1).
    forgetKeptAsk();
    // A new conversation opens at its top, never at the place the one before was scrolled to.
    threadScroll.current = 0;
    // An Ask has started: the line saying where its words go has done its work.
    if (!toldWhere) {
      setToldWhere(true);
      markAskToldWhere();
    }
    const ticket = askTicket.current;
    const stop = new AbortController();
    askStop.current = stop;
    setEarlierTurns([]);
    setClosed(undefined);
    setWithKnowledge(false);
    setFollowText("");
    setFollowNotice(undefined);
    setAsking({ status: "working", question });
    setTab("answer");
    setAskActive(0);
    const r = await askFor(
      question,
      provider.current ?? call("provider status", {}),
      () => ticket === askTicket.current,
      about,
      {
        signal: stop.signal,
        onProgress: progressFor(ticket),
      },
    );
    if (r && ticket === askTicket.current) setAsking(r);
  };
  /** The same question again, its quoted words with it: after a hold. */
  const askSameAgain = () => {
    if (asking?.status !== "failed") return;
    void askAfresh(asking.question, asking.quoted);
  };

  // Follow-ups (docs/ask-followups-plan.md, section 4.6): the thread reads top to bottom, newest
  // answer last; the box under it asks the next question in the same thread.
  const followUpsOn = usePiece("ask-followups");
  /** The thread's answers before the one shown last, oldest first. */
  const [earlierTurns, setEarlierTurns] = useState<AskAnswer[]>(restored?.earlier ?? []);
  /** The thread may not go on: why, and the words to start a public thread with. */
  const [closed, setClosed] = useState<{ message: string; copied?: true } | undefined>(
    restored?.closed,
  );
  const [followText, setFollowText] = useState(restored?.followText ?? "");
  /** Why the last follow-up got no answer, said by the box. */
  const [followNotice, setFollowNotice] = useState<string | undefined>();
  /** That follow-up was held by the check past Ask's wait: the box offers Ask again. */
  const [followHeld, setFollowHeld] = useState(false);
  /** "Also what the model knows": off at the start of every thread. */
  const [withKnowledge, setWithKnowledge] = useState(restored?.withKnowledge ?? false);
  const latestTurn = useRef<HTMLDivElement>(null);
  /** How far the conversation is scrolled, followed as it scrolls, to be kept when the bar closes. */
  const threadScroll = useRef(restored?.scrollTop ?? 0);
  const threadBox = useRef<HTMLDivElement>(null);
  // What is shown, each time it is drawn, so the bar's closing keeps the conversation it showed.
  const onScreen = useRef({ query, asking, earlierTurns, followText, withKnowledge, closed, tab });
  onScreen.current = { query, asking, earlierTurns, followText, withKnowledge, closed, tab };
  /** The conversation brought back on opening was found gone on the server. */
  const restoredGone = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on closing; restored never changes
  useEffect(
    () => () => {
      const s = onScreen.current;
      // Found gone, it is kept nowhere: shown last, or above a follow-up still being asked
      // (Codex, round 3).
      const shows = (a: AskAnswer | undefined) => !!a && a === restored?.answer;
      if (
        restoredGone.current &&
        (shows(s.asking?.status === "done" ? s.asking.answer : undefined) ||
          s.earlierTurns.some(shows))
      ) {
        forgetKeptAsk();
        return;
      }
      keepShowing({ ...s, earlier: s.earlierTurns, scrollTop: threadScroll.current });
    },
    [],
  );
  // Shown again only while the server still has the conversation as it was: one forgotten, run out
  // or carried on elsewhere starts the bar clean, saying nothing (Stream C's review).
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on opening
  useEffect(() => {
    if (!restored) return;
    let live = true;
    // Only the answer brought back is cleared, the very one: a question asked before the server
    // answered is not, nor a follow-up answered in the same thread meanwhile (Codex,
    // docs/ask-way-back-plan.md; 7 December 2026).
    // The answer itself, not the state around it: a follow-up that failed shows it again in a
    // new state, and it is still the one brought back (Codex, round 2).
    const stillRestored = () => {
      const a = onScreen.current.asking;
      return a?.status === "done" && a.answer === restored.answer;
    };
    const turns = restored.answer.turn;
    /** The conversation as kept for the next opening, if it is still the one found gone. */
    const forgetIfKept = () => {
      const k = keptAsk();
      if (k && k.answer.thread === restored.answer.thread && k.answer.turn === turns)
        forgetKeptAsk();
    };
    call<{ threads: { id: string; turns: number }[] }>("ask list", {}).then(
      (r) => {
        const t = r.threads.find((x) => x.id === restored.answer.thread);
        if (t && (turns === undefined || t.turns === turns)) return;
        // Gone: never shown again, even when the bar closed before the server answered, nor kept
        // again as the bar closes on it.
        restoredGone.current = true;
        forgetIfKept();
        if (live && stillRestored()) newQuestion(false);
      },
      () => live && stillRestored() && newQuestion(false),
    );
    return () => {
      live = false;
    };
  }, []);
  // The place it was scrolled to, as the bar opens on it again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on opening
  useLayoutEffect(() => {
    if (restored && threadBox.current) threadBox.current.scrollTop = restored.scrollTop;
  }, []);
  /** New question: the conversation shown goes, and the box is empty for a first question. */
  const newQuestion = (focus = true) => {
    stopAsk();
    forgetKeptAsk();
    setAsking(undefined);
    setEarlierTurns([]);
    setClosed(undefined);
    setFollowText("");
    setFollowNotice(undefined);
    setFollowHeld(false);
    setWithKnowledge(false);
    setQuoted(undefined);
    setQuery("");
    setTab("answer");
    threadScroll.current = 0;
    if (focus) input.current?.focus();
  };
  /** The thread a follow-up goes to: the answer shown's, or, while one is asked, the one before. */
  const followThread =
    asking?.status === "done"
      ? asking.answer.thread
      : asking?.status === "working"
        ? earlierTurns.at(-1)?.thread
        : undefined;
  const shownThread = asking ? earlierTurns : [];
  /** What Ask has done so far, shown while it works, for as long as it is this Ask (part L). */
  const progressFor = (ticket: number) => {
    draftShown.current = false;
    return (p: AskProgress) => {
      if (ticket !== askTicket.current) return;
      if (p.kind === "draft") draftShown.current = true;
      setAsking((a) =>
        a?.status !== "working"
          ? a
          : p.kind === "found"
            ? { ...a, found: { notes: p.notes, titles: p.titles } }
            : { ...a, draft: p.segments },
      );
    };
  };
  const askFollowUp = async () => {
    const question = followText.trim();
    if (asking?.status !== "done" || !asking.answer.thread || !question || closed) return;
    const before = asking.answer;
    stopAsk();
    const ticket = askTicket.current;
    const stop = new AbortController();
    askStop.current = stop;
    setFollowNotice(undefined);
    setFollowHeld(false);
    setEarlierTurns((t) => [...t, before]);
    setAsking({ status: "working", question });
    setAskActive(0);
    const r = await askFor(
      question,
      provider.current ?? call("provider status", {}),
      () => ticket === askTicket.current,
      undefined,
      {
        follow: before.thread as string,
        withModelKnowledge: withKnowledge,
        signal: stop.signal,
        onProgress: progressFor(ticket),
      },
    );
    if (!r || ticket !== askTicket.current) return;
    if (r.status === "failed") {
      // The conversation brought back was found gone meanwhile: it is not shown again; the words
      // asked go to the search box, to be asked afresh (Codex, round 3).
      if (restoredGone.current && before === restored?.answer) {
        newQuestion(false);
        setQuery(question);
        input.current?.focus();
        return;
      }
      // No answer: the last one stays, the words stay in the box, and the reason is said there; a
      // thread that may not go on says so at the top, with Ask again without private notes.
      setEarlierTurns((t) => t.slice(0, -1));
      setAsking({ status: "done", answer: before });
      if (r.closed) {
        setClosed({ message: r.message, ...(r.closed === "copied" ? { copied: true } : {}) });
        // The box goes: the keys go back to the search box, so Escape still goes back.
        input.current?.focus();
      } else {
        setFollowNotice(r.message);
        setFollowHeld(r.held === true);
      }
      return;
    }
    setFollowText("");
    setAsking(r);
  };
  /** Ask again without private notes: a new one from the follow-up's words as edited, inheriting nothing. */
  const startPublic = () => {
    const question = followText.trim() || q;
    if (!question) return;
    setQuery(question);
    // Inheriting nothing: not the quoted words either.
    setQuoted(undefined);
    void askAfresh(question);
    input.current?.focus();
  };
  // A new answer in a thread is scrolled to its start.
  const latestDone = asking?.status === "done" ? asking.answer : undefined;
  // Not the answer brought back as the bar opens again: that keeps the place it had.
  const firstShown = useRef(restored?.answer);
  useEffect(() => {
    if (latestDone === firstShown.current) return;
    firstShown.current = undefined;
    // An answer read as it was written stays where the user is reading (rule 15, part L).
    const grew = draftShown.current;
    draftShown.current = false;
    if (latestDone && earlierTurns.length && !grew)
      latestTurn.current?.scrollIntoView({ block: "start" });
  }, [latestDone, earlierTurns.length]);
  // A PDF's page opens in a new tab at its page, and the answer stays (it has no peek): never as a
  // note (docs/capture-step4-1b-plan.md, section 8).
  const openSource = (s: AskSource, cells?: CitedCell[]) => {
    if (s.kind === "pdf") return void openPdfAt(s.path, s.page);
    const { path, at, row } = sourceAt(s, cells);
    openNote(path, at, undefined, row);
  };
  const peekSource = (s: AskSource, words?: string, cells?: CitedCell[]) => {
    if (s.kind === "pdf") return void openPdfAt(s.path, s.page);
    const { path, at, row } = sourceAt(s, cells);
    peek(path, words, at, row);
  };
  const askSources = asking?.status === "done" && asking.answer.found ? asking.answer.sources : [];
  /** The words the answer's first citation of source `n` rests on, to light in its peek. */
  const citedWords = (n: number) =>
    asking?.status === "done" ? citedWordsOf(asking.answer.segments, n) : undefined;
  /** The cells of a table's row that citation rests on, to light where it opens. */
  const citedCells = (n: number) =>
    asking?.status === "done" ? citedCellsOf(asking.answer.segments, n) : undefined;
  const create = async () => {
    held.current = undefined;
    if (!q) return;
    // A note of that name already there, whatever its capitals: open it, as Obsidian does.
    const key = (p: string) => p.normalize("NFC").toLowerCase();
    const there = textResults.find(
      (r) => r.kind !== "pdf" && key(r.path) === key(`${q.trim()}.md`),
    );
    if (there) return openNote(there.path);
    try {
      // A path such as Projects/Gripper/Kick-off makes the note in that folder, and the folder.
      const typed = q.trim().replace(/^\/+|\/+$/g, "");
      const cut = typed.lastIndexOf("/");
      const r = await call<{ path: string }>("note new", {
        name: cut < 0 ? typed : typed.slice(cut + 1),
        folder: cut < 0 ? "" : typed.slice(0, cut),
      });
      // Made to be written in: it opens with the cursor in it, and the letters typed meanwhile.
      typeInto(r.path, panel.current);
      writeIn(r.path);
      openNote(r.path);
    } catch (e) {
      // There after all, and the search had not said so yet: open it, as above.
      if (e instanceof CommandFailed && e.code === "conflict" && e.data.path)
        return openNote(e.data.path);
      setNotice((e as Error).message);
    }
  };
  /**
   * Pasted words as a note of their own (2 November 2026), named by the title shown above New
   * note, as it was left (3 November): the local rule's, or the one typed there.
   */
  const pastedNote = async () => {
    if (!pasted) return;
    const name = typedName(pasteTitle) || titleFromText(pasted);
    try {
      // A name taken: the next free one, as " 2", " 3" and on.
      for (let n = 1; ; n++) {
        try {
          const r = await call<{ path: string }>("note new", {
            name: n === 1 ? name : `${name} ${n}`,
            text: pasted,
          });
          setPasted(undefined);
          close();
          typeInto(r.path, panel.current);
          writeIn(r.path);
          openNote(r.path);
          return;
        } catch (e) {
          if (!(e instanceof CommandFailed) || !/already a note/.test(e.message) || n >= 20)
            throw e;
        }
      }
    } catch (e) {
      setNotice((e as Error).message);
    }
  };
  /**
   * The paste kept as an answer from a chatbot: a capture, outside words, saying which one; its
   * card opens, where it is saved as a note of its own (docs/chatbot-bridge-plan.md, 4.3).
   */
  const keepAnswer = async (said: Said) => {
    // Once: a second press while the first is sent makes no second capture.
    if (!pasted || keepingAnswer.current) return;
    keepingAnswer.current = true;
    try {
      const r = await call<{ id: string }>("capture submit", { kind: "text", text: pasted, said });
      setPasted(undefined);
      setAnswerFrom(false);
      closeUnkept();
      window.dispatchEvent(new CustomEvent("pompom-captures"));
      window.dispatchEvent(new CustomEvent("pompom-capture-open", { detail: r.id }));
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      keepingAnswer.current = false;
    }
  };
  /** A short paste's row: the Pasted panel for it, with the chatbots shown. */
  const answerRowShown =
    bridgeOn &&
    !pasted &&
    !asking &&
    shortPaste !== undefined &&
    shortPaste.trim() !== "" &&
    q.trim() === shortPaste.trim();
  const keep = async () => {
    if (!pasted) return;
    try {
      await call("daily append", { text: pasted });
      setPasted(undefined);
      close();
      location.hash = "#/";
    } catch (e) {
      setNotice((e as Error).message);
    }
  };

  // A weekday alone keeps its day ahead (and today's, 22 and 26 October 2026) as a card; the
  // daily notes search found on those weekdays come first among the results below it.
  const daysOffered = onlyDay && onlyDay.for === q && !asking && !pasted ? onlyDay.days : [];
  const dayOffered = daysOffered[dayAt] ?? daysOffered[0];
  const dayFirst = dayOffered !== undefined && !pastDay;
  const goToDay = (day: string) => {
    close();
    location.hash = `#/day/${day}`;
  };

  // The Ask row (docs/ask-plan.md, section 3): in the list once anything is typed, last; first and
  // selected when the words look like a question, no note is named by them, a key is set, nothing
  // higher in the order wants the top (Move and Show, a title, a day, the bar's own Do rows), and
  // both answers for this exact text have arrived and worked.
  const ready = q !== "" && keyKnown && arrived.search?.q === q && arrived.task?.q === q;
  const answersOk = ready && arrived.search?.ok === true && arrived.task?.ok === true;
  const askRow = q !== "" && !pasted && !moving && !clipping && !asking;
  const named = textResults.some((r) => titleMatches(q, [r.title, ...(r.aliases ?? [])]));
  const higher =
    showing ||
    addOffered ||
    filing ||
    printOffered ||
    dayStepOffered ||
    openOffered ||
    getRelated ||
    getMeaning ||
    clipOffered ||
    dayOffered !== undefined;
  // The quoted words of Ask about this make whatever is typed a question; the chip alone is not.
  const askFirst =
    askRow &&
    answersOk &&
    keySet === true &&
    !higher &&
    (quoted ? true : looksLikeQuestion(q) && !named);
  const askSelected = askRow && (chosen.current ? askPicked : askFirst);
  // Copy for another AI (docs/chatbot-bridge-plan.md, 4.1): what the notes say about the words
  // typed, labelled, to paste into another chatbot. Last in the list, after Ask.
  const copyRow = askRow && bridgeOn && q.trim() !== "";
  const copySelected = copyRow && chosen.current && copyPicked;
  /** A row outside the notes found is chosen: Ask or Copy for another AI. */
  const offResults = askSelected || copySelected;
  // The column beside the results is decided by the words, not by the row selected: it shows
  // while any note is among the results, so moving through them, or onto Ask, never changes the
  // results' width (12 November 2026: the screen jumped).
  const columnOn = q !== "" && results.some((r) => r.kind !== "pdf" && r.kind !== "picture");
  const startCopy = () =>
    openHandover({ topic: q.trim().slice(0, 500) }, input.current ?? undefined);
  // Settings under the notes (docs/settings-plan.md, section 4), reached by the arrows or the
  // pointer only, so Enter on what the bar chose by itself never changes a setting.
  const settingHits = useBarSettings(moving || pasted || asking ? "" : q);
  settingIds.current = settingHits.map((e) => e.id);
  const settingIndex = chosenSetting.current
    ? settingHits.findIndex((e) => e.id === chosenSetting.current)
    : -1;
  const settingAt =
    q && chosen.current && !offResults && !dayFirst && settingIndex >= 0 ? settingIndex : undefined;
  const settingChosen = settingAt !== undefined ? settingHits[settingAt] : undefined;
  // The keys on a row below Close in meaning (a setting, Ask or Copy at the end, On this Mac), or
  // the pointer on one.
  holdMeaning.current =
    (choiceByKeys.current &&
      (settingAt !== undefined ||
        (askSelected && !askFirst) ||
        copySelected ||
        (q !== "" && macAt !== undefined))) ||
    pointerBelow;
  // The choice kept where its setting is now; gone, the bar chooses afresh.
  // Where it is now is asked when this runs, not when it was drawn: a Down pressed between an
  // answer's drawing and this would else be let go at once, and no row stay chosen.
  useEffect(() => {
    if (!chosenSetting.current) return;
    const at = settingIds.current.indexOf(chosenSetting.current);
    if (at < 0) chosenSetting.current = undefined;
    else if (active !== results.length + at) setActive(results.length + at);
  });
  const [flipped, setFlipped] = useState<(Flipped & { id: string }) | undefined>();
  // What was flipped is said until the words change.
  // biome-ignore lint/correctness/useExhaustiveDependencies: cleared on each change of the words
  useEffect(() => setFlipped(undefined), [q]);
  const flip = async (e: (typeof settingHits)[number]) => {
    const r = await flipSetting(e).catch(() => undefined);
    if (r) setFlipped({ ...r, id: e.id });
  };
  const toSetting = (e: (typeof settingHits)[number]) => {
    close();
    openSetting(e);
  };

  /** Enter, or Shift-Enter, on what is selected now, with every answer for the text in. */
  const enterNow = (shift: boolean) => {
    const matches = inside?.matches ?? [];
    if (!q) {
      if (lastChosen) return putBackLast();
      if (handAt) return chooseHand(handAt, shift);
      if (recentAt) (shift ? peek : openNote)(recentAt.path);
      return;
    }
    if (meaningAction && !chosen.current && !shift) return startMeaning();
    if (dayFirst && !shift) return goToDay(dayOffered);
    if (copySelected) return startCopy();
    if (askSelected) return void startAsk();
    if (settingChosen)
      return settingChosen.flip ? void flip(settingChosen) : toSetting(settingChosen);
    // A row chosen by hand that has gone meanwhile: Enter does nothing, never makes a note in its
    // place (Claude's review).
    if (!selected) {
      // `move Work` meant for a note still opening, or just opened with this Enter held for the
      // answers: never a note of that name. Its folders show once it is open, and Enter moves it.
      if (moving) return;
      if (/^move\s+\S/i.test(q) && noteStillOpening(location.hash))
        return setNotice("The note is still opening. Press Enter again once it shows.");
      return choiceGone ? undefined : void create();
    }
    if (selectedPdf) {
      close();
      return void openPdfAt(selectedPdf.path, selectedPdf.page);
    }
    if (selectedPicture) return openPicture(selectedPicture, words(selectedPicture.passage));
    if (shift) return peek(selected.path);
    const m = inNote !== undefined ? matches[inNote] : undefined;
    if (!m && selected.picture) return openPicture(selected, words(selected.passage));
    openNote(selected.path, atLine((m ?? selected.passage).line), words(selected.passage, m));
  };
  // An Enter held for this text is carried out once its answers are in, on what is then selected.
  useEffect(() => {
    const h = held.current;
    if (!h || h.q !== q || !ready || (meaningTyped && !meaningFile.known && !chosen.current))
      return;
    held.current = undefined;
    enterNow(h.shift);
  });

  /**
   * The head's button Enter presses now, filled like Save as a note; the others outlined. It follows
   * Enter as the words and the choice change (24 November 2026), so it takes Enter's own path
   * through `onKey` and `enterNow`, in their order: an offer or a list that takes Enter first
   * leaves both buttons outlined. While the answers for the words are still coming, Enter waits and
   * what it will do is not yet known (a title may name a note), so both buttons are outlined: the
   * fill never shows one button while Enter is about to do something else (Codex rounds 2 and 3).
   * The fill eases in and out (styles.css), so typing does not make it flash.
   */
  const enterRoute = (): "ask" | "new" | undefined => {
    if (!q || pasted || aboutOnly) return undefined;
    if (macRow && macAt !== undefined) return undefined;
    if (asking && tab === "answer") return undefined;
    if (addOffered && !showing) return undefined;
    if (showing || pinOffered || getRelated) return undefined;
    if (meaningAction && !chosen.current) return undefined;
    if (meaningTyped && !meaningFile.known && !chosen.current) return undefined;
    if (
      clipping ||
      clipOffered ||
      openOffered ||
      filing ||
      printOffered ||
      dayStepOffered ||
      moving
    )
      return undefined;
    if (!ready) return undefined;
    if (dayFirst || copySelected) return undefined;
    if (askSelected) return "ask";
    return settingChosen || selected || choiceGone ? undefined : "new";
  };
  const enterPresses = enterRoute();

  // The keys, shown only when they would do something now, each also a button. Shift-Enter opens
  // a result beside the note being read, so it shows only while a note is open; Tab shows only when
  // the selected note has matches inside it to list, and the list has room to show.
  const reading = readingNow();
  const { screen } = parseRoute(location.hash);
  const besideWhat =
    screen === "note" ? "note" : screen === "home" || screen === "day" ? "day" : undefined;
  const insideCount = inside?.path === selected?.path ? (inside?.matches.length ?? 0) : 0;
  const keys: { keys: string; label: string; act?: () => void; tab?: boolean }[] = moving
    ? [
        ...(moveTo !== undefined && !moveQuestion
          ? [
              {
                keys: "Enter",
                label: `move this note to ${folderLabel(moveTo)}`,
                act: () => void moveThere({ folder: moveTo }),
              },
            ]
          : []),
        { keys: "Esc", label: "close", act: () => close() },
      ]
    : pasted
      ? [
          inTitle
            ? { keys: "Enter", label: "new note with this title", act: () => void pastedNote() }
            : { keys: "Enter", label: "add to today's note", act: () => void keep() },
          { keys: "Cmd-Enter", label: "new note", act: () => void pastedNote() },
          answerFrom
            ? {
                keys: "Esc",
                label: "close the list",
                act: () => {
                  setAnswerFrom(false);
                  document.querySelector<HTMLButtonElement>(".bar-answer-toggle")?.focus();
                },
              }
            : {
                keys: "Esc",
                label: "back",
                act: () => {
                  setPasted(undefined);
                  setInTitle(false);
                  input.current?.focus();
                },
              },
        ]
      : aboutOnly
        ? [{ keys: "Esc", label: "close", act: () => close() }]
        : clipOnly
          ? [{ keys: "Esc", label: "back to search", act: () => backToSearch() }]
          : asking
            ? [
                { keys: "Enter", label: followText.trim() ? "ask the follow-up" : "open a source" },
                ...(besideWhat
                  ? [{ keys: "Shift-Enter", label: `preview beside this ${besideWhat}` }]
                  : []),
                {
                  keys: "Esc",
                  // The answer goes, and the box's words are searched again (7 December 2026;
                  // Escape keeping the answer comes in 0.1.1, docs/ask-way-back-plan.md).
                  label: "new search",
                  act: () => {
                    stopAsk();
                    setAsking(undefined);
                  },
                },
              ]
            : macRow
              ? [
                  {
                    keys: "Enter",
                    label: macRow.folder ? "open the folder" : "open",
                    act: () => openFound(macRow),
                  },
                  ...(macRow.folder
                    ? []
                    : [
                        {
                          keys: "Shift-Enter",
                          label: "open the folder holding it",
                          act: () => openFound(macRow, true),
                        },
                      ]),
                  { keys: "Esc", label: "close", act: () => close() },
                ]
              : [
                  {
                    keys: "Enter",
                    label: clipOffered
                      ? "clip this page"
                      : lastChosen
                        ? "search again"
                        : copySelected
                          ? "copy for another AI"
                          : askSelected
                            ? "Ask Pompom"
                            : settingChosen
                              ? settingChosen.flip
                                ? "switch it"
                                : "open in Settings"
                              : // Enter makes the note now (enterRoute, which the filled button and the
                                // empty line follow too): never "open" with nothing to open (shots,
                                // 27 November 2026); while answers are coming or an offer takes Enter,
                                // what it will do is not yet "new note" (Claude's review).
                                enterPresses === "new"
                                ? "new note"
                                : "open",
                  },
                  ...(besideWhat &&
                  !offResults &&
                  !(q && (selectedPdf || selectedPicture)) &&
                  (q ? selected : emptyNote) &&
                  previewHref((q ? selected?.path : emptyNote) as string)
                    ? [
                        {
                          keys: "Shift-Enter",
                          label: `preview beside this ${besideWhat}`,
                          act: () =>
                            handAt && !q
                              ? chooseHand(handAt, true)
                              : peek((q ? selected?.path : recentAt?.path) as string),
                        },
                      ]
                    : []),
                  ...(q && insideCount && wide && !offResults
                    ? [
                        inNote === undefined
                          ? {
                              keys: "Tab",
                              // What Tab does, in plain words (24 November 2026: "matches in this
                              // note" needed a guide).
                              label: `show ${insideCount === 1 ? "the one place" : `${insideCount} places`} in this note`,
                              act: () => setInNote(0),
                              tab: true,
                            }
                          : {
                              keys: "Tab",
                              label: "back to results",
                              act: () => setInNote(undefined),
                              tab: true,
                            },
                      ]
                    : // Held in its place, quiet, while the column shows and Tab has nothing to list,
                      // so the keys after it never move along the line.
                      columnOn && wide
                      ? [{ keys: "Tab", label: "show the places in this note", tab: true }]
                      : []),
                  ...(q
                    ? [
                        // Said once: with Ask's row chosen, Enter already says it (14 November 2026).
                        ...(askSelected
                          ? []
                          : [
                              {
                                keys: "Shift-Cmd-Enter",
                                label: "Ask Pompom",
                                act: () => void startAsk(),
                              },
                            ]),
                        {
                          keys: "Cmd-Enter",
                          label: q.includes("/")
                            ? `new note in ${q
                                .trim()
                                .replace(/^\/+|\/+$/g, "")
                                .split("/")
                                .slice(0, -1)
                                .join("/")}`
                            : "new note",
                          act: () => void create(),
                        },
                      ]
                    : []),
                  ...(task && addTaskKeyShown()
                    ? [{ keys: "Ctrl-T", label: "add task", act: () => void addTask() }]
                    : []),
                  // Not beside the Last search row chosen, where Enter already does the same.
                  ...(!lastChosen && earlier.read().length > (history < 0 ? 0 : history + 1)
                    ? [{ keys: "Alt-Up", label: "earlier search", act: () => stepEarlier(1) }]
                    : []),
                ];

  /** Through earlier searches: back with Alt-Up, forward with Alt-Down. */
  function stepEarlier(by: 1 | -1) {
    const all = earlier.read();
    const next = Math.max(-1, Math.min(all.length - 1, history + by));
    setHistory(next);
    setQuery(next < 0 ? "" : (all[next] as string));
  }

  // An agent's offer, so blue and dashed; an option of the list like the results.
  const askRowEl = (
    <button
      type="button"
      className={`bar-result bar-ask-row${askSelected ? " active" : ""}`}
      role="option"
      aria-selected={askSelected}
      aria-label={`Ask Pompom: ${q}, ${asksName} answers from your notes, leaving private ones out${toldWhere ? "" : `. ${whereAskGoes(asksName)}`}`}
      data-first={askFirst ? "" : undefined}
      onMouseMove={() => {
        if (pointerMoved.current) setMacAt(undefined);
        if (!pointerMoved.current || askSelected) return;
        setPastDay(true);
        choose(true);
      }}
      // The search box keeps the focus, so typing carries on.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => void startAsk()}
    >
      <span className="bar-ask-words">
        <span className="bar-ask-text">
          Ask Pompom: <Quoted text={q} />
        </span>
        {/* Once in this browser, until an Ask starts: where the words go, before they go. After
            that, a shorter line while the row is chosen, so who answers is always in view before
            anything is sent (29 November 2026: Ask Pompom). */}
        {!toldWhere ? (
          <span className="bar-ask-where">{whereAskGoes(asksName)}</span>
        ) : askSelected ? (
          <span className="bar-ask-where">{whoAnswers(asksName)}</span>
        ) : null}
      </span>
      {/* Its key only when it is selected; otherwise the keys under the box say Shift-Cmd-Enter. */}
      {askSelected && !(macRow && q) ? <kbd>Enter</kbd> : null}
    </button>
  );

  // Pompom's own action, no model: in ink, like the notes found.
  const copyRowEl = (
    <button
      type="button"
      className={`bar-result bar-copy-row${copySelected ? " active" : ""}`}
      role="option"
      aria-selected={copySelected}
      aria-label={`Copy for another AI: what your notes say about ${q}`}
      onMouseMove={() => {
        if (pointerMoved.current) setMacAt(undefined);
        if (!pointerMoved.current || copySelected) return;
        setPastDay(true);
        chooseCopy();
      }}
      // The search box keeps the focus, and has it again when the sheet closes.
      onMouseDown={(e) => e.preventDefault()}
      onClick={startCopy}
    >
      <span className="bar-copy-text">
        Copy for another AI: <Quoted text={q} />
      </span>
      {copySelected && !(macRow && q) ? <kbd>Enter</kbd> : null}
    </button>
  );

  const onKey = (e: React.KeyboardEvent) => {
    // 229: Safari's Enter that ends an input method's word comes after the word, not composing.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    // The fields of Add to … have keys of their own (Tab, Enter, Escape: live/tableNewRow.ts).
    if ((e.target as HTMLElement).closest?.("[data-own-keys]")) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      choiceByKeys.current = true;
      arrowsFrom.current = e.target;
    } else if (e.key === "Tab") arrowsFrom.current = undefined;
    // Enter or Space on a settings row's own button (Undo, Open in Settings), or on a row found On
    // this Mac reached by Tab, presses that button, never the chosen row's action (Codex review).
    const on = e.target as HTMLElement;
    if (
      (e.key === "Enter" || e.key === " ") &&
      on.tagName === "BUTTON" &&
      on.closest(
        ".bar-setting-said, .bar-setting, .bar-mac, .bar-answer-row, .bar-meaning-note, .bar-done",
      )
    )
      return;
    // Enter on a button or link reached by Tab outside the box (Put back on the bar's line, the
    // quiet line's Settings) does what that control does (Codex's recheck, 6 November 2026).
    if (
      e.key === "Enter" &&
      (on.tagName === "A" || on.tagName === "BUTTON") &&
      on.closest(".bar-notice, .bar-hand-quiet")
    )
      return;
    // The same for every other control reached by Tab: never the bar's own action, which could send
    // the question while the focus is on the x that takes the quoted words away.
    if (enterIsControls(e, on, arrowsFrom.current)) return;
    const matches = inside?.matches ?? [];
    if (e.key === "Enter" && e.shiftKey && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void startAsk();
      return;
    }
    if (e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "t" && task) {
      e.preventDefault();
      void addTask();
      return;
    }
    // In On this Mac the arrows and Enter are its own, before any offer or the day above takes
    // them (Claude review): Down to its last row and no further, Up out of it from its first, Tab
    // leaves it for the bar's own keys.
    if (macRow && macAt !== undefined && q && !(asking && tab === "answer")) {
      const plain = !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey;
      if ((e.key === "ArrowDown" || e.key === "ArrowUp") && plain) {
        e.preventDefault();
        setMacAt(
          e.key === "ArrowDown"
            ? Math.min(macRows.length - 1, macAt + 1)
            : macAt
              ? macAt - 1
              : undefined,
        );
        return;
      }
      if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        openFound(macRow, e.shiftKey);
        return;
      }
      if (e.key === "Tab") setMacAt(undefined);
    }
    if (asking && tab === "answer") {
      if (e.key === "Escape") {
        e.preventDefault();
        held.current = undefined;
        stopAsk();
        setAsking(undefined);
        // From the follow-up box too: the search box has the keys again.
        input.current?.focus();
        return;
      }
      if (
        (e.key === "ArrowDown" || e.key === "ArrowUp") &&
        (e.target === input.current ||
          (e.target as Element).classList?.contains("ask-follow-input"))
      ) {
        e.preventDefault();
        const by = e.key === "ArrowDown" ? 1 : -1;
        setAskActive((a) => Math.max(0, Math.min(askSources.length - 1, a + by)));
        return;
      }
      // Enter on a button of the answer (Try again, Save, Copy) presses it, as anywhere.
      // Only the search box and the follow-up box hand Enter to the sources; a link, a button or
      // the switch acts as itself.
      if (
        e.key === "Enter" &&
        e.target !== input.current &&
        !(e.target as Element).classList?.contains("ask-follow-input")
      )
        return;
      if (e.key === "Enter") {
        e.preventDefault();
        const s = askSources[askActive];
        if (s) {
          if (e.shiftKey) peekSource(s, citedWords(s.n), citedCells(s.n));
          else openSource(s, citedCells(s.n));
        }
        return;
      }
    }
    if (e.key === "Escape") {
      e.preventDefault();
      held.current = undefined;
      if (asking) {
        stopAsk();
        setAsking(undefined);
      } else if (inNote !== undefined) setInNote(undefined);
      else if (pasted && answerFrom) {
        // The chatbots shown: they go, the focus back on their button.
        setAnswerFrom(false);
        document.querySelector<HTMLButtonElement>(".bar-answer-toggle")?.focus();
      } else if (pasted) {
        // Back to the bar's box, the focus with it (it may have been in the title, now gone).
        setPasted(undefined);
        setInTitle(false);
        input.current?.focus();
      }
      // A page being fetched: Stop, back to the bar.
      else if (clipping) setClipping(undefined);
      // Clip, before an address: back to search.
      else if (clipOnly) backToSearch();
      // Add to …'s fields, the focus outside them: back to the bar's list.
      else if (addingTo) {
        setAddingTo(undefined);
        input.current?.focus();
      } else close();
      return;
    }
    if (pasted) {
      // Enter on a button of the panel (New note, Search for it instead) presses that button.
      if (e.key === "Enter" && e.target !== input.current) return;
      if (e.key === "Enter") {
        e.preventDefault();
        if (e.metaKey || e.ctrlKey) void pastedNote();
        else void keep();
      }
      return;
    }
    if (addOffered && !showing && !(e.metaKey || e.ctrlKey) && !e.shiftKey) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setAddActive((a) =>
          Math.max(0, Math.min(addRows.length - 1, a + (e.key === "ArrowDown" ? 1 : -1))),
        );
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        const t = addRows[Math.min(addActive, addRows.length - 1)];
        if (t) setAddingTo(t);
        return;
      }
    }
    if (showing && !(e.metaKey || e.ctrlKey) && !e.shiftKey) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setShowActive((a) =>
          Math.max(0, Math.min(shows.length - 1, a + (e.key === "ArrowDown" ? 1 : -1))),
        );
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        const w = shows[Math.min(showActive, shows.length - 1)];
        if (w) doShow(w.tab);
        return;
      }
    }
    if (pinOffered && !showing && e.key === "Enter" && !(e.metaKey || e.ctrlKey || e.shiftKey)) {
      e.preventDefault();
      pinHere();
      return;
    }
    if (getRelated && !showing && e.key === "Enter" && !(e.metaKey || e.ctrlKey || e.shiftKey)) {
      e.preventDefault();
      startRelated();
      return;
    }
    if (
      meaningAction &&
      !chosen.current &&
      !showing &&
      e.key === "Enter" &&
      !(e.metaKey || e.ctrlKey || e.shiftKey)
    ) {
      e.preventDefault();
      startMeaning();
      return;
    }
    // The words name search by meaning and the server has not said yet whether the file is here:
    // held like any Enter before its answers, then carried out on what they show.
    if (
      meaningTyped &&
      !meaningFile.known &&
      !chosen.current &&
      e.key === "Enter" &&
      !(e.metaKey || e.ctrlKey)
    ) {
      e.preventDefault();
      held.current = { q, shift: e.shiftKey };
      return;
    }
    if (clipping) return;
    if (clipOffered && e.key === "Enter" && !(e.metaKey || e.ctrlKey || e.shiftKey)) {
      e.preventDefault();
      startClip();
      return;
    }
    if (openOffered && !showing && e.key === "Enter" && !(e.metaKey || e.ctrlKey || e.shiftKey)) {
      e.preventDefault();
      openFile(openKinds[0]);
      return;
    }
    if (filing && !showing && e.key === "Enter" && !(e.metaKey || e.ctrlKey || e.shiftKey)) {
      e.preventDefault();
      fileDays();
      return;
    }
    if (printOffered && !showing && e.key === "Enter" && !(e.metaKey || e.ctrlKey || e.shiftKey)) {
      e.preventDefault();
      printGraph();
      return;
    }
    const firstStep = daySteps[0];
    // A row chosen by the arrows or the pointer keeps its Enter, and a note so named is opened.
    if (
      firstStep &&
      !showing &&
      !chosen.current &&
      !named &&
      e.key === "Enter" &&
      !(e.metaKey || e.ctrlKey || e.shiftKey)
    ) {
      e.preventDefault();
      stepDay(firstStep.by);
      return;
    }
    if (moving && !(e.metaKey || e.ctrlKey)) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const by = e.key === "ArrowDown" ? 1 : -1;
        setMoveActive((a) => Math.max(0, Math.min(movePicks.length - 1, a + by)));
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        // A question is answered with its button, never by Enter pressed again.
        if (moveTo !== undefined && !moveQuestion) void moveThere({ folder: moveTo });
        return;
      }
    }
    if (e.key === "Enter" && !(e.metaKey || e.ctrlKey) && q && !ready) {
      // Before the results and the task preview for these words are in: held, never acted on
      // with the results of other words; a further edit drops it.
      e.preventDefault();
      held.current = { q, shift: e.shiftKey };
      return;
    }
    if (e.key === "Enter" && !(e.metaKey || e.ctrlKey) && !e.shiftKey && dayFirst) {
      e.preventDefault();
      goToDay(dayOffered);
      return;
    }
    // From the day, Down goes to the first note found; Up from there comes back to the day.
    if (dayOffered && !e.altKey && inNote === undefined && q) {
      if (e.key === "ArrowDown" && dayFirst) {
        e.preventDefault();
        if (dayAt < daysOffered.length - 1) {
          setDayAt(dayAt + 1);
        } else if (results.length) {
          setPastDay(true);
          choose(false, 0);
        } else if (askRow) {
          setPastDay(true);
          choose(true);
        }
        return;
      }
      if (e.key === "ArrowUp" && dayFirst && dayAt > 0) {
        e.preventDefault();
        setDayAt(dayAt - 1);
        return;
      }
      if (
        e.key === "ArrowUp" &&
        !dayFirst &&
        !copySelected &&
        (askSelected ? results.length === 0 : active === 0)
      ) {
        setAskPicked(false);
        e.preventDefault();
        setPastDay(false);
        setDayAt(daysOffered.length - 1);
        return;
      }
    }
    if (e.key === "Tab" && selected && !offResults && matches.length && wide) {
      e.preventDefault();
      setInNote(inNote === undefined ? 0 : undefined);
      return;
    }
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && e.altKey) {
      e.preventDefault();
      stepEarlier(e.key === "ArrowUp" ? 1 : -1);
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const by = e.key === "ArrowDown" ? 1 : -1;
      if (inNote !== undefined) setInNote(Math.max(0, Math.min(matches.length - 1, inNote + by)));
      else if (!q)
        setActive((a) =>
          Math.max(
            0,
            Math.min((handOn ? handRows.length : recentRows.length) - 1 + lastRow, a + by),
          ),
        );
      else {
        // Down goes through the rows in their order: the Ask row first or last, the results, then
        // the settings.
        const n = results.length + settingHits.length;
        const down = by === 1;
        // Down from the bar's last row enters On this Mac; the row chosen above stays chosen.
        const atBottom = copyRow
          ? copySelected
          : askRow && !askFirst
            ? askSelected
            : askSelected
              ? n === 0
              : n === 0 || active >= n - 1;
        if (down && atBottom && macRows.length) {
          setMacAt(0);
          return;
        }
        // No notes found and nothing chosen yet: a setting is never the bar's own choice, so the
        // first Down reaches the first setting rather than the Ask row below it.
        if (
          down &&
          !chosen.current &&
          !textResults.length &&
          (results.length || settingHits.length) &&
          !askSelected
        ) {
          choose(false, 0);
          return;
        }
        // Copy for another AI is last: Up leaves it for the row above, Down stays.
        if (copySelected) {
          if (down) return;
          if (askRow && !askFirst) choose(true);
          else if (n) choose(false, n - 1);
          else if (askRow) choose(true);
          return;
        }
        if (askSelected) {
          if (askFirst && down && n) choose(false, 0);
          else if (!askFirst && !down && n) choose(false, n - 1);
          else if (down && copyRow && (!askFirst || !n)) chooseCopy();
          else choose(true);
        } else if (askRow && askFirst && !down && active === 0) choose(true);
        else if (askRow && !askFirst && down && active >= n - 1) choose(true);
        else if (copyRow && down && n && active >= n - 1) chooseCopy();
        else choose(false, Math.max(0, Math.min(n - 1, active + by)));
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.metaKey || e.ctrlKey) return void create();
      enterNow(e.shiftKey);
    }
  };

  return (
    <div className="bar-backdrop">
      <div
        ref={panel}
        className="bar-panel"
        role="dialog"
        aria-label="Search and ask"
        onKeyDown={onKey}
        onMouseMoveCapture={(e) => {
          const at = `${e.clientX},${e.clientY}`;
          pointerMoved.current = at !== pointerAt.current;
          pointerAt.current = at;
        }}
      >
        {/* Said to a screen reader as it happens: an answer, a failure, the no-key message. */}
        <div className="sr-only" role="status" aria-live="polite">
          {asking
            ? (followNotice ?? closed?.message ?? askAnnouncement(asking, asksName))
            : macRow && q
              ? `${macRow.name}, ${macRow.folder ? "a folder" : "a file"} on this Mac, ${macRow.where}`
              : ""}
        </div>
        {quoted ? (
          <div className="bar-about">
            <span className="bar-about-chip">
              <span className="bar-about-text" id="bar-about-text">
                About: <Quoted text={quoted.text} />
              </span>
              <button
                type="button"
                className="bar-about-x"
                aria-label="Remove the quoted words"
                onClick={() => {
                  setQuoted(undefined);
                  stopAsk();
                  setAsking(undefined);
                  input.current?.focus();
                }}
              >
                ×
              </button>
            </span>
          </div>
        ) : null}
        <div className="bar-head">
          <span className="bar-label">
            {/* Ask's while it would ask: before the question, or with the Ask row chosen (Claude
                review: a result chosen under the chip is a search). */}
            {asking || aboutOnly || (quoted && askSelected)
              ? "Ask Pompom"
              : moving
                ? "Move"
                : clipMode
                  ? "Clip"
                  : "Search"}
          </span>
          <input
            ref={input}
            className="bar-input"
            value={query}
            // While a page is fetched to clip, nothing typed: its card takes the keys when it comes.
            readOnly={clipping !== undefined || addingTo !== undefined}
            aria-label={
              quoted && !asking
                ? "Your question about the quoted words"
                : clipMode
                  ? "A web page's address to clip"
                  : "Search your notes"
            }
            aria-describedby={
              aboutOnly
                ? "bar-about-text bar-about-hint"
                : quoted
                  ? "bar-about-text"
                  : clipOnly
                    ? "bar-clip-hint"
                    : undefined
            }
            placeholder={
              forPaste
                ? keysHere("Paste with Cmd-V: it goes into today's note")
                : clipOnly
                  ? "Paste a web page's address to clip it"
                  : quoted && !asking
                    ? "Type your question about these words"
                    : // The pill's own words, so the open box says what it is for (3 December 2026).
                      "Find or create a note, or ask anything"
            }
            spellCheck={false}
            onChange={(e) => {
              setQuery(e.target.value);
              setTypedHere(true);
              setComposingText((e.nativeEvent as InputEvent).isComposing === true);
              setHistory(-1);
              setNotice(undefined);
              setMoveActive(0);
              setShowActive(0);
              setMoveQuestion(undefined);
              // A new question: the answer to the old one goes.
              stopAsk();
              setAsking(undefined);
            }}
            onCompositionStart={() => setComposingText(true)}
            onCompositionEnd={() => setComposingText(false)}
            onPaste={(e) => {
              // Files or a picture alone: the bar closes and the card opens (capture step 4, C.2).
              const files = pastedFiles(e.clipboardData);
              if (files) {
                e.preventDefault();
                close();
                void captureFiles({ files, folders: 0 });
                return;
              }
              const text = e.clipboardData.getData("text/plain");
              if (!isKeepable(text, clipperOn)) {
                // A short paste stays a search; its row can keep it as an answer. One web address
                // is Clip this page's, not an answer.
                if (e.currentTarget.value === "" && !(clipperOn && isAddress(text)))
                  setShortPaste(text);
                return;
              }
              e.preventDefault();
              setAnswerFrom(false);
              setPasted(text);
            }}
          />
          {/* Not while its answer is shown: asking again is New question's (7 December 2026). */}
          {q && !pasted && !asking ? (
            <button
              type="button"
              className={enterPresses === "ask" ? "bar-new primary" : "bar-new"}
              title={keysHere(
                "Ask Pompom: an answer from your notes, citing them (Shift-Cmd-Enter)",
              )}
              onClick={() => void startAsk()}
            >
              Ask Pompom
            </button>
          ) : null}
          {q && !pasted ? (
            <button
              type="button"
              className={enterPresses === "new" ? "bar-new primary" : "bar-new"}
              title={keysHere("New note with this title (Cmd-Enter)")}
              onClick={() => void create()}
            >
              New note with this title
            </button>
          ) : null}
          {/* Close, not ESC: the Escape key does more than close (7 December 2026). */}
          <button type="button" className="bar-esc" onClick={close}>
            Close
          </button>
        </div>
        {/* The keys, always just under the search box, however long the list below. */}
        <div className="bar-keys">
          <span className="bar-key-list">
            {keys.map((k) =>
              k.act ? (
                <button
                  key={`${k.keys} ${k.label}`}
                  type="button"
                  className={k.tab ? "bar-key bar-key-tab" : "bar-key"}
                  // The search box keeps the focus, so typing carries on.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={k.act}
                >
                  <kbd>{keysHere(k.keys)}</kbd> {k.label}
                </button>
              ) : (
                <span
                  key={`${k.keys} ${k.label}`}
                  className={k.tab ? "bar-key bar-key-tab bar-key-off" : "bar-key"}
                >
                  <kbd>{keysHere(k.keys)}</kbd> {k.label}
                </span>
              ),
            )}
          </span>
          <span>
            {asking
              ? askFooter(asking, asksName)
              : aboutOnly
                ? `Nothing is sent until you ask. Then your question and the quoted words go to ${asksName}.`
                : clipOnly
                  ? "Nothing is fetched until you press Return on an address. Nothing from your notes is sent."
                  : clipAddress
                    ? "Return fetches this one page. Only its address is sent; nothing from your notes."
                    : quoted && askSelected
                      ? `Return asks Pompom: your question and the quoted words go to ${asksName}.`
                      : askSelected
                        ? `Return asks Pompom: your question and matching notes go to ${asksName}.`
                        : "Searched on this computer. Nothing was sent anywhere."}
          </span>
        </div>
        {notice ? (
          <p className="edit-notice bar-notice">
            {notice}
            {handPutBack && handPutBack.words === notice ? (
              <>
                {" "}
                <button
                  type="button"
                  className="text-button"
                  onClick={() => {
                    const { put } = handPutBack;
                    setHandPutBack(undefined);
                    setNotice(undefined);
                    put();
                  }}
                >
                  Put back
                </button>
              </>
            ) : null}
          </p>
        ) : null}
        {done && !q ? <p className="bar-done">{done}</p> : null}
        {rowAdded && !q ? (
          <p className="bar-done" role="status">
            {rowAdded.problem ??
              (rowAdded.undone ? "Took the row out again." : `${rowAdded.said}.`)}
            {rowAdded.undone || rowAdded.problem ? null : (
              <>
                {" "}
                <button
                  type="button"
                  className="bar-done-action"
                  disabled={undoing}
                  onClick={() => {
                    // Once: a second press would write against the old hash and be refused.
                    if (undoing) return;
                    setUndoing(true);
                    void rowAdded
                      .undo()
                      .then((problem) => {
                        setRowAdded((r) =>
                          r ? { ...r, ...(problem ? { problem } : { undone: true }) } : r,
                        );
                        // The buttons go: the keys back to the box, never left on the page.
                        input.current?.focus();
                      })
                      .finally(() => setUndoing(false));
                  }}
                >
                  Undo
                </button>
                <button
                  type="button"
                  className="bar-done-action"
                  onClick={() => openNote(rowAdded.path)}
                >
                  Show
                </button>
              </>
            )}
          </p>
        ) : null}
        {dayOffered ? (
          <div className="bar-do">
            <p className="bar-section">{daysOffered.length > 1 ? "Daily notes" : "Daily note"}</p>
            {daysOffered.map((day, i) => (
              <button
                key={day}
                type="button"
                className={`bar-result bar-do-row${dayFirst && i === dayAt ? " active" : ""}`}
                onMouseMove={() => {
                  setPastDay(false);
                  setAskPicked(false);
                  setDayAt(i);
                }}
                onClick={() => goToDay(day)}
              >
                {dayWithYear(day)}
                {i === dayAt ? <kbd>Enter</kbd> : null}
              </button>
            ))}
          </div>
        ) : null}
        {task && task.for === q && !asking && !pasted ? (
          <div className="bar-task">
            <span className="bar-task-line">
              <span className="bar-task-box" aria-hidden="true" />
              {task.time ? <span className="bar-task-time">{task.time}</span> : null}
              {task.text}
              <span className="bar-task-day">{taskDay(task.day)}</span>
              {task.remind ? (
                <span className="bar-task-day">
                  · reminder {taskDay(task.remind.slice(0, 10))} {task.remind.slice(11)}
                </span>
              ) : null}
            </span>
            <button type="button" className="bar-new" onClick={() => void addTask()}>
              Add task
              {addTaskKeyShown() ? (
                <>
                  {" "}
                  <kbd>Ctrl T</kbd>
                </>
              ) : null}
            </button>
          </div>
        ) : null}
        {shows.length > 0 ? (
          <div className="bar-do">
            <p className="bar-section">Do</p>
            {shows.map((w, i) => (
              <button
                key={w.tab}
                type="button"
                className={`bar-result bar-do-row${showing && i === Math.min(showActive, shows.length - 1) ? " active" : ""}`}
                onMouseMove={() => setShowActive(i)}
                onClick={() => doShow(w.tab)}
              >
                {w.label}
                {w.tab === "files" || w.tab === "contents" ? (
                  <kbd>
                    {modName()} {TAB_KEYS[w.tab].label}
                  </kbd>
                ) : null}
              </button>
            ))}
          </div>
        ) : null}
        {addOffered ? (
          <div className="bar-do">
            <p className="bar-section">Add a row</p>
            {addRows.map((t, i) => (
              <button
                key={`${t.path}:${t.table}`}
                type="button"
                className={`bar-result bar-do-row${!showing && i === Math.min(addActive, addRows.length - 1) ? " active" : ""}`}
                onMouseMove={() => setAddActive(i)}
                onClick={() => setAddingTo(t)}
              >
                Add to {tableName(t)}
                <span className="bar-hint">
                  {t.heading ? `in ${t.title} · ` : ""}
                  {t.columns.join(", ")}
                </span>
                {!showing && i === Math.min(addActive, addRows.length - 1) ? (
                  <kbd>Enter</kbd>
                ) : null}
              </button>
            ))}
          </div>
        ) : null}
        {pinOffered ? (
          <div className="bar-do">
            <p className="bar-section">Do</p>
            <button
              type="button"
              className={`bar-result bar-do-row${showing ? "" : " active"}`}
              onClick={pinHere}
            >
              {pinnedHere ? "Unpin this note" : "Pin this note"}
              <span className="bar-hint">
                {pinnedHere ? "take it off Desk" : "keep it at the top of Desk"}
              </span>
              <kbd>Enter</kbd>
            </button>
          </div>
        ) : null}
        {getRelated ? (
          <div className="bar-do">
            <p className="bar-section">Do</p>
            <button
              type="button"
              className={`bar-result bar-do-row${showing ? "" : " active"}`}
              onClick={startRelated}
            >
              Related notes: get the file
              <span className="bar-hint">
                135 MB, once; nothing from your notes leaves this computer
              </span>
            </button>
          </div>
        ) : null}
        {getMeaning ? (
          <div className="bar-do">
            <p className="bar-section">Do</p>
            <button
              type="button"
              className={`bar-result bar-do-row${showing || chosen.current ? "" : " active"}`}
              onClick={startMeaning}
            >
              Search by meaning (suggested): get the file
              <span className="bar-hint">
                One-time download of a {meaningMissing} MB model file; it runs on this computer
              </span>
            </button>
          </div>
        ) : null}
        {clipOffered ? (
          <div className="bar-do">
            <p className="bar-section">Do</p>
            <button type="button" className="bar-result bar-do-row active" onClick={startClip}>
              Clip this page
              <span className="bar-hint">
                Pompom fetches it, as anyone not signed in sees it; only its address is sent
              </span>
              <kbd>Enter</kbd>
            </button>
          </div>
        ) : null}
        {openOffered || openedMatches.length ? (
          <div className="bar-do">
            {openOffered ? (
              <>
                <p className="bar-section">Do</p>
                {onAMac() ? (
                  <button
                    type="button"
                    className={`bar-result bar-do-row${showing ? "" : " active"}`}
                    onClick={() => openFile()}
                  >
                    Open a file or folder…
                    <span className="bar-hint">
                      a Markdown file anywhere, read and edited where it is · {openKeyName(true)}
                    </span>
                    <kbd>Enter</kbd>
                  </button>
                ) : (
                  openKinds.map((k, i) => (
                    <button
                      key={k}
                      type="button"
                      className={`bar-result bar-do-row${!showing && i === 0 ? " active" : ""}`}
                      onClick={() => openFile(k)}
                    >
                      {k === "file" ? "Open a file…" : "Open a folder…"}
                      <span className="bar-hint">
                        {k === "file"
                          ? `a Markdown file anywhere, read and edited where it is · ${openKeyName(false)}`
                          : "a folder of Markdown files, read and edited where it is"}
                      </span>
                      {!showing && i === 0 ? <kbd>Enter</kbd> : null}
                    </button>
                  ))
                )}
              </>
            ) : null}
            {openedMatches.length ? (
              <>
                <p className="bar-section">Opened before</p>
                {openedMatches.map((g) => (
                  <a
                    key={g.id}
                    className="bar-result bar-do-row"
                    href={openedHref(g.id)}
                    onClick={() => close()}
                  >
                    {g.name}
                    <span className="bar-hint">{g.where} · Not in your vault</span>
                  </a>
                ))}
              </>
            ) : null}
          </div>
        ) : null}
        {filing ? (
          <div className="bar-do">
            <p className="bar-section">Do</p>
            <button
              type="button"
              className={`bar-result bar-do-row${showing ? "" : " active"}`}
              onClick={fileDays}
            >
              Suggest echoes
              <span className="bar-hint">
                paragraphs from your daily notes, echoed in the notes they belong to
              </span>
            </button>
          </div>
        ) : null}
        {printOffered ? (
          <div className="bar-do">
            <p className="bar-section">Do</p>
            <button
              type="button"
              className={`bar-result bar-do-row${showing ? "" : " active"}`}
              onClick={printGraph}
            >
              Print the graph
              <span className="bar-hint">this view, every name on the page</span>
            </button>
          </div>
        ) : null}
        {dayStepOffered ? (
          <div className="bar-do">
            <p className="bar-section">Do</p>
            {daySteps.map((step, i) => (
              <button
                key={step.by}
                type="button"
                className={`bar-result bar-do-row${!showing && !chosen.current && !named && i === 0 ? " active" : ""}`}
                onClick={() => stepDay(step.by)}
              >
                {step.label}
                <span className="bar-hint">or {step.key} when not writing</span>
              </button>
            ))}
          </div>
        ) : null}
        {addingTo ? (
          <BarAddRow
            key={`${addingTo.path}:${addingTo.table}`}
            table={addingTo}
            onAdded={(added) => {
              setAddingTo(undefined);
              setQuery("");
              setRowAdded(added);
              input.current?.focus();
            }}
            onCancel={() => {
              setAddingTo(undefined);
              input.current?.focus();
            }}
          />
        ) : clipping ? (
          <ClipFetch
            key={clipping}
            url={clipping}
            onCard={(id) => {
              // The page's card opens where the bar was, and the bar goes.
              setClipping(undefined);
              close();
              window.dispatchEvent(
                new CustomEvent("pompom-capture-open", { detail: { id, openKept: true } }),
              );
            }}
            onDone={() => {
              setClipping(undefined);
              input.current?.focus();
            }}
          />
        ) : moving ? (
          <div className="bar-move">
            {moveQuestion ? (
              <div className="move-question" role="alert">
                <p className="move-question-text">{moveQuestion.message}</p>
                <div className="bar-actions">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => void moveThere(moveQuestion.next)}
                  >
                    {moveQuestion.answer}
                  </button>
                  <button type="button" onClick={() => setMoveQuestion(undefined)}>
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <>
                <p className="bar-section">Move this note to</p>
                <FolderRows
                  rows={moveRows}
                  active={Math.min(moveActive, movePicks.length - 1)}
                  onHover={setMoveActive}
                  onPick={(folder) => void moveThere({ folder })}
                />
              </>
            )}
          </div>
        ) : pasted ? (
          <div className="bar-pasted">
            <p className="bar-section">Pasted</p>
            <pre className="bar-pasted-text">{pasted}</pre>
            <label className="bar-pasted-title">
              <span>Title if you make it a new note</span>
              <input
                type="text"
                value={pasteTitle}
                spellCheck={false}
                maxLength={120}
                onFocus={() => setInTitle(true)}
                onBlur={() => setInTitle(false)}
                onChange={(e) => pasted && setTitleTyped({ for: pasted, title: e.target.value })}
                onKeyDown={(e) => {
                  // Enter here makes the note with this title; an input method's Enter is its own.
                  if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) return;
                  e.preventDefault();
                  e.stopPropagation();
                  void pastedNote();
                }}
              />
            </label>
            <div className="bar-actions">
              <button type="button" className="primary" onClick={() => void keep()}>
                Add to today's note
              </button>
              <button type="button" onClick={() => void pastedNote()}>
                New note
              </button>
              {bridgeOn ? (
                <button
                  type="button"
                  className="bar-answer-toggle"
                  aria-expanded={answerFrom}
                  aria-controls="bar-answer-from"
                  onClick={() => {
                    setAnswerFrom((o) => !o);
                    requestAnimationFrame(() => firstChatbot.current?.focus());
                  }}
                >
                  Keep as an answer from…
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  setQuery(pasted.split("\n")[0]?.slice(0, 120) ?? "");
                  setPasted(undefined);
                  setAnswerFrom(false);
                  input.current?.focus();
                }}
              >
                Search for it instead
              </button>
            </div>
            {bridgeOn && answerFrom ? (
              // Which chatbot it came from: the card then says so, and the note it becomes.
              <fieldset id="bar-answer-from" className="bar-answer-from">
                <legend>Which AI did it come from?</legend>
                {SAID.map((said, i) => (
                  <button
                    key={said}
                    ref={i === 0 ? firstChatbot : undefined}
                    type="button"
                    onClick={() => void keepAnswer(said)}
                  >
                    {said === "other" ? "Another" : SAID_NAMES[said]}
                  </button>
                ))}
              </fieldset>
            ) : null}
          </div>
        ) : asking && tab === "answer" ? (
          <>
            <AskTabs
              tab={tab}
              notes={results.length}
              onTab={toTab}
              onNew={followUpsOn && followThread !== undefined ? () => newQuestion() : undefined}
            />
            <div
              ref={threadBox}
              className={shownThread.length ? "ask-thread is-long" : "ask-thread"}
              onScroll={(e) => {
                threadScroll.current = e.currentTarget.scrollTop;
              }}
            >
              {closed ? (
                <div className="ask-closed">
                  <p>{closed.message}</p>
                  {/* A question sent anyway closes its conversation for good: no way to carry on. */}
                  {closed.copied ? null : (
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={startPublic}
                    >
                      Ask again without private notes
                    </button>
                  )}
                </div>
              ) : null}
              {shownThread.map((t, ti) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a thread's turns are known by their place
                <section key={ti} className="ask-turn">
                  {t !== shownThread[0] ? (
                    <h3 className="ask-turn-question">{t.question}</h3>
                  ) : null}
                  <AskView
                    state={{ status: "done", answer: t }}
                    answeredBy={asksName}
                    active={-1}
                    onOpen={openSource}
                    onPeek={peekSource}
                    onOpenNote={(path) => openNote(path)}
                    onLeave={close}
                  />
                </section>
              ))}
              <section ref={latestTurn} className="ask-turn">
                {shownThread.length ? (
                  <h3 className="ask-turn-question">
                    {asking.status === "done" ? asking.answer.question : asking.question}
                  </h3>
                ) : null}
                <AskView
                  // A new answer starts fresh: nothing saved, no notice from the one before.
                  key={
                    asking.status === "done"
                      ? (asking.answer.id ?? asking.answer.question)
                      : asking.status
                  }
                  state={asking}
                  active={askActive}
                  onOpen={openSource}
                  onPeek={peekSource}
                  onOpenNote={(path) => openNote(path)}
                  onLeave={close}
                  onRetry={() =>
                    asking.status === "failed" && asking.held ? askSameAgain() : void startAsk()
                  }
                  // The bar's own results for these words, never sent: whether a private note is
                  // among them. Only for the first question, the words the results are for.
                  privateMatch={!shownThread.length && textResults.some((r) => r.private)}
                  onNotes={() => toTab("notes")}
                />
              </section>
              {followUpsOn && asking.status === "done" && asking.answer.thread ? (
                <ThreadActions
                  key={`actions-${asking.answer.thread}`}
                  thread={asking.answer.thread}
                  turn={asking.answer.turn ?? shownThread.length + 1}
                  into={reading}
                  onOpenNote={(path) => openNote(path)}
                />
              ) : null}
              {followUpsOn && !closed && (followThread ?? undefined) !== undefined ? (
                <FollowUpBox
                  key={`follow-${followThread}`}
                  busy={asking.status === "working"}
                  text={followText}
                  onText={setFollowText}
                  withKnowledge={withKnowledge}
                  onKnowledge={setWithKnowledge}
                  onAsk={() => void askFollowUp()}
                  notice={followNotice}
                  held={followHeld}
                  firstTurn={!shownThread.length}
                />
              ) : null}
            </div>
          </>
        ) : (
          <>
            {asking ? (
              <AskTabs
                tab={tab}
                notes={results.length}
                onTab={toTab}
                onNew={followUpsOn && followThread !== undefined ? () => newQuestion() : undefined}
              />
            ) : null}
            <div className={`bar-body${columnOn ? " with-inside" : ""}`}>
              <div
                className={`bar-results${macRow && q ? " bar-results-mac" : ""}`}
                role="listbox"
                // Every answer for the text is in: what is on top now stays (tests wait on it).
                data-ready={ready ? "" : undefined}
                aria-label={q ? "Results" : handOn ? "At hand" : "Recent notes"}
                onPointerOver={(e) =>
                  setPointerBelow(
                    !!(e.target as Element).closest(
                      `.bar-settings-head, .bar-setting, .bar-setting-said, .bar-copy-row, .bar-answer-row, .bar-mac${askFirst ? "" : ", .bar-ask-row"}`,
                    ),
                  )
                }
                onPointerMove={(e) => {
                  // Only a pointer that moved chooses, so only one that moved takes the choice
                  // from the keys; rows moving under a still pointer do not.
                  const at = `${e.clientX},${e.clientY}`;
                  if (at === pointerInList.current) return;
                  pointerInList.current = at;
                  // The keys' hold ends with this move, drawn now rather than at some later render.
                  if (choiceByKeys.current) {
                    choiceByKeys.current = false;
                    setPointerTook((n) => n + 1);
                  }
                }}
                onPointerLeave={() => setPointerBelow(false)}
              >
                {clipOnly ? (
                  <p className="bar-about-hint" id="bar-clip-hint">
                    Paste a web page's address, then press Return. Pompom fetches the page and shows
                    it on a capture card, for you to keep.
                  </p>
                ) : aboutOnly ? (
                  <p className="bar-about-hint" id="bar-about-hint">
                    {keySet === false
                      ? NO_KEY
                      : "Type your question, then press Return to ask Pompom."}
                  </p>
                ) : !q ? (
                  <>
                    {lastSearch ? (
                      <button
                        type="button"
                        className={`bar-result bar-last${lastChosen ? " active" : ""}`}
                        role="option"
                        aria-selected={lastChosen}
                        aria-label={`Last search: ${lastSearch}`}
                        onMouseMove={() => setActive(0)}
                        onClick={putBackLast}
                      >
                        <span className="bar-last-label">Last search</span>
                        <span className="bar-title">{lastSearch}</span>
                      </button>
                    ) : null}
                    {handOn ? (
                      hand ? (
                        <AtHandRows
                          answer={hand}
                          rows={handRows}
                          first={lastRow}
                          active={active}
                          setActive={setActive}
                          choose={(r) => chooseHand(r)}
                        />
                      ) : (
                        // Its rows' height kept while the first answer comes, so nothing jumps.
                        <div className="bar-hand-wait" aria-hidden="true" />
                      )
                    ) : null}
                    {handOn ? null : <p className="bar-section">Recent notes</p>}
                    {(handOn ? [] : recentRows).map((r, i) => (
                      <a
                        key={r.path}
                        href={noteHref(r.path)}
                        className={i + lastRow === active ? "bar-result active" : "bar-result"}
                        role="option"
                        aria-selected={i + lastRow === active}
                        onMouseMove={() => setActive(i + lastRow)}
                        onClick={(e) => {
                          e.preventDefault();
                          (e.shiftKey ? peek : openNote)(r.path);
                        }}
                      >
                        <span className="bar-title">
                          <RowIcon icon={r.icon} />
                          {dayName(r.path) ?? r.title}
                        </span>
                        {r.folder && !dayName(r.path) ? (
                          <span className="bar-where">{r.folder}</span>
                        ) : null}
                      </a>
                    ))}
                  </>
                ) : (
                  <>
                    {askRow && askFirst ? askRowEl : null}
                    {textResults.length === 0 ? (
                      <p className="bar-empty">
                        {/* Notes close in meaning are just below: say so, and leave making a note to
                            the keys (bug, 24 November 2026). */}
                        {meaningRows.length ? (
                          "No note has all these words. Close in meaning below."
                        ) : (
                          <>
                            No notes match <Quoted text={q} />.{" "}
                            {enterPresses === "new" ? "Enter" : keysHere("Cmd-Enter")} makes a note
                            with this title.
                          </>
                        )}
                      </p>
                    ) : null}
                    {results.map((r, i) => (
                      <Fragment key={r.path}>
                        {i === textResults.length ? (
                          <p className="bar-section bar-meaning-head">Close in meaning</p>
                        ) : null}
                        <a
                          href={
                            r.kind === "pdf"
                              ? undefined
                              : inPicture(r)
                                ? pictureHitHref(r, words(r.passage))
                                : noteHref(r.path, atLine(r.passage.line), words(r.passage))
                          }
                          className={
                            i === active && !dayFirst && !offResults && rowChosen(i)
                              ? "bar-result active"
                              : "bar-result"
                          }
                          role="option"
                          aria-selected={i === active && !dayFirst && !offResults && rowChosen(i)}
                          // Only a pointer that moved chooses: rows arriving under a still pointer do not.
                          onMouseMove={() => {
                            if (!pointerMoved.current) return;
                            setMacAt(undefined);
                            if (i === active && chosen.current && !offResults && !dayFirst) return;
                            setPastDay(true);
                            choose(false, i);
                            setInNote(undefined);
                          }}
                          onClick={(e) => {
                            e.preventDefault();
                            if (r.kind === "pdf") {
                              close();
                              void openPdfAt(r.path, r.page);
                            } else if (r.kind === "picture") openPicture(r, words(r.passage));
                            else if (e.shiftKey) peek(r.path);
                            else if (r.picture) openPicture(r, words(r.passage));
                            else openNote(r.path, atLine(r.passage.line), words(r.passage));
                          }}
                        >
                          <span className="bar-result-head">
                            <span className="bar-title">
                              {r.kind === "pdf" || r.kind === "picture" ? (
                                <FileDrawing kind={r.kind} className="row-kind" />
                              ) : (
                                <RowIcon icon={r.icon} />
                              )}
                              {dayName(r.path) ?? r.title}
                            </span>
                            <span className="bar-why">
                              {r.kind === "pdf"
                                ? `${WHY.pdf}, page ${r.page}`
                                : r.picture
                                  ? WHY.picture
                                  : WHY[r.why]}
                              {r.matches > 1 && r.kind !== "picture"
                                ? ` · ${r.matches} ${r.kind === "pdf" ? "pages" : "matches"}`
                                : ""}
                            </span>
                          </span>
                          <span className="bar-where">
                            {r.kind === "pdf"
                              ? [r.folder, "PDF"].filter(Boolean).join(" · ")
                              : r.kind === "picture"
                                ? [
                                    r.folder,
                                    r.shownIn
                                      ? `Shown in ${dayName(r.shownIn.path) ?? r.shownIn.title}`
                                      : "Picture",
                                  ]
                                    .filter(Boolean)
                                    .join(" · ")
                                : [r.folder, shownWords(r.passage.headingPath.slice(1).join(" › "))]
                                    .filter(Boolean)
                                    .join(" · ") || "Note"}
                          </span>
                          {r.passage.text ? (
                            <span className="bar-passage">
                              <Passage {...(r.passage.shown ?? r.passage)} />
                            </span>
                          ) : null}
                          {r.alsoIn?.length ? (
                            <span className="bar-also">
                              Also in {r.alsoIn.map((n) => n.title).join(", ")}
                            </span>
                          ) : null}
                        </a>
                      </Fragment>
                    ))}
                    {meaningNow?.line ? (
                      <p className="bar-meaning-note" role="status">
                        {meaningNow.line}
                      </p>
                    ) : null}
                    {meaningNow?.offer ? (
                      <div className="bar-meaning-note bar-meaning-offer is-offer">
                        <span>
                          {offerLine(meaningNow.offer)}
                          {meaningNow.offer.failed ? (
                            <span className="bar-meaning-failed">
                              The last try failed: {meaningNow.offer.failed}.
                            </span>
                          ) : null}
                        </span>
                        <span className="bar-meaning-buttons">
                          <button
                            type="button"
                            className="bar-meaning-button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={meaning.get}
                          >
                            {meaningNow.offer.damaged || meaningNow.offer.failed
                              ? "Get it again"
                              : "Get it"}
                          </button>
                          <button
                            type="button"
                            className="bar-meaning-button quiet"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={meaning.notNow}
                          >
                            Not now
                          </button>
                        </span>
                      </div>
                    ) : null}
                    {meaningNow?.getting ? (
                      <div className="bar-meaning-note bar-meaning-offer" role="status">
                        <span>{gettingLine(meaningNow.getting)}</span>
                        <span className="bar-meaning-buttons">
                          <button
                            type="button"
                            className="bar-meaning-button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={meaning.stop}
                          >
                            Stop
                          </button>
                        </span>
                      </div>
                    ) : null}
                    {settingHits.length ? (
                      <>
                        <p className="bar-section bar-settings-head">Settings</p>
                        {flipped ? (
                          <p className="bar-setting-said" role="status">
                            {flipped.said} ·{" "}
                            <button
                              type="button"
                              className="settings-link-button"
                              onClick={() => {
                                // Said on the bar's own line, behind which the page's line may
                                // sit, and Undo stays until it is done (review, 8 December 2026).
                                flipped.undo().then(
                                  () => setFlipped(undefined),
                                  (e: unknown) =>
                                    setFlipped({ ...flipped, said: failedWords("Not undone", e) }),
                                );
                              }}
                            >
                              Undo
                            </button>
                          </p>
                        ) : null}
                        {settingHits.map((e, i) => {
                          const at = results.length + i;
                          const on = settingAt === i;
                          return (
                            // biome-ignore lint/a11y/useKeyWithClickEvents: the bar's own keys choose and open it
                            <div
                              key={e.id}
                              className={`bar-result bar-setting${on ? " active" : ""}`}
                              role="option"
                              aria-selected={on}
                              tabIndex={-1}
                              data-setting={e.id}
                              onMouseMove={() => {
                                if (pointerMoved.current) setMacAt(undefined);
                                if (!pointerMoved.current || on) return;
                                setPastDay(true);
                                choose(false, at);
                                setInNote(undefined);
                              }}
                              onClick={() => toSetting(e)}
                            >
                              <span className="bar-result-head">
                                <span className="bar-title">{e.title}</span>
                                {e.flip ? <BarSwitch e={e} onFlip={() => void flip(e)} /> : null}
                              </span>
                              <span className="bar-where">{whereOf(e)}</span>
                              {e.id === "keep-updated" ? (
                                <span className="bar-passage">{e.description}</span>
                              ) : null}
                              {e.flip && flipped?.id === e.id ? (
                                <button
                                  type="button"
                                  className="settings-link-button"
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    toSetting(e);
                                  }}
                                >
                                  Open in Settings
                                </button>
                              ) : null}
                            </div>
                          );
                        })}
                      </>
                    ) : null}
                    {askRow && !askFirst ? askRowEl : null}
                    {copyRow ? copyRowEl : null}
                    {answerRowShown ? (
                      // Reached by the pointer or by Tab, never the bar's own choice for Enter.
                      <button
                        type="button"
                        className="bar-result bar-answer-row"
                        role="option"
                        aria-selected={false}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          // Kept while the box holds it: Escape from the panel finds the row again.
                          setPasted(shortPaste);
                          setAnswerFrom(true);
                          requestAnimationFrame(() => firstChatbot.current?.focus());
                        }}
                      >
                        Keep what you pasted as an answer from…
                      </button>
                    ) : null}
                    <OnThisMacSection
                      answer={macFind}
                      active={q ? macAt : undefined}
                      onPoint={(i) => {
                        if (pointerMoved.current) setMacAt(i);
                      }}
                      onChoose={closeUnkept}
                      onAgain={() => {
                        // The Allow button pressed has the focus (or, disabled while macOS asked,
                        // nothing has): the keys go back to the search box, since the line may
                        // go with the new answer and take the focus with it.
                        const on = document.activeElement;
                        if (!on || on === document.body || on.closest(".bar-mac"))
                          input.current?.focus();
                        macFindAgain();
                      }}
                    />
                  </>
                )}
              </div>
              {columnOn ? (
                <aside
                  className="bar-inside"
                  aria-label="Inside this note"
                  aria-busy={insideWaiting ? true : undefined}
                  ref={insideBox}
                >
                  {q && selected && !offResults && inside?.matches.length ? (
                    <>
                      <p className="bar-section">Inside this note · Tab</p>
                      <h2 className="bar-inside-title">{selectedTitle}</h2>
                      <p className="bar-inside-count">
                        {inside.total} match{inside.total === 1 ? "" : "es"}
                      </p>
                      {inside.matches.map((m, i) => (
                        <button
                          // biome-ignore lint/suspicious/noArrayIndexKey: matches are known by their place
                          key={i}
                          type="button"
                          className={i === inNote ? "bar-match active" : "bar-match"}
                          onClick={() =>
                            openNote(selected.path, atLine(m.line), words(selected.passage, m))
                          }
                        >
                          {m.headingPath.length > 1 ? (
                            <span className="bar-match-heading">
                              {shownWords(m.headingPath.at(-1) ?? "")}
                            </span>
                          ) : null}
                          <span>
                            <Passage {...(m.shown ?? m)} />
                          </span>
                        </button>
                      ))}
                      {inside.total > inside.matches.length ? (
                        <p className="bar-inside-count">
                          {inside.total - inside.matches.length} more in this note
                        </p>
                      ) : null}
                    </>
                  ) : !offResults && insideWaiting ? (
                    // The note before's matches, under its own title, while the next note's come.
                    <div className="bar-inside-waiting" aria-hidden="true" data-waiting="">
                      <p className="bar-section">Inside this note · Tab</p>
                      <h2 className="bar-inside-title">{insideWaiting.title}</h2>
                      <p className="bar-inside-count">
                        {insideWaiting.total} match{insideWaiting.total === 1 ? "" : "es"}
                      </p>
                      {insideWaiting.matches.map((m, i) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: matches are known by their place
                        <div key={i} className="bar-match">
                          {m.headingPath.length > 1 ? (
                            <span className="bar-match-heading">
                              {shownWords(m.headingPath.at(-1) ?? "")}
                            </span>
                          ) : null}
                          <span>
                            <Passage {...(m.shown ?? m)} />
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : selected && !offResults && (inside || selectedPdf || selectedPicture) ? (
                    <>
                      <p className="bar-section">Inside this note</p>
                      <h2 className="bar-inside-title">{selectedTitle}</h2>
                      <p className="bar-inside-count">
                        {selectedPdf
                          ? "Enter opens the PDF at this page."
                          : selectedPicture
                            ? "Enter shows the picture."
                            : selected.why === "title"
                              ? "Only its title matched."
                              : "No matches in its text."}
                      </p>
                    </>
                  ) : null}
                </aside>
              ) : null}
            </div>
            {/* Under the results, not among them: no row moves as it comes and goes. */}
            {stillReading && q && !clipOnly && !aboutOnly ? (
              <p className="bar-reading still-reading">{stillReading}</p>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

/** What a put into a note would add, as shown before it is accepted. */
interface PutPreview {
  id: string;
  into: string;
  text: string;
}

/**
 * The thread's own controls (docs/ask-followups-plan.md, 4.6, step 6): Keep the whole thread as a
 * note, Put the latest answer at the end of the note you are reading (shown first, then put; one
 * Cmd-Z in the note takes it back), and Continue in Claude, which copies the turns that may go. With
 * the chatbot bridge on, Continue in another AI opens Copy for another AI's sheet with the thread
 * (docs/chatbot-bridge-plan.md, 4.1).
 */
function ThreadActions({
  thread,
  turn,
  into,
  onOpenNote,
}: {
  thread: string;
  turn: number;
  /** The note being read, if any: where Put in a note puts it. */
  into: string | undefined;
  onOpenNote: (path: string) => void;
}) {
  const bridgeOn = usePiece("chatbot-bridge");
  const [kept, setKept] = useState<string | undefined>();
  const [preview, setPreview] = useState<PutPreview | undefined>();
  const [note, setNote] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const say = (e: unknown, fallback: string) =>
    setNote(e instanceof CommandFailed ? e.message : fallback);
  const keep = async () => {
    setNote(undefined);
    try {
      setKept((await call<{ path: string }>("ask keep", { id: thread })).path);
    } catch (e) {
      say(e, "It could not be kept just now.");
    }
  };
  const show = async () => {
    if (!into) return;
    setNote(undefined);
    try {
      setPreview(await call<PutPreview>("ask put", { thread, turn, into }));
    } catch (e) {
      say(e, "It could not be shown just now.");
    }
  };
  /** The put under way, until it is put, cancelled or the bar closes. */
  const putting = useRef(0);
  useEffect(
    () => () => {
      putting.current++;
    },
    [],
  );
  const cancel = () => {
    putting.current++;
    setPreview(undefined);
    setBusy(false);
    setNote(undefined);
  };
  const accept = async () => {
    if (!preview || busy) return;
    const mine = ++putting.current;
    setBusy(true);
    try {
      // While the note holds unsaved typing nothing is written: asked again until it is saved,
      // and never after Cancel or the bar closing.
      for (let i = 0; i < 15; i++) {
        if (mine !== putting.current) return;
        const r = await call<{ path: string; waiting: boolean; hash?: string }>("ask put accept", {
          id: preview.id,
        });
        if (!r.waiting) {
          // The version it wrote, so the open note's editor makes it its own step.
          if (r.hash) notePut(r.path, preview.text, r.hash);
          if (mine !== putting.current) return;
          setPreview(undefined);
          setNote(
            keysHere(`Put at the end of ${noteWords(r.path)}. Cmd-Z in the note takes it back.`),
          );
          return;
        }
        if (mine !== putting.current) return;
        setNote("Waiting for your typing in the note to be saved…");
        await new Promise((ok) => setTimeout(ok, 2000));
      }
      if (mine === putting.current)
        setNote("Your typing in the note is not saved yet, so nothing was put in. Try again.");
    } catch (e) {
      if (mine !== putting.current) return;
      setPreview(undefined);
      say(e, "It could not be put in just now.");
    } finally {
      if (mine === putting.current) setBusy(false);
    }
  };
  const toClaude = async () => {
    setNote(undefined);
    try {
      const r = await call<{ text: string; left: number[] }>("ask export", { id: thread });
      if (!r.text) {
        setNote("Nothing here can go to Claude: every answer used private notes.");
        return;
      }
      await navigator.clipboard.writeText(r.text);
      setNote(
        r.left.length
          ? `Copied, without ${r.left.length === 1 ? "answer" : "answers"} ${r.left.join(", ")}: ${r.left.length === 1 ? "it used" : "they used"} private notes. Paste it into Claude to carry on.`
          : "Copied. Paste it into Claude to carry on.",
      );
    } catch (e) {
      say(e, "It could not be copied here.");
    }
  };
  const keepFocus = (e: React.MouseEvent) => e.preventDefault();
  return (
    <div className="ask-actions">
      {preview ? (
        <div className="ask-put">
          <p className="ask-hint">At the end of {noteWords(preview.into)}:</p>
          <pre className="ask-put-text">{preview.text}</pre>
          <div className="bar-actions">
            <button
              type="button"
              className="primary"
              onMouseDown={keepFocus}
              onClick={() => void accept()}
            >
              Put it in
            </button>
            <button type="button" onMouseDown={keepFocus} onClick={cancel}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      <div className="bar-actions">
        {kept ? (
          <a
            className="ask-saved"
            href={`#/note/${kept.split("/").map(encodeURIComponent).join("/")}`}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              onOpenNote(kept);
            }}
          >
            Saved as {noteWords(kept)}
          </a>
        ) : (
          <button type="button" onMouseDown={keepFocus} onClick={() => void keep()}>
            Save the conversation as a note
          </button>
        )}
        <button
          type="button"
          disabled={!into || preview !== undefined}
          title={
            into ? `Put this answer at the end of ${noteWords(into)}` : "Open a note to put it in"
          }
          onMouseDown={keepFocus}
          onClick={() => void show()}
        >
          {into ? `Put in ${noteWords(into)}` : "Put in a note"}
        </button>
        {bridgeOn ? (
          <button
            type="button"
            title="See exactly what will be copied, then paste it into ChatGPT, Claude, Gemini or Copilot"
            onMouseDown={keepFocus}
            onClick={(e) => {
              setNote(undefined);
              openHandover({ ask: thread }, e.currentTarget);
            }}
          >
            Continue in another AI
          </button>
        ) : (
          <button type="button" onMouseDown={keepFocus} onClick={() => void toClaude()}>
            Continue in Claude
          </button>
        )}
      </div>
      {note ? <p className="ask-hint">{note}</p> : null}
    </div>
  );
}

/**
 * Ask a follow-up: a box under the answer, focused once the answer is in. Enter asks; Escape goes
 * back to the search, as from the answer; every other key stays in the box.
 */
function FollowUpBox({
  text,
  onText,
  withKnowledge,
  onKnowledge,
  onAsk,
  notice,
  held,
  firstTurn,
  busy,
}: {
  text: string;
  onText: (t: string) => void;
  withKnowledge: boolean;
  onKnowledge: (on: boolean) => void;
  onAsk: () => void;
  notice: string | undefined;
  /** The notice is a hold by the check past Ask's wait: Ask again asks this follow-up again. */
  held?: boolean;
  /** Said once, on a thread's first answer: what is remembered and what a follow-up sends. */
  firstTurn: boolean;
  /** A follow-up is being answered: the box keeps the focus, and waits. */
  busy: boolean;
}) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => box.current?.focus({ preventScroll: true }), []);
  return (
    <div className="ask-follow">
      <div className="ask-follow-row">
        <input
          ref={box}
          className="ask-follow-input"
          value={text}
          aria-label="Ask a follow-up"
          placeholder="Ask a follow-up"
          spellCheck={false}
          readOnly={busy}
          onChange={(e) => onText(e.target.value)}
          onKeyDown={(e) => {
            // Escape goes back, and Up and Down move through the sources, as from the answer.
            if (e.key === "Escape" || e.key === "ArrowUp" || e.key === "ArrowDown") return;
            // With nothing typed, Enter and Shift-Enter open or peek at the source chosen.
            if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !text.trim()) return;
            // Every other key stays in the box: the search box's keys are not for it.
            e.stopPropagation();
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
              e.preventDefault();
              if (!busy) onAsk();
            }
          }}
        />
        <button
          type="button"
          className="bar-new"
          disabled={busy || !text.trim()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onAsk}
        >
          Ask
        </button>
      </div>
      {notice ? <p className="edit-notice">{notice}</p> : null}
      {notice && held && !busy && text.trim() ? (
        <div className="bar-actions">
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={onAsk}>
            Ask again
          </button>
        </div>
      ) : null}
      {/* A switch, as Settings draws one: a checkbox here would look like a task (Desk's
          consistency sweep, 22 November 2026). */}
      <label className="ask-follow-switch">
        <input
          type="checkbox"
          role="switch"
          className="settings-toggle"
          aria-checked={withKnowledge}
          checked={withKnowledge}
          onChange={(e) => onKnowledge(e.target.checked)}
        />
        Also what Claude knows
      </label>
      {firstTurn && !busy ? (
        <p className="ask-hint">
          Conversations are kept on this computer for 7 days, and in its encrypted backup. A
          follow-up sends your question, the conversation so far and the notes it may use to Claude.
        </p>
      ) : null}
    </div>
  );
}

/** Where Ask's words go, said once in this browser before the first Ask (docs/ask-check-plan.md, part 1). */
const whereAskGoes = (name: string) =>
  `Your question and matching notes go to ${name}. Pompom leaves private notes out.`;
/** Who answers, said under the chosen Ask row once the longer line has been said. */
const whoAnswers = (name: string) =>
  `${name} answers. Your question and matching notes go to ${name}.`;

/** Kept in this page's own storage: a thing of one screen, not a setting. */
const TOLD_WHERE = "pompom.ask.told-where";
function askToldWhere(): boolean {
  try {
    return localStorage.getItem(TOLD_WHERE) === "1";
  } catch {
    return false;
  }
}
function markAskToldWhere(): void {
  try {
    localStorage.setItem(TOLD_WHERE, "1");
  } catch {
    // Not kept: the line shows again next time, which is harmless.
  }
}

/** Answer, or the search results that came with it. */
function AskTabs({
  tab,
  notes,
  onTab,
  onNew,
}: {
  tab: "answer" | "notes";
  notes: number;
  onTab: (t: "answer" | "notes") => void;
  /** A conversation is shown: New question clears it, as the bar would keep it otherwise. */
  onNew?: (() => void) | undefined;
}) {
  return (
    <div className="ask-tabs">
      {/* The two tabs alone: New question is a button beside them, not a third tab. */}
      <div className="ask-tab-pair" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "answer"}
          className={tab === "answer" ? "ask-tab active" : "ask-tab"}
          onClick={() => onTab("answer")}
        >
          Answer
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "notes"}
          className={tab === "notes" ? "ask-tab active" : "ask-tab"}
          onClick={() => onTab("notes")}
        >
          Search results, {notes}
        </button>
      </div>
      {onNew ? (
        <button
          type="button"
          className="ask-new"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onNew}
        >
          New question
        </button>
      ) : null}
    </div>
  );
}
