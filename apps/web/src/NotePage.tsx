import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { fileEmbed } from "../../../packages/core/src/links/file-link.ts";
import { dayPlaces, withoutCodes } from "../../../packages/core/src/tasks/shown-words.ts";
import { AgentNoteLine } from "./AgentNoteLine.tsx";
import { AgentPropertiesLine } from "./AgentPropertiesLine.tsx";
import { AliasLine } from "./AliasLine.tsx";
import { AroundNote } from "./AroundNote.tsx";
import {
  CommandFailed,
  call,
  forgetRenders,
  indexProgress,
  type Links,
  type Rendered,
  type SearchResult,
} from "./api.ts";
import { countOpen } from "./atHand.ts";
import { groupByNote } from "./backlinkGroups.ts";
import { Breakable } from "./breakable.tsx";
import { takeBroughtFrom } from "./brought.ts";
import { Contents, type ContentsRow, type Resume } from "./Contents.tsx";
import { lightRowIn, parseRow, rowInText, rowRanges } from "./citedRow.ts";
import { clippedFrom } from "./clippedFrom.ts";
import { useContentsSlot } from "./contentsSlot.ts";
import { countMark } from "./countSource.ts";
import { editedWords } from "./editedWords.ts";
import type { LinkHeading, LinkTarget } from "./editor.ts";
import { type Notice, PRIVATE_AGAIN, restoreDeleted } from "./fileActions.ts";
import { inPrivate, PRIVATE_FOLDER } from "./filesGroup.ts";
import { GUIDELINES_FILE, GUIDELINES_LINE, isGuidelines } from "./guidelines.ts";
import { HoverPreview, loadPreview } from "./HoverPreview.tsx";
import { openHandover } from "./handover.ts";
import { Magnifier } from "./icons.tsx";
import { keepPlaceAbove } from "./keepPlace.ts";
import { keysHere } from "./keysHere.ts";
import { useLeft } from "./leftColumn.ts";
import { ownsDaysSection } from "./live/daysSection.ts";
import { drafts } from "./live/drafts.ts";
import type { FactSource, KeyRow, TagRow, ValueRow } from "./live/factMenus.ts";
import { forgetKept } from "./live/kept.ts";
import {
  type AgentProperties,
  type Heading,
  type LiveControl,
  LiveEditor,
  openingRender,
} from "./live/LiveEditor.tsx";
import { carrySeen } from "./live/margin.ts";
import { newRowsGone } from "./live/newRowWatch.ts";
import { sameOutline } from "./live/sections.ts";
import { noteLength } from "./live/selectionBar.ts";
import {
  moveToPrivate,
  notThisNote,
  PRIVATE_ASK,
  PRIVATE_OFFER,
  type PrivateOffer,
  stillOffered,
} from "./live/tablePrivate.ts";
import {
  endFollow,
  followingFrom,
  followingTo,
  followMovedElsewhere,
  followNote,
  type Moved,
  type MoveQuestion,
  showingNote,
  takeWaitingMove,
  useMoved,
  useMoveHold,
} from "./Move.tsx";
import { type BlockMoved, type BlockToMove, MoveBlockPanel } from "./MoveBlock.tsx";
import { signal } from "./mascot/signals.ts";
import { drawDiagrams } from "./mermaid.ts";
import { dropNoteFiles, noteFilesFirst, useNoteFiles } from "./NoteFiles.tsx";
import { NoteMenu } from "./NoteMenu.tsx";
import {
  FolderButton,
  type FolderControl,
  HistoryPanel,
  type Hold,
  NoteHeading,
  NoteIconButton,
  TrashButton,
} from "./NoteTools.tsx";
import { Opening } from "./Opening.tsx";
import { noteInUsualAccents } from "./otherAccents.ts";
import { PinButton } from "./PinButton.tsx";
import { lightWords } from "./peekWords.ts";
import { keepPrintCopy } from "./printCopy.ts";
import { Rail } from "./Rail.tsx";
import { RelatedNotes } from "./RelatedNotes.tsx";
import { againAfter, linksAskedAgain } from "./readAgain.ts";
import { carryNote, findResting, isLong, keepResting, readResting } from "./resume.ts";
import {
  atNote,
  cameBack,
  closePreview,
  dayName,
  leaveTo,
  MOVE_ANSWERED,
  moveInPlace,
  nameNotOpened,
  noteHref,
  parseRoute,
  withoutPreview,
} from "./route.ts";
import { Hold as SettleHold } from "./settle.ts";
import { touchOnly } from "./touchOnly.ts";
import type { TypedBefore } from "./typed-ahead.ts";
import { typedFollow } from "./typed-into.ts";
import { usePiece } from "./usePiece.ts";
import { printPage } from "./windowPrint.ts";
import { windowTitle } from "./windowTitle.ts";
import { takeWrite } from "./writeNext.ts";

/** How long the window keeps a note's name while the note is read again after a change. */
const NAME_KEPT_MS = 1000;

const titleOf = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
/** A note's name in a list of notes: a daily note's is its day, "Mon 19 Oct", as its links read. */
const nameOf = (path: string) => dayName(path) ?? titleOf(path);

/** What the page of a note the index has not read yet says, with how far Pompom has read. */
function readingLine(p: { indexing: boolean; done: number; total: number } | undefined): string {
  return p?.indexing && p.total > 0
    ? `Pompom is still reading your notes (${p.done.toLocaleString("en-GB")} of ${p.total.toLocaleString("en-GB")}). Backlinks, search and Related may miss this note until then.`
    : "Pompom has not read this note yet. Backlinks, search and Related may miss it until then.";
}

/** A note to read beside the one open: its start, with Open and Close. */

/**
 * The names of a note's properties, leaving out Pompom's own, which are not news: the note's id,
 * and the record that its "Echoes from your daily notes" section is Pompom's (night filing).
 */
function propertyNames(text: string | undefined): string[] {
  const fm = text ? /^---\r?\n([\s\S]*?)\r?\n---(?=\r?\n|$)/.exec(text) : null;
  return [...(fm?.[1] ?? "").matchAll(/^([^\s:#][^:]*):/gm)]
    .map((m) => (m[1] ?? "").trim())
    .filter((n) => n !== "id" && n !== "days_section");
}

/** A note read beside the page, in its side rail. */
export function Peek({ path, words, row }: { path: string; words?: string; row?: string }) {
  const [shown, setShown] = useState<Rendered | undefined>();
  const [missing, setMissing] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  // The note the rendering shown is of.
  const shownFor = useRef<string | undefined>(undefined);
  // An Ask citation's words lit and scrolled to, where the note holds them exactly once (part B).
  // Only on this note's own text: for one render after the address changes, the last note shows.
  // A table's row: its cells lit by their place in the row, so a value repeated in another row is
  // still lit where it was cited (docs/ask-tables-plan.md, step 3); the words otherwise.
  useLayoutEffect(() => {
    const el = body.current;
    if (!el || !shown || shownFor.current !== path || (!words && !row)) return;
    const asked = parseRow(row);
    // The row as answered, where it is now (Codex review: rows swapped or moved since). A row no
    // longer there lights nothing, not even its words elsewhere.
    const lines = shown.source?.text.split("\n").map((l) => l.replace(/\r$/, ""));
    const cited = asked?.hash ? (lines ? rowInText(asked, lines) : null) : asked;
    if (asked && !cited) return;
    const ranges = cited ? rowRanges(el, cited) : null;
    if (ranges) return lightRowIn(el, ranges);
    return words ? lightWords(el, words) : undefined;
  }, [shown, words, row, path]);
  useEffect(() => {
    let live = true;
    setShown(undefined);
    setMissing(false);
    loadPreview(path).then(
      (r) => {
        if (!live) return;
        shownFor.current = path;
        setShown(r);
      },
      () => live && setMissing(true),
    );
    return () => {
      live = false;
    };
  }, [path]);
  return (
    <section className="peek" aria-label="Preview">
      <h2 className="rail-title">Preview</h2>
      <div className="peek-card">
        {missing ? (
          <p className="rail-empty">That note is not there.</p>
        ) : shown ? (
          <>
            <h3 className="peek-title">{shown.title}</h3>
            {/* Sanitised by the core renderer, as every note is. */}
            <div
              ref={body}
              className="peek-body"
              // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitised by the core renderer
              dangerouslySetInnerHTML={{ __html: shown.html }}
            />
          </>
        ) : (
          <Opening key={path} className="rail-empty" />
        )}
        <div className="peek-actions">
          <a className="peek-button" href={noteHref(path)}>
            Open
          </a>
          <a
            className="peek-button"
            href={withoutPreview()}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              closePreview();
            }}
          >
            Close
          </a>
        </div>
      </div>
    </section>
  );
}

/** A note's text over this many characters is long: its words are shown before the rest is asked. */
const LONG_TEXT = 20_000;

/** Resolves once the editor shows the note's words (LiveEditor says so on the page), or after 3 s. */
function wordsShown(path: string, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    const from = performance.now();
    const look = () => {
      if (
        signal.aborted ||
        document.body.dataset.noteShown === path ||
        performance.now() - from > 3000
      )
        return done();
      setTimeout(look, 16);
    };
    look();
  });
}

/** A row in Backlinks shows at most this many of its cells: a wide table stays a calm card. */
const PAIRS_SHOWN = 6;
/** Unlinked mentions by the note they are in, in the order found, each passage once. */
function mentionsByNote(mentions: Links["unlinked"]): [string, Links["unlinked"]][] {
  const groups = new Map<string, Links["unlinked"]>();
  for (const m of mentions) {
    const passages = groups.get(m.from) ?? [];
    if (!passages.some((p) => p.text === m.text && p.line === m.line)) passages.push(m);
    groups.set(m.from, passages);
  }
  return [...groups];
}

/**
 * Which marked names in a backlink's words read as this daily note's day: the words hold a link
 * as its target written ("2026-10-20", "Daily/2026-10-20"), which is drawn as the day. Only when
 * every place the words say it is one of the links here, with no label or heading of its own, so
 * a date typed as words is never changed (review, 20 October 2026).
 */
function dayForms(text: string, raws: string[], names: string[]): Set<string> {
  const links = new Map<string, { all: number; plain: number }>();
  for (const raw of raws) {
    if (raw.includes("|")) continue;
    const form = raw.replace(/[#^].*$/, "").toLowerCase();
    const n = links.get(form) ?? { all: 0, plain: 0 };
    n.all++;
    if (!/[#^]/.test(raw)) n.plain++;
    links.set(form, n);
  }
  const said = new Map<string, number>();
  splitNames(text, names).forEach((p, i) => {
    if (i % 2 === 1) said.set(p.toLowerCase(), (said.get(p.toLowerCase()) ?? 0) + 1);
  });
  const forms = new Set<string>();
  for (const [form, n] of links) if (n.plain === n.all && said.get(form) === n.all) forms.add(form);
  return forms;
}

/** Words split at each name, the names at odd places; the longest name first, so it is whole. */
function splitNames(text: string, names: string[]): string[] {
  const escaped = names
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!escaped.length) return [text];
  return text.split(new RegExp(`(${escaped.join("|")})`, "giu"));
}

/**
 * Notes to offer after `[[`, from search. A note is linked by its name; where two found notes share
 * a name, both are linked by their path, so the link reaches the one chosen.
 */
export async function findLinkTargets(query: string): Promise<LinkTarget[]> {
  const { results } = await call<{ results: SearchResult[] }>("search", { query, limit: 8 });
  const names = new Map<string, number>();
  for (const r of results)
    names.set(r.title.toLowerCase(), (names.get(r.title.toLowerCase()) ?? 0) + 1);
  return results.map((r) => {
    const shared = (names.get(r.title.toLowerCase()) ?? 0) > 1;
    return {
      target: shared ? r.path.replace(/\.md$/i, "") : r.title,
      ...(r.folder ? { detail: r.folder } : {}),
    };
  });
}

/**
 * The headings of the note a link's name reaches from the note being written (its words as they are
 * now, so its privacy counts its unsaved changes), for the `[[Note#` menu: none when that note is
 * private and this one is not. Fails when the name reaches no note, so the menu asks again.
 */
export async function findLinkHeadings(
  link: string,
  from: string,
  fromText: string,
): Promise<LinkHeading[]> {
  const o = await call<{ headings: LinkHeading[] }>("note headings", { link, from, fromText });
  return o.headings;
}

/**
 * The tag and property menus' rows from core, for the note at `path()` (docs/completion-plan.md,
 * 15.2); its words now are sent when a row is taken (its privacy counts unsaved changes) and with
 * each tag menu (with where the tag being typed is).
 */
export function factSource(path: () => string): FactSource {
  const note = () => path();
  const withText = (text?: string) => (text === undefined ? {} : { text });
  return {
    tags: async (start, limit, text, typing) =>
      (
        await call<{ tags: TagRow[] }>("tags list", {
          start,
          limit,
          note: note(),
          ...withText(text),
          ...(typing ? { typing } : {}),
        })
      ).tags,
    keys: async (start, limit, text) =>
      (
        await call<{ keys: KeyRow[] }>("properties keys", {
          start,
          limit,
          note: note(),
          ...withText(text),
        })
      ).keys,
    values: async (key, start, limit, text) =>
      (
        await call<{ values: ValueRow[] }>("properties values", {
          key,
          start,
          limit,
          note: note(),
          ...withText(text),
        })
      ).values,
  };
}

/** Store a pasted or dropped file in Attachments, and return the markdown that embeds it. */
export async function attachFile(file: File): Promise<string> {
  if (file.size > 50 * 1024 * 1024) throw new Error("it is over 50 MB");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  // A screenshot pasted from the clipboard has no useful name of its own.
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");
  const ext = file.type.startsWith("image/") ? `.${file.type.slice(6).replace("jpeg", "jpg")}` : "";
  const name =
    file.name && file.name !== "image.png" ? file.name : `Pasted image ${stamp}${ext || ".png"}`;
  const { path, link } = await call<{ path: string; link?: string }>("attach", {
    name,
    data: btoa(binary),
  });
  return link ?? fileEmbed(path);
}

/** The note's name, wherever it appears in a backlink's paragraph, marked. */
/** How much of a paragraph the rail shows: enough to read the link in its place. */
const AROUND = 220;

/**
 * A paragraph from another note, cut to about AROUND characters around the first place this note
 * is named, so a long paragraph or a table never fills the rail; "…" says where it was cut.
 */
function around(text: string, names: string[]): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= AROUND) return flat;
  const lower = flat.toLowerCase();
  const hit = Math.max(
    0,
    Math.min(
      ...names
        .filter(Boolean)
        .map((n) => lower.indexOf(n.toLowerCase()))
        .filter((i) => i >= 0),
      flat.length,
    ),
  );
  let start = Math.max(0, Math.min(hit - AROUND / 3, flat.length - AROUND));
  let end = Math.min(flat.length, start + AROUND);
  // Cut at spaces where there is one near, so no word is halved.
  if (start > 0) start = flat.indexOf(" ", start) + 1 || start;
  if (end < flat.length)
    end = flat.lastIndexOf(" ", end) > start ? flat.lastIndexOf(" ", end) : end;
  return `${start > 0 ? "… " : ""}${flat.slice(start, end)}${end < flat.length ? " …" : ""}`;
}

function Marked({
  text: whole,
  names,
  as,
}: {
  text: string;
  names: string[];
  /** What a marked name reads as, by its lowercased words: a link here, read as this day. */
  as?: { day: string; forms: Set<string> };
}) {
  const text = useMemo(() => around(whole, names), [whole, names]);
  const parts = useMemo(() => splitNames(text, names), [text, names]);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts of one fixed string
          <mark key={i}>{as?.forms.has(p.toLowerCase()) ? as.day : p}</mark>
        ) : (
          // A link to a daily note other than this one, said as its day.
          dayPlaces(p)
        ),
      )}
    </>
  );
}

export function NotePage({
  path,
  at,
  peek,
  words,
  hl,
  pic,
  row,
  changes,
  heading,
  compact = false,
  after,
  typedBefore,
  opening,
  railTop,
  peekFirst,
  focus,
  onEdit,
  onGone,
  keepAction,
  unsaved,
}: {
  path: string;
  at?: string;
  /** Another note to read beside this one, at the top of the side rail. */
  peek?: string;
  /** An Ask citation's words, lit in the peek. */
  words?: string;
  /** Words a search matched, marked in the note. */
  hl?: string[];
  /** A picture in the note whose words a search found: scrolled to, with its lines outlined. */
  pic?: string;
  /**
   * A table's row an Ask citation rests on (citedRow.ts): the peek's when there is one, otherwise
   * this note's, in view with its cited cells lit (docs/ask-tables-plan.md, step 3).
   */
  row?: string;
  changes: { version: number; history?: number; last?: { all?: boolean; paths?: string[] } };
  /** Shown instead of the note's own title and tools, as Today shows its daily note. */
  /** Shown instead of the note's own heading; given the action that edits the whole note. */
  heading?: ReactNode | ((menu: ReactNode, trash: ReactNode, icon: ReactNode) => ReactNode);
  /** The note alone: no contents, no side rail, no tags line. */
  compact?: boolean;
  /** Shown after the note's text, inside its card. */
  after?: ReactNode;
  /** Words typed before the note was there, for its editor (typed-ahead.ts). */
  typedBefore?: TypedBefore;
  /** Shown until the note is read, in place of "Opening…": the page it was made under. */
  opening?: ReactNode;
  /** Shown first in the side rail, such as the day's Do card. */
  railTop?: ReactNode;
  /** The peek above `railTop`, as on Today, where the To do card heads the rail. */
  peekFirst?: boolean;
  /** Put the cursor in the note when it opens, as on a note page; Today asks for it when it started the note. */
  focus?: boolean;
  /** Each change to the note's text in its editor: typed, pasted, dropped or undone. */
  onEdit?: () => void;
  /**
   * Told when the note is found gone from its path with no unsaved words in its editor, instead of
   * the page saying "There is no note": Today shows the empty day then (Rail's leave-guard sweep,
   * finding 9, 8 December 2026). Gone from under unsaved words, the page keeps them as before.
   */
  onGone?: () => void;
  /**
   * Beside "Not saved: this note is no longer at ...", one action that writes the kept words back,
   * on a click and never by itself: Today's "Save them as this day's note again" (Desk, 8 December
   * 2026: Today is where you write without deciding where things go).
   */
  keepAction?: {
    label: string;
    /** `stillHere`: whether the editor the words came from is still the one on the page. */
    run: (text: string, stillHere: () => boolean) => Promise<unknown>;
  };
  /**
   * Set to a question the page answers at any moment: are there words in its editor not yet saved?
   * Today asks it when its day goes missing, and holds the page only then (Opus review, 8 December
   * 2026: holding on every disappearance left a blank page after an Undo of an agent's note).
   */
  unsaved?: { current: (() => boolean) | undefined };
}) {
  /** Today and a day's page have the To do card above Backlinks: its tasks are not said twice. */
  const withoutTodo = railTop !== undefined;
  const [note, setNote] = useState<Rendered | undefined>();
  // Just brought in from outside the vault: said once in the top line, until the note is next
  // opened (3 December 2026). A peek or a card never takes it.
  const [brought, setBrought] = useState<{ path: string; from: string }>();
  const ownTopLine = !compact && !heading;
  // Taken once per opening: an effect run twice (React's strict mode) finds it here, not gone.
  const broughtTaken = useRef<{ path: string; from?: string }>(undefined);
  useEffect(() => {
    if (!ownTopLine) return;
    if (broughtTaken.current?.path !== path)
      broughtTaken.current = { path, from: takeBroughtFrom(path) };
    const from = broughtTaken.current.from;
    setBrought(from ? { path, from } : undefined);
  }, [path, ownTopLine]);
  // At hand counts this note as opened after 5 seconds in front, or at its first save; a note
  // shown alone (a peek, a card) is not an open (docs/at-hand-plan.md, section 3).
  const shown = note?.path === path;
  const counting = useRef<{ stop: () => void; saved: () => void } | undefined>(undefined);
  const movingNow = useRef<() => boolean>(() => false);
  useEffect(() => {
    if (compact || !shown) return;
    // Not at the path a move is taking it from (its first save may land where it went before the
    // page follows): the page at its new path counts it (cloud runs, 17-18 November 2026).
    const c = countOpen(
      "note",
      path,
      () => path,
      () => movingNow.current(),
    );
    counting.current = c;
    return () => {
      c.stop();
      counting.current = undefined;
    };
  }, [path, compact, shown]);
  /** The address the note in hand was loaded for. */
  const loadedFor = useRef<string | undefined>(undefined);
  // Which question for backlinks was asked last, and which answer shows: a newer answer replaces
  // an older one, never the other way round.
  const linksAsked = useRef(0);
  const linksShown = useRef(0);
  // A note already shown has at most one question for its backlinks under way. Changes while it
  // waits are not dropped and not piled up: it is asked once more when the answer comes, so a
  // stream of changes elsewhere neither keeps the answer from showing nor fills the connections a
  // save needs.
  const linksFlight = useRef<{ path: string; seq: number; answer: Promise<Links> } | undefined>(
    undefined,
  );
  const linksAgain = useRef(false);
  useEffect(
    () => () => {
      linksFlight.current = undefined;
    },
    [],
  );
  /** The note on screen, by its own path: another that has come to answer to its name is not it. */
  const shownNote = useRef<string | undefined>(undefined);
  /** Which opening of a note this is: an answer asked for in an earlier one is not shown. */
  const visit = useRef(0);
  const takeLinks = (p: string, seq: number, l: Links) => {
    if (seq < linksShown.current || changing.current || leftForMove.current === p) return;
    if (loadedFor.current !== p || lastPath.current !== p) return;
    // The note went as it opened, and a namesake answered (Codex, 13 December 2026).
    if (l.note !== shownNote.current) return;
    linksShown.current = seq;
    setLinks(l);
  };
  const askLinks = (p: string): { seq: number; answer: Promise<Links> } => {
    const now = linksFlight.current;
    if (now?.path === p) {
      linksAgain.current = true;
      return now;
    }
    const flight = {
      path: p,
      seq: ++linksAsked.current,
      // An answer that never comes (a connection stuck through sleep) gives the slot up.
      answer: call<Links>(
        "links",
        { note: p, mentions: false, withoutTodo },
        AbortSignal.timeout(10_000),
      ),
    };
    linksFlight.current = flight;
    linksAgain.current = false;
    flight.answer.then(
      (l) => takeLinks(p, flight.seq, l),
      () => {},
    );
    const done = () => {
      if (linksFlight.current !== flight) return;
      linksFlight.current = undefined;
      if (!linksAgain.current || changing.current || leftForMove.current === p) return;
      if (loadedFor.current === p && lastPath.current === p) askLinks(p);
    };
    flight.answer.then(done, done);
    return flight;
  };
  const [links, setLinks] = useState<Links | undefined>();
  const [mentions, setMentions] = useState<Links["unlinked"] | undefined>();
  /**
   * A mention just linked from the rail (23 November 2026, "no Link"): its change, undone by
   * the Undo beside it or one Cmd-Z there; `for` is the note it links to, so it shows only there.
   */
  const [linkedMention, setLinkedMention] = useState<
    { for: string; from: string; words: string; change: number } | undefined
  >();
  const [mentionProblem, setMentionProblem] = useState<string | undefined>();
  const [linkingMention, setLinkingMention] = useState<string | undefined>();
  /** The note's unlinked mentions read again, after a Link or its Undo. */
  const reloadMentions = (path: string) => {
    const asked = visit.current;
    return call<Links>("links", { note: path, mentions: true, limit: 1 }).then(
      (m) => {
        if (loadedFor.current === path && visit.current === asked && m.note === shownNote.current)
          setMentions(m.unlinked);
      },
      () => {},
    );
  };
  const mentionUndo = useRef<HTMLButtonElement>(null);
  /**
   * The change whose Undo takes the focus once it is drawn. Focused after React commits it, never
   * from a frame callback: under load a frame can come before the render, the Undo is not there
   * yet, and the focus stays on the passage's Link that leaves (Linux, 26 November 2026).
   */
  const focusMentionUndo = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (linkedMention === undefined || focusMentionUndo.current !== linkedMention.change) return;
    if (!mentionUndo.current) return;
    focusMentionUndo.current = undefined;
    if (mentionFocusFree()) mentionUndo.current.focus();
  });
  /** Where the focus goes back to when the control holding it leaves: the section's title. */
  const mentionsTitle = useRef<HTMLHeadingElement>(null);
  /**
   * Whether an answer may move the focus: only while it is on nothing, or still in the mentions.
   * Someone who went on to write keeps the keys, or a space would press Undo (rule 15).
   */
  const mentionFocusFree = () => {
    const on = document.activeElement;
    return !on || on === document.body || !!mentionsTitle.current?.closest("section")?.contains(on);
  };
  const [undoingMention, setUndoingMention] = useState(false);
  const [error, setError] = useState<string | undefined>();
  /** The note is not at this address: the page offers to look for its name. */
  const [find, setFind] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  /** A message about editing: a save refused, or a note that can only be edited whole. */
  const [notice, setNotice] = useState<string | undefined>();
  /** Words kept on screen after the note went from under them, for `keepAction`. */
  const [kept, setKept] = useState(false);
  /** While `keepAction` runs: one click makes one note. */
  const [keeping, setKeeping] = useState(false);
  // A note the index has not read yet (a big vault's first build) opens from its file, and the
  // page says how far Pompom has read (docs/save-wait-step3-plan.md, Part D).
  const [reading, setReading] = useState<{ indexing: boolean; done: number; total: number }>();
  const unread = note?.unread === true;
  // Asked again every few seconds while the page shows it, since a whole check says nothing until
  // it ends; a note opened next starts without the last one's count (review).
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new note starts afresh
  useEffect(() => {
    setReading(undefined);
    if (!unread) return;
    let live = true;
    const ask = () =>
      void indexProgress().then((p) => {
        if (live) setReading(p);
      });
    ask();
    const every = setInterval(ask, 3000);
    return () => {
      live = false;
      clearInterval(every);
    };
  }, [unread, path]);
  /** The note's text and hash as last read or saved: every save is checked against it. */
  const base = useRef<{ text: string; hash: string } | undefined>(undefined);
  /** The note and place last scrolled to, so a redraw of the same note keeps the page still. */
  const shownPlace = useRef<string | undefined>(undefined);
  /** The note's new path while the page follows a rename or a move of it. */
  const followedTo = useRef<string | undefined>(undefined);
  /** A block just moved, so its handle stays on it after the note is drawn again. */
  const _moved = useRef<
    { path: string; index: number; mouse: { x: number; y: number } | undefined } | undefined
  >(undefined);
  const [reload, setReload] = useState(0);
  /** Undoing a move asked first, because moving back changes how private the note is. */
  const [undoAsk, setUndoAsk] = useState<
    { becomes: "public" | "private"; token: string } | undefined
  >();
  /** Opened to be written in (just made): asked once per note opened. */
  const opened = useRef<{ path: string; write: boolean }>(undefined);
  if (opened.current?.path !== path) opened.current = { path, write: takeWrite(path) };
  const openedToWrite = opened.current.write;
  /**
   * The note is one page, at rest or being written in (docs/one-page-plan.md); Reading has gone.
   * For the consistency test alone, the server's render of the note can be shown in the note's
   * place, set as every server render is (`pompomShowRender`, below): the render held to the note.
   */
  const [shownRender, setShownRender] = useState(false);
  const mode: "live" | "reading" = shownRender ? "reading" : "live";
  useEffect(() => {
    const w = window as unknown as { pompomShowRender?: (on: boolean) => void };
    w.pompomShowRender = (on) => setShownRender(on);
    return () => {
      delete w.pompomShowRender;
    };
  }, []);
  const live = compact || mode === "live";
  const modeNow = useRef(mode);
  modeNow.current = compact ? "live" : mode;
  const lastHistoryVersion = useRef(0);
  // The editor is kept while its own note is moved or renamed, and made anew for any other note.
  const editorKey = useRef(path);
  const lastPath = useRef(path);
  if (lastPath.current !== path) {
    if (!followingTo(path)) editorKey.current = path;
    lastPath.current = path;
  }
  const left = useLeft();
  const slotEl = useContentsSlot();
  /** The editor's own headings, by line, for the contents panel while editing. */
  const [liveHeads, setLiveHeadsState] = useState<Heading[]>([]);
  // The note's icon as the editor reads it, and whether emoji is on (docs/emoji-plan.md, section 6).
  const [noteIcon, setNoteIcon] = useState<string | undefined>();
  /** The icon as the editor has it, and whose: ahead of the last answer while one is being set. */
  const [iconOf, setIconOf] = useState<{ path: string; icon: string | undefined }>();
  /** The agents' property changes the margin last reported, for the note it reported them on. */
  const [agentProps, setAgentProps] = useState<{
    path: string;
    shown: AgentProperties;
    hold: boolean;
  }>();
  /** The note written in since it opened: a line drawn now holds the place (keepPlace.ts). */
  const propsWritten = useRef<string | undefined>(undefined);
  const pathRef = useRef(path);
  pathRef.current = path;
  // Opened anew: not written in yet.
  useEffect(() => {
    if (propsWritten.current !== path) propsWritten.current = undefined;
  }, [path]);
  /** The note whose Edit properties is open: the line under the title hides meanwhile. */
  const [propsOpen, setPropsOpen] = useState<string>();
  const emojiOn = usePiece("emoji");
  // The tab's title carries the icon: "🚀 Rocket notes · Pompom". Today names its own tab. This is
  // the one place a note's page names it: a Private note never does, nor one whose privacy is not
  // known (not read yet, or it could not be).
  // So only what the last answer about this very path said, and nothing once an answer fails.
  const [named, setNamed] = useState<{ path: string; title: string; icon?: string | null }>();
  /** Running while a note shown is read again: when it ends first, the window names it no more. */
  const unsure = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(unsure.current), []);
  const name = named?.path === path && !error ? named : undefined;
  const tabTitle = name?.title;
  const tabIcon =
    emojiOn && name ? ((iconOf?.path === path ? iconOf.icon : name.icon) ?? undefined) : undefined;
  const namesTab = heading === undefined;
  useLayoutEffect(() => {
    if (namesTab) document.title = windowTitle(tabTitle, tabIcon);
  }, [namesTab, tabTitle, tabIcon]);
  const liveHeadsNow = useRef<Heading[]>([]);
  /**
   * The editor's headings, told on every edit: the page is drawn again only when they differ, so a
   * key typed in a paragraph costs the page nothing and no update can loop on the editor's listener.
   */
  /** Moves on after a pause in typing and on each save: when the length bars are measured again. */
  const [tick, setTick] = useState(0);
  const pause = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The page is unsettled until the bars are measured again (settle.ts).
  const measuring = useRef<SettleHold | null>(null);
  measuring.current ??= new SettleHold("measure");
  const pauseSoon = useCallback(() => {
    clearTimeout(pause.current);
    measuring.current?.hold();
    pause.current = setTimeout(() => {
      measuring.current?.release();
      setTick((n) => n + 1);
    }, 700);
  }, []);
  useEffect(
    () => () => {
      clearTimeout(pause.current);
      measuring.current?.release();
    },
    [],
  );
  if (unsaved) unsaved.current = () => liveControl.current?.unsaved() ?? false;
  const goneNow = useRef(onGone);
  goneNow.current = onGone;
  const editedNow = useRef(onEdit);
  editedNow.current = onEdit;
  const onTextEdit = useCallback(() => {
    propsWritten.current = pathRef.current;
    pauseSoon();
    editedNow.current?.();
  }, [pauseSoon]);
  const setLiveHeads = useCallback(
    (next: Heading[]) => {
      const was = liveHeadsNow.current;
      // Lines and positions are not compared: they move with every new line, and Contents asks the
      // editor for them when it needs them.
      if (sameOutline(was, next)) {
        liveHeadsNow.current = next;
        return;
      }
      liveHeadsNow.current = next;
      setLiveHeadsState(next);
      // The first headings of a note: its length bars are measured now; after that, on a pause.
      if (was.length === 0) setTick((n) => n + 1);
      else pauseSoon();
    },
    [pauseSoon],
  );
  const liveControl = useRef<LiveControl | undefined>(undefined);
  /** The place kept in WebKit as what is above the text changes (keepPlace.ts). */
  const placeKept = useRef<(() => void) | undefined>(undefined);
  const keptBox = useCallback((el: HTMLDivElement | null) => {
    placeKept.current?.();
    placeKept.current = el ? keepPlaceAbove(el) : undefined;
  }, []);
  /** The trash's flow, started from the note menu's last row (header option A). */
  const trashOpener = useRef<(() => void) | undefined>(undefined);
  /** The folder box under the title, for the menu's Move to… and Make private. */
  const folderControl = useRef<FolderControl | undefined>(undefined);
  /** A rename or move is under way: the note is held still and the mode stays as it is. */
  const changing = useRef(false);
  /** The note was just moved or renamed away from this path by something here, and the page follows. */
  const movedAway = useRef(false);
  /** The editor's last save, made as it closes; the session's checkpoint waits for it. */
  const closing = useRef<Promise<void>>(Promise.resolve());
  /** A rename or move just made, which can be undone as one change. */
  const [renamed, setRenamed] = useState<{
    kind: "rename" | "move";
    from: string;
    to: string;
    change: number;
    links: number;
    becamePrivate?: boolean;
  }>();
  // A move made here or from the command bar: the line under the title offers Undo.
  useMoved(
    useCallback((m: Moved) => {
      carrySeen(m.from, m.to);
      carryNote(m.from, m.to);
      setRenamed({ kind: "move", ...m });
    }, []),
  );
  // The offer to move a note whose table holds document numbers into Private (tablePrivate.ts):
  // a whole-note question, shown with the note's notices under the title's line. A question its
  // Move asks (a name taken in Private) shows in its place.
  const [privateOffer, setPrivateOffer] = useState<{
    path: string;
    /** Which offer: an answer that comes for an earlier one (the note left and opened again
     * meanwhile) is let go. */
    id: number;
    question?: { message: string; answer: string; run: () => void };
    busy?: boolean;
  }>();
  const offerIds = useRef(0);
  /** An answer that came for this very offer: never applied to another, nor said after it went. */
  const forOffer = (
    id: number,
    next: Omit<NonNullable<typeof privateOffer>, "id"> | undefined,
    said?: string,
  ) =>
    setPrivateOffer((was) => {
      if (was?.id !== id) return was;
      if (said) setNotice(said);
      return next ? { ...next, id } : undefined;
    });
  /** A question Move from the offer asks (a name taken in Private), answered in its place. */
  const askPrivate = (at: string, id: number, q: MoveQuestion) =>
    forOffer(id, {
      path: at,
      question: {
        message: q.message,
        answer: q.answer,
        // Answered, the move goes on as the offer's own: its privacy question is not asked after.
        run: () =>
          void moveToPrivate(at, q.next).then(
            (again) => (again ? askPrivate(at, id, again) : forOffer(id, undefined)),
            (e: Error) => forOffer(id, { path: at }, e.message),
          ),
      },
    });
  /** Move from the offer: the note saved and looked at again first, bound to that version. */
  const movePrivate = async (at: string, id: number) => {
    forOffer(id, { path: at, busy: true });
    try {
      if (!(await liveControl.current?.flush()))
        throw new Error("Your latest edits could not be saved, so the note was not moved.");
      const expected = liveControl.current?.savedHash();
      if (!expected || !stillOffered(at)) return forOffer(id, undefined);
      const q = await moveToPrivate(at, { folder: "Private", expected });
      if (q) askPrivate(at, id, q);
      else forOffer(id, undefined);
    } catch (e) {
      forOffer(id, { path: at }, (e as Error).message);
    }
  };
  // A note left: its offer goes with it (the editor offers again when the note is drawn).
  useEffect(() => {
    setPrivateOffer((was) => (was && was.path === note?.path ? was : undefined));
  }, [note?.path]);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<PrivateOffer>).detail;
      setPrivateOffer((was) =>
        d.offer
          ? was?.path === d.path
            ? was
            : { path: d.path, id: ++offerIds.current }
          : was?.path === d.path
            ? undefined
            : was,
      );
    };
    window.addEventListener(PRIVATE_OFFER, on);
    return () => window.removeEventListener(PRIVATE_OFFER, on);
  }, []);
  // Which note is on screen, under which address: a move answered later follows it only while it
  // is still here. A move of this note answered after it was left offers its Undo now.
  // Only once the note loaded is the one this address asked for: just after the address changes,
  // the previous note is still in hand for a moment.
  const shownPath = note && loadedFor.current === path ? note.path : undefined;
  useEffect(() => {
    showingNote(path, shownPath);
    if (shownPath === undefined) return;
    const waited = takeWaitingMove(shownPath);
    if (waited) {
      carrySeen(waited.from, waited.to);
      carryNote(waited.from, waited.to);
      setRenamed({ kind: "move", ...waited });
    }
    return () => showingNote(path, undefined);
  }, [path, shownPath]);
  /** The note's hold, kept current each render, for a move from the command bar. */
  const holdNow = useRef<Hold | undefined>(undefined);
  /** Each move's hold has a turn of its own: only the latest one's release frees the note. */
  const holdTurn = useRef(0);
  /** Turns whose change was over while a newer one was still being asked for. */
  const turnsOver = useRef(new Set<number>());
  /** Changes that began with beforeChange, until their afterChange. */
  const heldTurns = useRef<{ turn: number; was: { turn: number; changing: boolean } }[]>([]);
  /** What each turn found when it was taken. */
  const turnBefore = useRef(new Map<number, { turn: number; changing: boolean }>());
  useMoveHold(path, holdNow);
  /** Related's list: dropped while on its way as a rename or move begins, asked again as it ends. */
  const stopRelated = useRef<{ stop: () => void; resume: () => void } | undefined>(undefined);
  /** This note was just moved to the trash. */
  const [trashed, setTrashed] = useState<{
    id: string;
    path: string;
    title: string;
    /** Undoing asked first: the question, its answer and what answering runs. */
    ask?: { message: string; answer: string; run: () => Promise<Notice | undefined> };
  }>();
  // A note in the bin: Back brings back nothing of its editor (after the editor kept it, closing).
  useEffect(() => {
    if (trashed) forgetKept(trashed.path);
  }, [trashed]);
  /** The row of Contents the window is at, by index in its list. */
  const [current, setCurrent] = useState(-1);
  /** The section last chosen in Contents, shown as the current one while the page rests there. */
  const chosenHead = useRef<number | undefined>(undefined);
  // Another note: the section chosen in the one before means nothing here (Stream E's review).
  // biome-ignore lint/correctness/useExhaustiveDependencies: path is the note that changed
  useEffect(() => {
    chosenHead.current = undefined;
  }, [path]);
  /** A block on its way to another note: the panel that picks where. */
  const [blockToMove, setBlockToMove] = useState<
    (BlockToMove & { top: number; left: number; fromContents?: HTMLElement }) | undefined
  >();
  /** A block just moved to another note, which can be undone as one change. */
  const [blockMoved, setBlockMoved] = useState<BlockMoved | undefined>();
  /** Undoing it asked first: the answer and the token it was asked with. */
  const [blockUndoAsk, setBlockUndoAsk] = useState<{ answer: string; token: string } | undefined>();
  // Another note: it opens ready to write in, and nothing of the previous one stays on screen
  // while this one loads. The editor saves what was typed in the previous one as it closes.
  useEffect(() => {
    // The note on screen was moved or renamed: the page follows it. Its editor stays, with the
    // cursor, the selection and the undo history, and carries on at the new path; the rest is
    // read again for the new path.
    if (followingTo(path)) {
      endFollow();
      // What shows the note's history and its page is told the new path at once, so nothing asks
      // for the old one while the page is read again.
      setNote((n) => (n ? { ...n, path } : n));
      // The same note under its new name: the page stays where it is, never back to the top.
      followedTo.current = path;
      changing.current = false;
      liveControl.current?.setLocked(false);
      // Renamed there and back, a render asked under this name before could be older than the words
      // and say a private note is public (Codex, 14 December 2026).
      forgetRenders();
      setRenamed((r) => (r && r.to === path ? r : undefined));
      setReload((n) => n + 1);
      return;
    }
    endFollow();
    signal({ text: undefined, title: undefined, private: undefined, conflict: false });
    // A rename or move that brought the page here is over.
    changing.current = false;
    // Come back to before the note gone to had answered: it opens afresh, its words first.
    loadedFor.current = undefined;
    shownNote.current = undefined;
    // What an earlier opening asked for is not this one's: neither its render, which could be older
    // than the words and say a private note is public, nor its backlinks (Codex, 13 December 2026).
    visit.current++;
    forgetRenders();
    linksFlight.current = undefined;
    linksShown.current = ++linksAsked.current;
    delete document.body.dataset.noteShown;
    setShownRender(false);
    setLiveHeads([]);
    base.current = undefined;
    setNote(undefined);
    // Back here before the next note answered: what was said of this one then is not known now.
    setNamed(undefined);
    clearTimeout(unsure.current);
    unsure.current = undefined;
    setLinks(undefined);
    setMentions(undefined);
    setTrashed(undefined);
    // What was said of the note left ("Not saved: this note is no longer at ...") is not this one's.
    setNotice(undefined);
    setKept(false);
    setRenamed((r) => (r && r.to === path ? r : undefined));
    setBlockToMove(undefined);
    setBlockMoved(undefined);
    setBlockUndoAsk(undefined);
  }, [path, setLiveHeads]);

  // Leaving a note ends its editing session: what was saved becomes a checkpoint in its history,
  // once the editor's last save, made as it closes, is in.
  useEffect(
    () => () => {
      // Moved away from this path (followed, renamed here, or undone): the note is not at this
      // path any more, so there is nothing to ask the server about it.
      if (followingFrom(path) || movedAway.current) {
        movedAway.current = false;
        return;
      }
      setTimeout(() => {
        void closing.current.then(() =>
          call("history checkpoint", { note: path }).catch(() => {
            // Gone or renamed: the session ends when idle instead.
          }),
        );
      }, 0);
    },
    [path],
  );

  // Leaving the note forgets it: run when the path changes, though the clean-up does not read it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: path marks leaving the note.
  useEffect(
    () => () =>
      signal({
        restingSince: undefined,
        scrolledAt: undefined,
        text: undefined,
        private: undefined,
        conflict: false,
      }),
    [path],
  );

  // Enter, with nothing else taking keys (the keyboard's own layer, live/restKeys.ts, usually takes
  // it), writes again where the cursor last was, or at the end of the note if it never had one.
  useEffect(() => {
    if (compact) return;
    const key = (e: KeyboardEvent) => {
      if (
        e.key !== "Enter" ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.shiftKey ||
        e.isComposing ||
        // The note's own key layer took it (live/restKeys.ts).
        e.defaultPrevented
      )
        return;
      const on = document.activeElement;
      if (on && on !== document.body) return;
      if (document.querySelector("[role=dialog]")) return;
      const c = liveControl.current;
      // Not while the server's render is shown in the note's place (the consistency test).
      if (!c || modeNow.current !== "live") return;
      e.preventDefault();
      c.resume();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [compact]);

  // This note moved away while the page stays on it for a moment (leaving, its editor saving words
  // typed during the move where the note went): it is not looked for again at the path it left.
  const leftForMove = useRef<string | undefined>(undefined);
  const moving = useCallback(() => changing.current || leftForMove.current === path, [path]);
  movingNow.current = moving;
  /** Readings of the note that failed in passing, in a row: each next try waits longer. */
  const tries = useRef(0);
  useEffect(() => {
    leftForMove.current = undefined;
    const key = (p: string) => p.normalize("NFC").toLowerCase();
    const answered = (e: Event) => {
      const m = (e as CustomEvent<{ from: string; to: string }>).detail;
      // A rename that kept the path has left nothing: the note is read again here.
      if (key(m.from) === key(path) && m.to !== path) leftForMove.current = path;
    };
    window.addEventListener(MOVE_ANSWERED, answered);
    return () => window.removeEventListener(MOVE_ANSWERED, answered);
  }, [path]);

  // Refetch when this note changes, or anything does (its backlinks may have).
  const relevant =
    !changes.last || changes.last.all || changes.last.paths?.length ? changes.version : 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: refetch on path or vault change
  useEffect(() => {
    // Not while a rename or move runs: the note is leaving this path, and the page follows it.
    if (changing.current || leftForMove.current === path) return;
    // Not while an editor is open: it would be swept away. The page is redrawn when it closes.
    const ctl = new AbortController();
    setError(undefined);
    // A note already shown, asked again after a change elsewhere: its backlinks show as soon as
    // they answer, not after its whole render too, and the question under way is kept (askLinks).
    // A note not shown yet asks afresh, dropped if the page moves on.
    const shownAlready = loadedFor.current === path;
    // A note not shown yet opens from its text at once, its editor ready. Pompom answers one thing
    // at a time, so a long note's backlinks and whole render are asked once its words are on the
    // screen: asked beside them, they were answered first and the words came last (4 to 7 s for
    // 98 KB on Windows, Stream A, 10 December 2026). A short note's follow its text at once.
    const first = shownAlready
      ? undefined
      : call<Rendered>("render", { note: path, target: "app", parts: "text" }, ctl.signal);
    const editing = compact || modeNow.current === "live";
    const isLongText = (n: Rendered) => (n.source?.text.length ?? 0) > LONG_TEXT;
    const ready: Promise<void> = first
      ? first.then(
          (n) => (editing && isLongText(n) ? wordsShown(path, ctl.signal) : undefined),
          () => undefined,
        )
      : // Asked again before the editor has shown its words (a change elsewhere): the same wait.
        editing && document.body.dataset.noteShown !== path
        ? wordsShown(path, ctl.signal)
        : Promise.resolve();
    // Asked for by the path a rename or move is leaving, it would only answer "not found": nothing
    // more is asked, and the page reads the note again once that change is answered.
    const here = ready.then(() => {
      ctl.signal.throwIfAborted();
      if (changing.current || leftForMove.current === path)
        throw new DOMException("The note is leaving this path", "AbortError");
    });
    const { seq: asked, answer: linked } = shownAlready
      ? askLinks(path)
      : {
          seq: ++linksAsked.current,
          answer: here.then(() =>
            call<Links>("links", { note: path, mentions: false, withoutTodo }, ctl.signal),
          ),
        };
    // Links that fail in passing are asked again, each try waiting longer, so a first opening
    // never keeps an empty rail and an unseen "0 backlinks" until some change in the vault (hunt #1
    // and E's review, 4 December 2026; before, the whole page was read again, readAgain.ts).
    let linkTries = 0;
    const linksLater = (e: unknown) => {
      if (ctl.signal.aborted || !linksAskedAgain(e)) return;
      const again = setTimeout(() => {
        if (ctl.signal.aborted) return;
        // Not shown yet: an answer now would not be taken, so it is asked once the note shows.
        if (loadedFor.current !== path) return linksLater(e);
        askLinks(path).answer.catch(linksLater);
      }, againAfter(++linkTries));
      ctl.signal.addEventListener("abort", () => clearTimeout(again));
    };
    linked.catch(linksLater);
    // Asked again after a change, which may have made it private: the window keeps its name for a
    // moment only, counted from the first such question however many follow it.
    if (shownAlready)
      unsure.current ??= setTimeout(() => {
        unsure.current = undefined;
        setNamed(undefined);
      }, NAME_KEPT_MS);
    let whole = false;
    let mentioned = false;
    const show = (n: Rendered, l?: Links) => {
      // An answer for a path a rename or move has left is never shown: the page follows the note.
      if (ctl.signal.aborted || changing.current || leftForMove.current === path) return;
      // Opened by a title or an alias: shown at the note's own path, so what is written there is
      // saved to that note and no other of its name (12 December 2026).
      if (
        loadedFor.current !== path &&
        !compact &&
        heading === undefined &&
        n.path.normalize("NFC") !== path.normalize("NFC")
      ) {
        // Words kept here under the name go along, to be offered there (Codex, 13 December 2026).
        void drafts
          .carry(path, n.path)
          .catch(() => {})
          .then(() => {
            if (ctl.signal.aborted || changing.current || leftForMove.current === path) return;
            moveInPlace(noteHref(n.path, at));
            location.replace(noteHref(n.path, at));
          });
        return;
      }
      // There again, such as put back from the trash: the note shows once more.
      setTrashed(undefined);
      loadedFor.current = path;
      shownNote.current = n.path;
      setNote(n);
      setNamed(
        n.meta.private || inPrivate(path)
          ? undefined
          : { path, title: n.title, icon: n.meta.icon ?? null },
      );
      clearTimeout(unsure.current);
      unsure.current = undefined;
      signal({ text: n.source?.text ?? "", title: n.title, private: n.meta.private });
      if (l) takeLinks(path, asked, l);
      // Unlinked mentions take longer; they arrive after the page is up.
      if (mentioned) return;
      mentioned = true;
      here
        .then(() => call<Links>("links", { note: path, mentions: true, limit: 1 }, ctl.signal))
        .then(
          (m) => {
            if (m.note === shownNote.current) setMentions(m.unlinked);
          },
          () => {},
        );
    };
    // The render follows the text (docs/one-page-plan.md, step 3), shared with the editor's own
    // request for it. The backlinks are not waited for: they show when they answer.
    if (first)
      Promise.all([first, noteFilesFirst(path)]).then(
        async ([n]) => {
          // A short note's backlinks are answered at once: waited for a moment, as its files are,
          // so the rail comes whole and nothing in it moves. A long note's are not.
          if (!isLongText(n))
            await Promise.race([
              linked.catch(() => undefined),
              new Promise((done) => setTimeout(done, 200)),
            ]);
          if (whole || ctl.signal.aborted) return;
          show(n);
          linked.then(
            (l) => {
              if (!ctl.signal.aborted) takeLinks(path, asked, l);
            },
            () => {},
          );
        },
        () => {},
      );
    // Whether this is the note's first opening, as asked now: shared with the editor's request.
    const share = !shownAlready;
    const failed = (e: Error): void => {
      if (e.name === "AbortError") return;
      // A read for a path a rename or move of this note has left: the page follows the note, so
      // its "not found" is that path's, never the editor's to detach for (Codex's sweep, found
      // on the leave-guard branch, 8 December 2026), just as `show` drops a success for that
      // path. Every way the hold ends reads again, so a note truly gone is still noticed.
      if (ctl.signal.aborted || changing.current || leftForMove.current === path) return;
      // Whether it is still public is not known now (it may just have been made private).
      clearTimeout(unsure.current);
      unsure.current = undefined;
      setNamed(undefined);
      const missing = e instanceof CommandFailed && e.code === "not_found";
      // A note already on screen stays there when reading it again fails in passing (Pompom
      // restarting, an answer cut short): it is read again shortly, and the page, its editor and
      // the words in it are never swapped for an error (agent users, K0003). So is a first
      // opening, a few times, before the page says it could not.
      const passing = e instanceof CommandFailed && e.code === "unavailable";
      const soon = () => {
        tries.current++;
        const again = setTimeout(() => setReload((n) => n + 1), againAfter(tries.current));
        ctl.signal.addEventListener("abort", () => clearTimeout(again));
      };
      if (!missing && (loadedFor.current === path || (passing && tries.current < 5))) {
        soon();
        return;
      }
      // Gone from under unsaved words (renamed, moved or removed outside this tab): the editor
      // and the words stay, with what happened said, never swapped for "There is no note" (hunt
      // W, 14 November 2026: the words went from the screen with nothing said).
      // The editor's own judgement, the one Today asks too, so both agree (Codex's review of fault C).
      const keptHere = () => {
        if (!missing || loadedFor.current !== path || !liveControl.current?.unsaved()) return false;
        liveControl.current.detach();
        setKept(true);
        setNotice(
          `Not saved: this note is no longer at ${path}; it was renamed, moved or removed outside this tab. Your text is kept here, to copy into a note.`,
        );
        return true;
      };
      if (keptHere()) return;
      const say = () => {
        if (!compact && heading === undefined) nameNotOpened(path);
        // Words typed while the note was looked for elsewhere stay too (Codex, 17 December 2026).
        if (keptHere()) return;
        if (missing && goneNow.current) {
          goneNow.current();
          return;
        }
        setError(missing ? `There is no note at ${path}.` : e.message);
        typedBefore?.unread();
        setFind(missing);
      };
      // Opened with its name's accents written the other way: the page goes to the note's own
      // address (otherAccents.ts). Never once a note has shown here: its editor may hold words.
      // Words kept under this address stay under it: they may be another note's, now gone.
      const held = () => loadedFor.current === path || liveControl.current !== undefined;
      if (!missing || compact || heading !== undefined) {
        say();
        return;
      }
      const left = () => {
        const now = parseRoute(location.hash);
        return (
          ctl.signal.aborted ||
          changing.current ||
          leftForMove.current === path ||
          now.screen !== "note" ||
          now.path !== path
        );
      };
      const otherwise = () => {
        if (held()) return say();
        noteInUsualAccents(path, (note) =>
          call<Rendered>("render", { note, target: "app", parts: "text" }, ctl.signal).then(
            (n) => n.path,
          ),
        ).then(
          (usual) => {
            if (left() || held()) return;
            if (usual === undefined) return say();
            // The note asked for came meanwhile: it is read here, a few times at most.
            if (usual === path) {
              if (tries.current >= 5) return say();
              tries.current++;
              return setReload((n) => n + 1);
            }
            // The place asked for, the preview and the marks go along, as the address has them now.
            const to = atNote(usual, location.hash);
            // Nothing was shown or written at this path: no session of its history to end.
            movedAway.current = true;
            moveInPlace(to);
            location.replace(to);
          },
          (e2: Error) => {
            if (!left() && !held()) failed(e2);
          },
        );
      };
      // A day whose note went is the day's page to say.
      if (goneNow.current) {
        otherwise();
        return;
      }
      // Moved in Pompom since this address was made (Back, a capture's note, another tab): the
      // page follows the recorded move, never a name (12 December 2026).
      call<{ movedTo?: string }>("recent check", { path, once: true }, ctl.signal).then(
        async ({ movedTo: to }) => {
          if (left()) return;
          if (!to) return otherwise();
          if (loadedFor.current === path) {
            // Words typed while it was asked: the note is read again, and they stay on the
            // screen as above. With none, the page goes on as it is, in its editor.
            if (liveControl.current?.unsaved()) return setReload((n) => n + 1);
            carrySeen(path, to);
            carryNote(path, to);
            return followMovedElsewhere(path, to);
          }
          if (held()) return say();
          await drafts.carry(path, to).catch(() => {});
          if (left() || held()) return;
          typedFollow(path, to);
          movedAway.current = true;
          const on = atNote(to, location.hash);
          moveInPlace(on);
          location.replace(on);
        },
        () => {
          if (left()) return;
          // Not known whether it was moved: asked again, never guessed from its name's accents.
          if (tries.current < 5) soon();
          else say();
        },
      );
    };
    Promise.all([
      // A note left before its words showed: its render is not sent at all.
      here
        .then(() => openingRender(path))
        .then((input) => {
          ctl.signal.throwIfAborted();
          return call<Rendered>("render", input, ctl.signal, share);
        }),
      // Links that fail never hold the whole render back: the note is drawn, and its links are
      // asked again shortly (linksLater) (independent review, 3 December 2026: with the words shown,
      // a failed links answer had the page read again and again, the render never taken in).
      linked.catch(() => undefined),
    ]).then(([n, l]) => {
      whole = true;
      tries.current = 0;
      show(n, l);
    }, failed);
    return () => {
      ctl.abort();
      if (!compact && heading === undefined) nameNotOpened(undefined, path);
    };
  }, [path, relevant, reload]);

  useEffect(() => {
    base.current = note?.source;
  }, [note]);

  /**
   * The agent that made this note, while it is as the agent left it (30 November 2026): asked
   * as it opens and after each change. Once drawn, the line stays until the note is next opened, so
   * nothing moves above the words being read or written; its Undo then says why it no longer can.
   * An answer for another note, or for an earlier opening of this one, never draws (Claude review).
   */
  const [madeBy, setMadeBy] = useState<{ path: string; by: string; change: number }>();
  /** The note whose agent's change was undone here: nothing is drawn for it as the page leaves. */
  const [goneFor, setGoneFor] = useState<string>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again on path or vault change
  useEffect(() => {
    // Not while a rename or move runs: the note is leaving this path, which would only answer 404
    // (the Files panel's tests: nothing asks for the old path once a note has moved).
    if (changing.current || leftForMove.current === path) return;
    let live = true;
    call<{ by: string | null; change: number | null }>("note made-by", { path }).then(
      (r) => {
        if (live && r.by && r.change !== null) setMadeBy({ path, by: r.by, change: r.change });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [path, relevant]);
  // A new opening starts with no line: one from the note before, or from an earlier opening of this
  // one, is never drawn while its own answer comes.
  useEffect(() => {
    setMadeBy((m) => (m?.path === path ? m : undefined));
  }, [path]);
  const undoMadeBy = async (m: { path: string; change: number }) => {
    // Written in since it opened: the note is the user's now, and Undo would take their words.
    if (propsWritten.current === m.path)
      return "Not undone: you have written in this note since. Its history keeps what the agent wrote.";
    // Saved first and held still, as for a rename: nothing typed is lost to the undo.
    if (!(await hold.beforeChange?.()))
      return "Your latest edits could not be saved, so nothing was undone.";
    try {
      await call("change undo", { id: m.change });
    } catch (e) {
      hold.afterChange?.();
      return e instanceof Error ? e.message : "It could not be undone just now.";
    }
    setMadeBy(undefined);
    // The note is gone: its editor goes with it, still held, so it never asks for the note again,
    // and the page goes on to Today.
    leftForMove.current = m.path;
    setGoneFor(m.path);
    goneNow.current?.();
    changing.current = false;
    stopRelated.current?.resume();
    // In place of the gone note's entry, so Back does not lead to it (as the rename Undo follows).
    // Pompom's own way home after the note is gone: drawn in place (docs/stale-page-plan.md, 3).
    newRowsGone();
    moveInPlace("#/");
    location.replace(`${location.pathname}${location.search}#/`);
    return undefined;
  };

  // The printout, kept ready for Cmd-P (printCopy.ts): made again as the note is read anew, which
  // it is after each save.
  const printing = useRef<ReturnType<typeof keepPrintCopy> | undefined>(undefined);
  useEffect(() => {
    const p = keepPrintCopy(
      path,
      () => liveControl.current?.text() ?? base.current?.text,
      () => changing.current || leftForMove.current === path,
    );
    printing.current = p;
    return () => p.stop();
  }, [path]);
  useEffect(() => {
    if (note && loadedFor.current === path) printing.current?.refresh();
  }, [note, path]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each note drawn, and the server's render shown for the consistency test
  useEffect(() => {
    if (!note) return;
    // The server's render in the note's place (the consistency test alone): its diagrams drawn.
    if (body.current) {
      // A note's own title as its first heading: the page already shows it, as the editor does.
      const first = body.current.firstElementChild;
      if (first?.tagName === "H1" && first.textContent?.trim() === note.title)
        first.classList.add("duplicate-title");
      drawDiagrams(body.current);
      return;
    }
    // Another note, opened in the editor: from the top, unless the editor opens it at a place.
    const place = `${note.path}\n${at ?? ""}`;
    // Back to a note: the editor puts back where you were.
    const followed = followedTo.current === note.path;
    if (shownPlace.current !== place && !at && !followed && !cameBack()) window.scrollTo(0, 0);
    shownPlace.current = place;
    if (followed) followedTo.current = undefined;
  }, [note, at, live]);

  // The section being read: the last heading at or above the top of the window. A section chosen
  // in Contents that the page cannot bring to the top (a last section on the last screen, more often
  // at the 80ch measure) is the one shown until the page is scrolled back up.
  useEffect(() => {
    if (liveHeads.length < 2) return;
    let frame = 0;
    let lastY = window.scrollY;
    const update = () => {
      frame = 0;
      let at = 0;
      const topLine = liveControl.current?.topLine() ?? 0;
      const hs = liveControl.current?.headings() ?? [];
      hs.forEach((h, i) => {
        if (h.line <= topLine) at = i;
      });
      const up = window.scrollY < lastY - 1;
      lastY = window.scrollY;
      const picked = chosenHead.current;
      if (picked !== undefined && (up || picked <= at || picked >= hs.length))
        chosenHead.current = undefined;
      else if (picked !== undefined) at = picked;
      setCurrent(at);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [liveHeads]);

  /** What Contents lists: the note's headings. */
  // The note's length, counted again when typing pauses, never on each key.
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick is the pause that asks for it again
  const length = useMemo(() => {
    const t = liveControl.current?.text() ?? note?.source?.text;
    return t === undefined ? undefined : noteLength(t);
  }, [tick, note]);
  // The words changed with the offer shown: it goes once no table holds document numbers.
  const offeredFor = privateOffer && !privateOffer.busy ? privateOffer.path : undefined;
  // Every change to the words (the page's tick), not only their length.
  useEffect(() => {
    if (offeredFor && tick >= 0) stillOffered(offeredFor);
  }, [offeredFor, tick]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again only when the headings change
  const rows = useMemo<ContentsRow[]>(() => {
    const ownsDays = ownsDaysSection(liveControl.current?.text() ?? note?.source?.text ?? "");
    return liveHeads.map((h) => ({
      text: h.text,
      label: h.label,
      level: h.level,
      folded: h.folded,
      foldable: h.foldable,
      days: h.level === 2 && ownsDays !== null && h.label === ownsDays,
    }));
  }, [liveHeads]);
  const jumpTo = (index: number) => {
    const c = liveControl.current;
    const h = c?.headings()[index];
    if (!h) return;
    chosenHead.current = index;
    setCurrent(index);
    c?.goToLine(h.line, "start");
  };

  // Where in a long note was last read or written, kept in this browser as the window rests.
  const shownFor = note && loadedFor.current === path ? note.path : undefined;
  useEffect(() => {
    if (compact || !shownFor) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const rest = () => {
      const c = liveControl.current;
      const card = document.querySelector(".note-card");
      if (!c || !card) return;
      // Gone up to rename the note: the title is at the top, and the place read before stays.
      if (document.activeElement?.closest(".note-title-field")) return;
      // A short note, or the top of a long one, has no place worth coming back to.
      if (
        !isLong(card.getBoundingClientRect().height, window.innerHeight) ||
        window.scrollY < window.innerHeight * 0.5
      )
        return keepResting(shownFor, null);
      const line = c.topLine();
      let text = "";
      for (const h of c.headings()) if (h.line <= line) text = h.text;
      keepResting(shownFor, { text, line });
    };
    const ask = () => {
      clearTimeout(timer);
      timer = setTimeout(rest, 600);
    };
    window.addEventListener("scroll", ask, { passive: true });
    return () => {
      window.removeEventListener("scroll", ask);
      clearTimeout(timer);
    };
  }, [shownFor, compact]);
  /** The offer to continue: made once when a long note opens at its top, with no place asked for. */
  const [resume, setResume] = useState<
    { line: number; label: string; gone: boolean } | undefined
  >();
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per note opened
  useEffect(() => {
    setResume(undefined);
    // Search hits, links to a heading or a block, and Today's daily note never offer it.
    if (compact || !shownFor || at || hl?.length || heading !== undefined) return;
    const timer = setTimeout(() => {
      const c = liveControl.current;
      const card = document.querySelector(".note-card");
      const saved = readResting(shownFor);
      if (!c || !card || !saved) return;
      if (!isLong(card.getBoundingClientRect().height, window.innerHeight)) return;
      if (window.scrollY > window.innerHeight * 0.5) return;
      const where = findResting(saved, c.headings(), c.text().split("\n").length);
      if (!where || where.line <= c.topLine() + 10) return;
      setResume({ ...where, gone: false });
    }, 900);
    return () => clearTimeout(timer);
  }, [shownFor, at]);
  // Any key on the page, or writing starting, takes the line away; it keeps its place, so nothing
  // under it moves.
  const offered = resume !== undefined && !resume.gone;
  useEffect(() => {
    if (!offered) return;
    const key = (e: KeyboardEvent) => {
      if (["Shift", "Control", "Alt", "Meta"].includes(e.key)) return;
      if ((e.target as HTMLElement | null)?.closest(".left-col")) return;
      setResume((r) => (r ? { ...r, gone: true } : r));
    };
    // Writing starting goes the same way, by a click as much as a key: the editor takes the focus.
    const writing = (e: FocusEvent) => {
      if ((e.target as HTMLElement | null)?.closest(".live-editor"))
        setResume((r) => (r ? { ...r, gone: true } : r));
    };
    // The editor may hold the focus already, a note opening ready to write: a click in it too.
    const click = (e: PointerEvent) => {
      if ((e.target as HTMLElement | null)?.closest(".live-editor"))
        setResume((r) => (r ? { ...r, gone: true } : r));
    };
    window.addEventListener("keydown", key);
    window.addEventListener("focusin", writing);
    window.addEventListener("pointerdown", click);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("focusin", writing);
      window.removeEventListener("pointerdown", click);
    };
  }, [offered]);
  const continueOffer: Resume | undefined = resume
    ? {
        label: resume.label,
        gone: resume.gone,
        go: () => {
          liveControl.current?.goToLine(resume.line, "start");
          setResume((r) => (r ? { ...r, gone: true } : r));
        },
      }
    : undefined;

  // The note's own files: the piece in the line under the title, and its row (docs/note-files-plan.md).
  const noteFiles = useNoteFiles({
    path,
    version: relevant,
    control: liveControl,
    drawn: note?.path === path,
    moving,
  });
  // Saved first, then held still, and no switching modes, until a rename or move is done.
  // Made before the note has come too: renamed while it loads, nothing asks for its old path.
  const takeTurn = () => {
    const was = { turn: holdTurn.current, changing: changing.current };
    const turn = ++holdTurn.current;
    turnBefore.current.set(turn, was);
    changing.current = true;
    return { turn, was };
  };
  /**
   * A change is over (done, cancelled, or its words could not be saved): the note is let go, unless
   * another holds it: a newer one, which lets go in its turn, or an earlier one still under way.
   */
  const over = ({ turn, was }: ReturnType<typeof takeTurn>, free = true) => {
    if (holdTurn.current !== turn) {
      turnsOver.current.add(turn);
      return;
    }
    // Back to the last change before it that is not over.
    let back = was;
    while (back.changing && turnsOver.current.delete(back.turn))
      back = turnBefore.current.get(back.turn) ?? { turn: back.turn, changing: false };
    holdTurn.current = back.turn;
    if (back.changing) return;
    changing.current = false;
    if (free) liveControl.current?.setLocked(false);
    stopRelated.current?.resume();
    // Changes that came in while held were not looked at: look now.
    setReload((n) => n + 1);
  };
  const hold: Hold = {
    beforeChange: async () => {
      // A turn of its own too: a move of the note before, answered now, frees nothing of this one's.
      const mine = takeTurn();
      stopRelated.current?.stop();
      dropNoteFiles(path);
      const c = liveControl.current;
      if (c && !(await c.flush())) {
        over(mine);
        return false;
      }
      c?.setLocked(true);
      heldTurns.current.push(mine);
      return true;
    },
    afterChange: () => {
      const mine = heldTurns.current.pop();
      if (mine) over(mine);
    },
    // One move's hold, bound to the editor it held and to its turn: released late (the move was
    // answered after another note was opened and a newer move began), it frees nothing newer.
    begin: async () => {
      const mine = takeTurn();
      stopRelated.current?.stop();
      dropNoteFiles(path);
      const c = liveControl.current;
      if (c && !(await c.flush())) {
        over(mine);
        return false;
      }
      c?.setLocked(true);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        over(mine, liveControl.current === c);
      };
    },
  };
  holdNow.current = hold;
  if (goneFor === path) return null;
  if (trashed)
    return (
      <div className="signed-out">
        <h1>Moved to the trash</h1>
        {/* Undo on the line, as Delete in the Files panel has (trash plan D8). */}
        <p className="trash-line" role="status">
          {trashed.title} is in the trash for 30 days, and in history after that.{" "}
          <button
            type="button"
            className="text-button"
            onClick={() =>
              void (trashed.ask ? trashed.ask.run() : restoreDeleted(trashed.id)).then(
                (asked) => {
                  // Putting it back would make a private note public: asked first, on this line.
                  if (asked?.question)
                    return setTrashed({
                      ...trashed,
                      ask: {
                        message: asked.question.message,
                        answer: asked.question.answer,
                        run: asked.question.run,
                      },
                    });
                  setTrashed(undefined);
                  setNotice(undefined);
                  setReload((n) => n + 1);
                },
                (e: Error) => setNotice(e.message),
              )
            }
          >
            {trashed.ask ? trashed.ask.answer : "Undo"}
          </button>
        </p>
        {trashed.ask ? <p className="edit-notice">{trashed.ask.message}</p> : null}
        <div className="draft-actions">
          <a className="text-button" href="#/">
            Go to the start page
          </a>
        </div>
        {notice ? <p className="edit-notice">{notice}</p> : null}
      </div>
    );
  if (error)
    return (
      <p className="status">
        {error}
        {find ? (
          <>
            {" "}
            <a href={`#/search?q=${encodeURIComponent(titleOf(path))}`}>Find {titleOf(path)}</a>
          </>
        ) : null}
      </p>
    );
  if (!note) return opening ?? <Opening key={path} className="status" />;
  const names = [note.title, ...note.meta.aliases];
  // A link may name the note by its path ("Daily/2026-10-20").
  const linkNames = [note.path.replace(/\.md$/i, ""), ...names];
  const day = dayName(note.path);
  // Not read again while a rename or move runs: the file has left the path this page still holds.
  const nowVersion = reload + changes.version + (changes.history ?? 0);
  if (!changing.current) lastHistoryVersion.current = nowVersion;
  const historyVersion = lastHistoryVersion.current;
  // Today's daily note gets its contents too, beside its narrower column.
  const showContents = rows.length >= 1;
  // The outline lives in the left column's Contents tab, shown only while that tab is.
  const outlineSlot = !compact && left.open && left.tab === "contents" ? slotEl : null;
  /**
   * The ⋯ menu's Edit properties (20 November 2026, replacing the header's Properties button):
   * the raw properties open in place with the cursor in them, and close again by choosing it again
   * or by Escape; a note with none gets Add a property. Tried for a few frames while the editor
   * draws.
   */
  const toggleProperties = () => {
    const c = liveControl.current;
    if (c?.propertiesOpen()) {
      c.closeProperties();
      return;
    }
    const open = (tries: number) => {
      const now = liveControl.current;
      if (now && !propertyNames(now.text()).length) {
        // Written once, never again on a later frame.
        now.addProperty();
        return;
      }
      if (now?.openProperties() || tries <= 0) return;
      requestAnimationFrame(() => open(tries - 1));
    };
    // At once when the editor is there, so keys typed straight after land in the properties.
    open(30);
  };
  // Find, the pin, then the note's menu last, with Move to the trash as its last row (14 November
  // 2026, header option A), in the DOM and on screen alike.
  const noteMenu = (
    <>
      {/* Find in this note, one click from the header (14 November 2026); in the DOM in the
          order seen, so Tab goes find, pin, menu. */}
      <button
        type="button"
        className="icon-button note-find-button"
        aria-label="Find in this note"
        title={keysHere("Find in this note (Cmd-F)")}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => liveControl.current?.find()}
      >
        <Magnifier />
      </button>
      <PinButton path={note.path} title={note.title} />
      <NoteMenu
        path={note.path}
        title={note.title}
        actions={{
          find: () => liveControl.current?.find(),
          trash: () => trashOpener.current?.(),
          // The same move as Files', on a day's page too, where the box opens under the menu's
          // button (26 November 2026: a daily note's two menus show the same rows; moving it
          // out of Daily asks first, as from Files).
          ...(heading && typeof heading !== "function"
            ? {}
            : {
                move: () => folderControl.current?.open(),
                ...(inPrivate(note.path) || isGuidelines(note.path)
                  ? {}
                  : { makePrivate: () => folderControl.current?.moveTo(PRIVATE_FOLDER) }),
              }),
          checkSpelling: () => liveControl.current?.checkSpelling(),
          print: () => printPage(),
          doneWriting: () => liveControl.current?.rest(),
          pickIcon: (button) => liveControl.current?.pickIcon(button, button),
          properties: {
            count: () => propertyNames(liveControl.current?.text() ?? note.source?.text).length,
            shown: () => liveControl.current?.propertiesOpen() === true,
            toggle: toggleProperties,
          },
          writing: () => liveControl.current?.resting() === false,
          // Written in when the menu opened: the caret is where the focus goes back to (rule 15).
          copyForAI: (back, writing) =>
            openHandover(
              { note: note.path },
              (writing
                ? document.querySelector<HTMLElement>(".live-editor .cm-content")
                : undefined) ?? back,
            ),
        }}
      />
    </>
  );
  const trashTool = (
    <TrashButton
      path={note.path}
      onTrashed={(id) => setTrashed({ id, path: note.path, title: note.title })}
      opener={trashOpener}
      {...hold}
    />
  );

  // Preview: a note read beside this one, in the side rail (on Today above the To do card).
  const peekCard =
    peek && peek !== path ? (
      <Peek path={peek} {...(words ? { words } : {})} {...(row ? { row } : {})} />
    ) : null;
  return (
    <div className={`note-layout${compact ? " compact" : ""}`}>
      {outlineSlot
        ? createPortal(
            showContents ? (
              <Contents
                noteKey={path}
                rows={rows}
                live={live}
                control={liveControl}
                current={current}
                tick={tick}
                href={(text) => noteHref(path, text)}
                jump={jumpTo}
                jumpToLine={(index, line) =>
                  live ? liveControl.current?.goToLine(line, "center") : jumpTo(index)
                }
                resume={continueOffer}
              />
            ) : (
              <p className="rail-empty contents-empty">This note has no sections yet</p>
            ),
            outlineSlot,
          )
        : null}
      <article className="note-card">
        {heading ? null : (
          // The same top line as a daily note's: where the note is, and the mode switch.
          <div className="note-topline">
            <FolderButton
              path={note.path}
              folder={note.meta.folder ?? ""}
              control={folderControl}
              {...hold}
            />
            <span className="note-tools">
              {noteMenu}
              {trashTool}
            </span>
          </div>
        )}
        {!heading && brought?.path === note.path ? (
          // Under the top line, never in its row: the folder's path keeps its room (design pass).
          <p className="note-brought" role="status">
            Brought in from{" "}
            <span className="note-brought-from">
              <Breakable text={brought.from} />
            </span>{" "}
            · the file outside stays as it was
          </p>
        ) : null}
        {(typeof heading === "function"
          ? heading(
              noteMenu,
              <>
                <FolderButton
                  path={note.path}
                  folder={note.meta.folder ?? ""}
                  control={folderControl}
                  inMenu
                  {...hold}
                />
                {trashTool}
              </>,
              emojiOn ? (
                <NoteIconButton
                  icon={noteIcon}
                  onPick={(button) => liveControl.current?.pickIcon(button, button)}
                />
              ) : null,
            )
          : heading) ?? (
          <NoteHeading
            path={note.path}
            title={note.title}
            icon={emojiOn ? noteIcon : undefined}
            onPickIcon={
              emojiOn ? (button) => liveControl.current?.pickIcon(button, button) : undefined
            }
            onRenamed={(to, change, n) => {
              carrySeen(note.path, to);
              carryNote(note.path, to);
              setRenamed({ kind: "rename", from: note.path, to, change, links: n });
              movedAway.current = true;
              followNote(note.path, to);
            }}
            {...hold}
          />
        )}
        {renamed && renamed.to === note.path ? (
          <div className="draft-notice">
            <p className="draft-message">
              {renamed.kind === "move"
                ? `Moved to ${renamed.to.includes("/") ? renamed.to.slice(0, renamed.to.lastIndexOf("/")) : "the top of the vault"}`
                : "Renamed"}
              {renamed.links
                ? `, and updated ${renamed.links} link${renamed.links === 1 ? "" : "s"}`
                : ""}
              .
              {renamed.kind === "move" && renamed.becamePrivate
                ? " This note is now kept out of Ask Pompom and notifications."
                : ""}
            </p>
            <div className="draft-actions">
              {[undefined, ...(undoAsk ? ["accept" as const] : [])].map((accept) => (
                <button
                  key={accept ?? "undo"}
                  type="button"
                  onClick={async () => {
                    // Saved first and held still, as for the rename or move itself: the note is
                    // leaving this path, and the page follows it back.
                    if (!(await hold.beforeChange?.()))
                      return setNotice(
                        "Your latest edits could not be saved, so nothing was undone.",
                      );
                    call<{ id: number; madePrivate?: number }>("change undo", {
                      id: renamed.change,
                      ...(accept && undoAsk ? { privacy: accept, confirm: undoAsk.token } : {}),
                    }).then(
                      (r) => {
                        setRenamed(undefined);
                        setUndoAsk(undefined);
                        // Back into Private: nothing asked, said (23 November 2026).
                        if (r.madePrivate) setNotice(PRIVATE_AGAIN);
                        movedAway.current = true;
                        followNote(renamed.to, renamed.from);
                      },
                      (e: Error) => {
                        hold.afterChange?.();
                        // Moving it back would make it public or private under today's
                        // settings: asked, as a move is.
                        if (e instanceof CommandFailed && e.code === "privacy_change")
                          setUndoAsk({
                            becomes: e.data.becomes === "private" ? "private" : "public",
                            token: e.data.token ?? "",
                          });
                        setNotice(e.message);
                      },
                    );
                  }}
                >
                  {accept
                    ? `Undo, and make it ${undoAsk?.becomes}`
                    : renamed.kind === "move"
                      ? "Undo the move"
                      : "Undo the rename"}
                </button>
              ))}
              <button type="button" onClick={() => setRenamed(undefined)}>
                Done
              </button>
            </div>
          </div>
        ) : null}
        {blockMoved ? (
          <div className="draft-notice block-moved">
            <p className="draft-message">
              Moved to {titleOf(blockMoved.to)}
              {blockMoved.links
                ? `, and updated ${blockMoved.links} link${blockMoved.links === 1 ? "" : "s"}`
                : ""}
              .
              {blockMoved.madePrivate
                ? " These words are now kept out of Ask Pompom and notifications."
                : ""}
            </p>
            <div className="draft-actions">
              <a
                className="text-button"
                href={noteHref(blockMoved.to, `L${blockMoved.at[0]}-${blockMoved.at[1]}`)}
              >
                Open {titleOf(blockMoved.to)}
              </a>
              <button
                type="button"
                onClick={async () => {
                  // Saved first and held still, as for the move itself.
                  if (!(await hold.beforeChange?.()))
                    return setNotice(
                      "Your latest edits could not be saved, so nothing was undone.",
                    );
                  const ask = blockUndoAsk;
                  call<{ id: number; madePrivate?: number }>("change undo", {
                    id: blockMoved.change,
                    ...(ask ? { privacy: "accept", confirm: ask.token } : {}),
                  }).then(
                    (r) => {
                      hold.afterChange?.();
                      setBlockMoved(undefined);
                      setBlockUndoAsk(undefined);
                      setNotice(r.madePrivate ? PRIVATE_AGAIN : undefined);
                    },
                    (e: Error) => {
                      hold.afterChange?.();
                      // Moving it back would change how private the words or a note are: asked.
                      if (e instanceof CommandFailed && e.code === "privacy_change") {
                        setBlockUndoAsk({
                          answer: e.data.answer ?? "Undo anyway",
                          token: e.data.token ?? "",
                        });
                        return setNotice(e.message);
                      }
                      setNotice(
                        e instanceof CommandFailed && e.code === "conflict"
                          ? `${titleOf(blockMoved.to)} or this note changed since, so the move was not undone. Their history has both versions.`
                          : e.message,
                      );
                    },
                  );
                }}
              >
                {blockUndoAsk ? blockUndoAsk.answer : "Undo the move"}
              </button>
            </div>
            {/* Only a way to close the line: the move is already made (19 October 2026: a
                Done button read as a step still to take). */}
            <button
              type="button"
              className="block-moved-close"
              aria-label="Dismiss"
              title="Dismiss"
              onClick={() => {
                setBlockMoved(undefined);
                setBlockUndoAsk(undefined);
              }}
            >
              ×
            </button>
          </div>
        ) : null}
        {blockToMove && live ? (
          <MoveBlockPanel
            path={note.path}
            block={blockToMove}
            hold={hold}
            savedHash={() => liveControl.current?.savedHash()}
            top={blockToMove.top}
            left={blockToMove.left}
            onMoved={(m) => {
              setBlockToMove(undefined);
              setBlockUndoAsk(undefined);
              setNotice(undefined);
              setBlockMoved(m);
            }}
            onClose={() => {
              const { first, fromContents } = blockToMove;
              setBlockToMove(undefined);
              // Back where it was asked for: the Contents row, at once; or the text, where the block is.
              if (fromContents?.isConnected) return fromContents.focus({ preventScroll: true });
              requestAnimationFrame(() => liveControl.current?.goToLine(first, "start"));
            }}
          />
        ) : null}
        {compact ? null : (
          <AliasLine
            path={note.path}
            aliases={note.meta.aliases}
            flush={async () => (live ? ((await liveControl.current?.flush()) ?? true) : true)}
          />
        )}
        {/* A clipped page's address, quietly, with its properties hidden (20 November 2026). */}
        {compact
          ? null
          : (() => {
              const from = clippedFrom(note.source?.text);
              return from ? (
                <p className="clipped-from">
                  From{" "}
                  <a href={from.url} target="_blank" rel="noopener noreferrer" title={from.url}>
                    {from.site}
                  </a>
                </p>
              ) : null;
            })()}
        {/* What the AGENTS note is for, said where you look, never part of the file
            (docs/agent-guidelines-plan.md, section 2). */}
        {compact || note.path !== GUIDELINES_FILE ? null : (
          <p className="guidelines-line">{GUIDELINES_LINE}</p>
        )}
        {/* What agents changed in the hidden properties, with Undo (props-agent-line plan); hidden
            while Edit properties shows the raw lines. */}
        {compact || propsOpen === path || !agentProps || agentProps.path !== path ? null : (
          <AgentPropertiesLine
            shown={agentProps.shown}
            hold={agentProps.hold}
            heldNow={() => propsWritten.current === path || window.scrollY > 0}
            undo={(ask) => liveControl.current?.putBackProperties(ask)}
          />
        )}
        {/* A note an agent made, with Undo (30 November 2026). */}
        {compact || propsOpen === path || madeBy?.path !== path ? null : (
          <AgentNoteLine
            key={`${madeBy.path} ${madeBy.change}`}
            by={madeBy.by}
            held={() => propsWritten.current === path || window.scrollY > 0}
            undo={() => undoMadeBy(madeBy)}
          />
        )}
        {compact ? null : (
          // Today shows this line under the day's heading too, so the files piece is there as well
          // (decision 2, docs/note-files-plan.md, section 7).
          <div className={`note-meta${noteFiles.on ? " has-files-room" : ""}`}>
            {note.meta.tags.map((t) => (
              <a
                key={t}
                className="chip"
                href={`#/search?q=${encodeURIComponent(`#${t}`)}`}
                // Asked of the note first, so a leave it refuses makes no place in history.
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                  e.preventDefault();
                  void leaveTo(e.currentTarget.getAttribute("href") ?? "#/");
                }}
              >
                #{t}
              </a>
            ))}
            <span>{editedWords(note.meta.modified)}</span>
            {length ? (
              <span title={`${length.characters.toLocaleString("en-GB")} characters`}>
                {length.words.toLocaleString("en-GB")} word{length.words === 1 ? "" : "s"}
              </span>
            ) : null}
            <span {...countMark("backlinks")}>
              {/* Until the backlinks answer, their room is kept (unseen), so nothing on the line
                  moves when the count comes. */}
              {links ? (
                `${links.backlinkCount} backlink${links.backlinkCount === 1 ? "" : "s"}`
              ) : (
                <span style={{ visibility: "hidden" }}>0 backlinks</span>
              )}
              {/* The passages its Echoes section shows, as Backlinks are counted: "6 echoes" (24
                  November 2026, was "6 in the echoes below"). Links inside them are not counted
                  twice as backlinks. */}
              {links?.echoes ? ` · ${links.echoes} echo${links.echoes === 1 ? "" : "es"}` : ""}
            </span>
            {noteFiles.piece}
          </div>
        )}
        {noteFiles.row}
        {privateOffer && privateOffer.path === note.path && !renamed ? (
          <section className="draft-notice private-offer" aria-label="Private suggestion">
            <p className="draft-message">{privateOffer.question?.message ?? PRIVATE_ASK}</p>
            <div className="draft-actions">
              {privateOffer.question ? (
                <>
                  <button type="button" onClick={privateOffer.question.run}>
                    {privateOffer.question.answer}
                  </button>
                  <button
                    type="button"
                    onClick={() => forOffer(privateOffer.id, { path: note.path })}
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    aria-label="Move this note to Private"
                    disabled={privateOffer.busy}
                    onClick={() => void movePrivate(note.path, privateOffer.id)}
                  >
                    Move
                  </button>
                  <button
                    type="button"
                    disabled={privateOffer.busy}
                    onClick={() => {
                      const id = privateOffer.id;
                      void notThisNote(note.path).then(
                        () => forOffer(id, undefined),
                        (e: Error) => forOffer(id, { path: note.path }, e.message),
                      );
                    }}
                  >
                    Not this note
                  </button>
                </>
              )}
            </div>
          </section>
        ) : null}
        {notice ? (
          <p className="edit-notice">
            {notice}
            {kept && keepAction ? (
              <>
                {" "}
                <button
                  type="button"
                  className="text-button"
                  disabled={keeping}
                  onClick={async () => {
                    const control = liveControl.current;
                    if (!control) return;
                    const stillHere = () => liveControl.current === control;
                    setKeeping(true);
                    // An input method's word is finished first, then read a moment later, once the
                    // editor has taken it in: cut off by the hold below, it would not be in the
                    // words saved (Codex review, 13 December 2026).
                    for (let waited = 0; control.composing() && waited < 30_000; waited += 25) {
                      await new Promise((r) => setTimeout(r, 25));
                      if (!stillHere()) break;
                    }
                    // The words as they are now: typing goes on after the line shows.
                    const text = stillHere() ? control.text() : undefined;
                    if (text === undefined) return setKeeping(false);
                    // Still while they are saved: what is typed then would be lost when the page
                    // opens afresh on the words sent; still selectable, to copy, if the save never
                    // answers (Gemini review of batch Q; Fable review, 10 December 2026).
                    // Let go only if the save failed: once it is made the page opens afresh, and
                    // letting go first would take a key typed before that (Gemini review of
                    // a-q-review-fixes, 11 December 2026). The editor held is the one let go.
                    control.holdStill(true);
                    keepAction
                      .run(text, stillHere)
                      .catch((e: Error) => {
                        control.holdStill(false);
                        setNotice(`Not saved again: ${e.message} Your text is still kept here.`);
                      })
                      .finally(() => setKeeping(false));
                  }}
                >
                  {keepAction.label}
                </button>
              </>
            ) : null}
          </p>
        ) : null}
        {note.unread ? <p className="reading-line">{readingLine(reading)}</p> : null}
        {/* The renderer's output is sanitised in core before it is sent here. */}
        {/* Out of sight only while the consistency test shows the server's render in its place. */}
        <div className="live-kept" hidden={!live} ref={keptBox}>
          <LiveEditor
            key={editorKey.current}
            path={path}
            changes={changes}
            {...(at ? { at } : {})}
            // A note opens ready to write, drawn whole until the first key (21 October 2026);
            // on a phone at rest, where the cursor would bring the keyboard over half the note.
            autoFocus={focus ?? (openedToWrite || !touchOnly())}
            fresh={focus === undefined && !openedToWrite}
            {...(typedBefore ? { typedBefore } : {})}
            // A note made to be written in (New note's words, pasted words) goes on at their end.
            atEnd={dayName(path) !== undefined || openedToWrite}
            onHeads={setLiveHeads}
            onIcon={(icon) => {
              setNoteIcon(icon);
              setIconOf({ path, icon });
            }}
            onAgentProperties={(shown) => {
              // Drawn into a page being written in, or scrolled to a place: the place is held. As
              // a note opens at its top, the page is simply laid out with it.
              const hold = propsWritten.current === path || window.scrollY > 0;
              setAgentProps({ path, shown, hold });
            }}
            onPropertiesShown={(open) => setPropsOpen(open ? path : undefined)}
            onEdit={onTextEdit}
            onBlockToNote={(b) => {
              // The panel opens under the block's handle, on the page (not in the note's card, whose
              // frame clips it on a short note).
              const card = document.querySelector(".note-card")?.getBoundingClientRect();
              const handle = document
                .querySelector(".live-editor .block-handle")
                ?.getBoundingClientRect();
              const top = handle
                ? handle.bottom + window.scrollY + 6
                : (card?.top ?? 0) + window.scrollY + 120;
              const left = (card?.left ?? 0) + window.scrollX + 40;
              // Opened from Contents: closing goes back to its row there, not into the text.
              const fromContents = document.activeElement?.closest(".left-col, .contents-menu")
                ? (document.querySelector<HTMLElement>(
                    ".contents a[aria-selected='true'], .contents a.current",
                  ) ?? undefined)
                : undefined;
              setBlockToMove({ ...b, top, left, fromContents });
            }}
            onSaved={() => {
              counting.current?.saved();
              setReload((n) => n + 1);
              setTick((n) => n + 1);
            }}
            control={liveControl}
            closing={closing}
            isPrivate={note.meta.private}
            {...(hl ? { hits: hl } : {})}
            {...(pic ? { pictureHit: { path: pic, words: hl ?? [] } } : {})}
            {...(row && !peek ? { citedRow: row } : {})}
          />
        </div>
        {live ? null : (
          <div
            className="note-body"
            ref={body}
            // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitised by the core renderer
            dangerouslySetInnerHTML={{ __html: note.html }}
          />
        )}
        {after}
      </article>
      {compact ? null : (
        <Rail
          label={railTop ? "To do, links and history" : "Links and history"}
          count={links?.backlinkCount}
          {...(peekCard
            ? {
                preview: JSON.stringify([peek, words, row]),
              }
            : {})}
        >
          {peekFirst ? peekCard : null}
          {railTop}
          {peekFirst ? null : peekCard}
          <section>
            <h2 className="rail-title">Backlinks</h2>
            {links ? (
              <>
                {links.backlinks.length === 0 ? (
                  <p className="rail-empty">
                    {links.inTodo && links.echoed
                      ? "Linked only from To do and the echoes below."
                      : links.inTodo
                        ? "Linked only from the tasks in To do."
                        : links.echoed
                          ? "Linked only from the echoes below."
                          : "No notes link here yet."}
                  </p>
                ) : null}
                {groupByNote(links.backlinks).map(([from, texts]) => (
                  <a className="backlink" key={from} href={noteHref(from)}>
                    <span className="backlink-title">
                      <Breakable text={nameOf(from)} />
                    </span>
                    {/* A daily note's day says where it is; its folder would only repeat it. */}
                    {from.includes("/") && !dayName(from) ? (
                      <span className="backlink-where">{from.slice(0, from.lastIndexOf("/"))}</span>
                    ) : null}
                    {texts.map(({ text, raws, row }) =>
                      row ? (
                        // A row of a table: where it is, and its cells as small label and value pairs,
                        // never the table's pipes (smart tables, step 8).
                        <span className="backlink-text backlink-row" key={text}>
                          <span className="backlink-row-in">A row in {row.in}</span>
                          <span className="backlink-row-pairs">
                            {row.cells.slice(0, PAIRS_SHOWN).map((c, i) => (
                              <span
                                className="backlink-pair"
                                // biome-ignore lint/suspicious/noArrayIndexKey: two columns may share a name
                                key={i}
                                title={`${c.header} ${c.value}`}
                              >
                                <span className="backlink-pair-label">{c.header}</span>{" "}
                                <Marked
                                  text={c.value}
                                  names={linkNames}
                                  as={
                                    day
                                      ? { day, forms: dayForms(c.value, raws, linkNames) }
                                      : undefined
                                  }
                                />
                              </span>
                            ))}
                            {row.cells.length > PAIRS_SHOWN ? (
                              <span className="backlink-pair backlink-pair-more">
                                and {row.cells.length - PAIRS_SHOWN} more
                              </span>
                            ) : null}
                          </span>
                        </span>
                      ) : (
                        <span className="backlink-text" key={text}>
                          <Marked
                            text={text}
                            names={linkNames}
                            as={day ? { day, forms: dayForms(text, raws, linkNames) } : undefined}
                          />
                        </span>
                      ),
                    )}
                  </a>
                ))}
                {links.backlinkCount > links.backlinks.length ? (
                  <p className="rail-empty">
                    and {links.backlinkCount - links.backlinks.length} more
                  </p>
                ) : null}
                {links.inTodo && links.backlinks.length > 0 ? (
                  <p className="rail-empty">{links.inTodo} more in To do</p>
                ) : null}
              </>
            ) : (
              <p className="rail-empty">&nbsp;</p>
            )}
          </section>
          {/* Related, and the cards under it, which it never moves (11 December 2026:
              Backlinks, Related, Around this note, History last). */}
          <RelatedNotes
            path={note.path}
            version={changes.version}
            moving={moving}
            stop={stopRelated}
          >
            <AroundNote
              path={note.path}
              version={changes.version}
              held={changing.current || leftForMove.current === note.path}
              moving={moving}
            />
            <section>
              <h2 className="rail-title" ref={mentionsTitle} tabIndex={-1}>
                Unlinked mentions
              </h2>
              {linkedMention?.for === note.path ? (
                <p className="mention-linked" role="status">
                  {/* The words linked, never the link's brackets (Whiskers 3c kind 1). */}
                  Linked “{linkedMention.words}” in {nameOf(linkedMention.from)}.{" "}
                  <button
                    type="button"
                    ref={mentionUndo}
                    className="mention-action"
                    onKeyDown={(e) => {
                      // One Cmd-Z right after Link, while its Undo holds the focus, takes it back.
                      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
                        e.preventDefault();
                        e.currentTarget.click();
                      }
                    }}
                    aria-disabled={undoingMention || undefined}
                    onClick={() => {
                      // Once: a second press or Cmd-Z while it runs does nothing (Claude review).
                      if (undoingMention) return;
                      const was = linkedMention;
                      setUndoingMention(true);
                      setMentionProblem(undefined);
                      call("change undo", { id: was.change }).then(
                        () => {
                          setUndoingMention(false);
                          setLinkedMention(undefined);
                          reloadMentions(note.path);
                          // The Undo leaves: the focus stays in the section, never on the page's
                          // body, where the next Cmd-Z would reach the open note.
                          if (mentionFocusFree()) mentionsTitle.current?.focus();
                        },
                        (e: Error) => {
                          setUndoingMention(false);
                          setMentionProblem(e.message);
                        },
                      );
                    }}
                  >
                    Undo
                  </button>
                </p>
              ) : null}
              {mentionProblem ? (
                <p className="rail-empty" role="alert">
                  {mentionProblem}
                </p>
              ) : null}
              {mentions === undefined ? <p className="rail-empty">Looking…</p> : null}
              {mentions?.length === 0 && linkedMention?.for !== note.path ? (
                <p className="rail-empty">None.</p>
              ) : null}
              {/* One card a note, its passages under its name once, as the backlinks above. Its
                folder shows, as in Backlinks, so two notes of one name never look alike. */}
              {mentionsByNote(mentions ?? []).map(([from, passages]) => (
                <div className="backlink mention" key={from}>
                  <a className="backlink-title mention-open" href={noteHref(from)}>
                    <Breakable text={nameOf(from)} />
                  </a>
                  {from.includes("/") && !dayName(from) ? (
                    <span className="backlink-where">{from.slice(0, from.lastIndexOf("/"))}</span>
                  ) : null}
                  {passages.map((m) => (
                    <div className="mention-passage" key={`${m.line ?? ""}:${m.text}`}>
                      {m.row ? (
                        // A row of a table: where it is, its cells as label and value pairs, never
                        // the table's pipes (23 November 2026).
                        <span className="backlink-text backlink-row">
                          <span className="backlink-row-in">A row in {m.row.in}</span>
                          <span className="backlink-row-pairs">
                            {m.row.cells.slice(0, PAIRS_SHOWN).map((c, i) => (
                              <span
                                className="backlink-pair"
                                // biome-ignore lint/suspicious/noArrayIndexKey: two columns may share a name
                                key={i}
                                title={`${c.header} ${c.value}`}
                              >
                                <span className="backlink-pair-label">{c.header}</span>{" "}
                                <Marked text={c.value} names={names} />
                              </span>
                            ))}
                            {m.row.cells.length > PAIRS_SHOWN ? (
                              <span className="backlink-pair backlink-pair-more">
                                and {m.row.cells.length - PAIRS_SHOWN} more
                              </span>
                            ) : null}
                          </span>
                        </span>
                      ) : (
                        <span className="backlink-text">
                          <Marked text={withoutCodes(m.text)} names={names} />
                        </span>
                      )}
                      {m.at !== undefined && m.hash ? (
                        <button
                          type="button"
                          className="mention-action"
                          disabled={linkingMention !== undefined}
                          aria-label={`Link this mention in ${nameOf(from)} to ${note.title}`}
                          title={`Make this mention a link to ${note.title}`}
                          onClick={(e) => {
                            const pressed = e.currentTarget;
                            const key = `${from}:${m.at}`;
                            setLinkingMention(key);
                            setMentionProblem(undefined);
                            call<{ words: string; change: number }>("link mention", {
                              note: note.path,
                              from,
                              at: m.at,
                              hash: m.hash,
                            }).then(
                              (r) => {
                                setLinkingMention(undefined);
                                focusMentionUndo.current = r.change;
                                setLinkedMention({
                                  for: note.path,
                                  from,
                                  words: r.words,
                                  change: r.change,
                                });
                                reloadMentions(note.path);
                              },
                              (e: Error) => {
                                setLinkingMention(undefined);
                                setMentionProblem(e.message);
                                reloadMentions(note.path);
                                // Back where it was, or to the section if the passage has gone.
                                requestAnimationFrame(() => {
                                  if (mentionFocusFree())
                                    (pressed.isConnected
                                      ? pressed
                                      : mentionsTitle.current
                                    )?.focus();
                                });
                              },
                            );
                          }}
                        >
                          {linkingMention === `${from}:${m.at}` ? "Linking…" : "Link"}
                        </button>
                      ) : null}
                    </div>
                  ))}
                </div>
              ))}
            </section>
            <HistoryPanel
              path={note.path}
              version={historyVersion}
              onRestored={() => setReload((n) => n + 1)}
              // While the note is open in the editor, the editor makes a put-back, so it never
              // races typing and one Cmd-Z takes it out.
              editor={() => (live ? liveControl.current : undefined)}
            />
          </RelatedNotes>
        </Rail>
      )}
      <HoverPreview container={body} version={changes.version} />
    </div>
  );
}
