// The Trash: a sheet from the right, under the top bar, over whatever screen is showing
// (docs/trash-plan.md, step 4; design/mockups/trash-sheet-*.png, built as drawn, 29 November
// 2026). The list on the left under day headings, a folder and notes removed together as one row
// each; the chosen note read on the right as a note at rest is drawn; search with its Private chip;
// several rows chosen with Shift and Cmd; Put back with Undo on the line. Not a screen: no route,
// the page under it unchanged, closed by Escape back to where the user was. Every action is a command
// (`trash list`, `trash search`, `trash show`, `trash restore`, `trash remove`, `trash empty`,
// `change undo`); what the rows say is worked out in trashModel.ts.
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { CommandFailed, call, withFileKeys } from "./api.ts";
import { countMark } from "./countSource.ts";
import { samePath } from "./filesGroup.ts";
import { Bin, ChevronLeft, Close, Dots, Magnifier } from "./icons.tsx";
import { newRowsHeld } from "./live/newRowWatch.ts";
import { focusFree } from "./live/trashCard.ts";
import { FolderRows, folderLabel, folderRows, pickable, useFolders } from "./Move.tsx";
import { Mascot } from "./mascot/Mascot.tsx";
import { Opening } from "./Opening.tsx";
import { PrivateMark } from "./privateMark.tsx";
import { leaveTo, noteHref } from "./route.ts";
import {
  type Choice,
  choose,
  clashName,
  type Deletion,
  deletionRow,
  type Entry,
  entriesLine,
  entryRow,
  folderOf,
  type Hit,
  hitRow,
  isDailyNote,
  type Mark,
  matchWords,
  mostlyCjk,
  nameOfPath,
  namesWords,
  onlyPrivate,
  pieces,
  type RestoreInput,
  type Row,
  removedWords,
  restoreInputs,
  searchTerms,
  sections,
  shellQuote,
  visibleOrder,
  whereWords,
} from "./trashModel.ts";
import { usePiece } from "./usePiece.ts";

/** What `trash show` answers. */
interface Shown {
  id: string;
  path: string;
  kind: "note" | "file" | "folder" | "picked";
  title: string;
  html?: string;
  text?: string;
  entries?: Entry[];
}

interface Restored {
  path: string;
  placed: { id: string; from: string; to: string }[];
  made: string[];
  change: number;
  madePrivate?: number;
}

interface Removed {
  preview: boolean;
  deletions: number;
  files: number;
  notes: number;
  notHeld: { id: string; path: string }[];
  historyUnread: boolean;
  token: string;
  changes: number[];
}

/** The line at the foot: what was just done, with Open and Undo, or what went wrong. */
type Line =
  | { done: string; name?: string; after?: string; open?: string; undo?: number[] }
  | { problem: string };

/** A card beside the chosen row, or over the list, asking before anything happens. */
type Card =
  | {
      kind: "clash";
      rows: Row[];
      inputs: RestoreInput[];
      path: string;
      name?: string;
      message: string;
    }
  | { kind: "folder"; rows: Row[]; inputs: RestoreInput[] }
  | {
      kind: "ask";
      rows: Row[];
      message: string;
      answer: string;
      run: () => void;
    }
  | { kind: "remove"; rows: Row[]; input: Record<string, unknown>; preview: Removed }
  | { kind: "empty"; preview: Removed }
  | { kind: "forget"; row: Row };

/** The rows' menu: a row's, by the pointer or Shift-F10; or the sheet's own "⋯". */
type Menu = { key: string; x: number; y: number } | { head: true };

const WIDE = "(min-width: 1280px)";
const LIST_LIMIT = 200;
/** The most `trash list` gives at once. */
const LIST_MOST = 1000;

function useWide(): boolean {
  const [wide, setWide] = useState(
    () => typeof matchMedia !== "function" || matchMedia(WIDE).matches,
  );
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const m = matchMedia(WIDE);
    const change = () => setWide(m.matches);
    m.addEventListener("change", change);
    return () => m.removeEventListener("change", change);
  }, []);
  return wide;
}

const reducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Words with their marks drawn in the highlight colour. */
function Marked({ text, marks }: { text: string; marks: Mark[] }) {
  if (marks.length === 0) return <>{text}</>;
  return (
    <>
      {pieces(text, marks).map((p, i) =>
        p.mark ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: pieces of one fixed text, in order
          <mark key={i}>{p.text}</mark>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: pieces of one fixed text, in order
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

/** The words searched for, marked in the preview's drawn note: in its text only, never its marks. */
function markIn(root: HTMLElement, terms: string[]) {
  const words = terms.filter(Boolean);
  if (words.length === 0) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const found: Text[] = [];
  for (let n = walker.nextNode(); n && found.length < 2000; n = walker.nextNode())
    if (!(n.parentElement?.closest("mark, code, pre, script, style, iframe") ?? null))
      found.push(n as Text);
  for (const node of found) {
    const text = node.data;
    const lower = text.toLocaleLowerCase();
    const ranges: Mark[] = [];
    for (const w of words)
      for (let at = lower.indexOf(w); at >= 0; at = lower.indexOf(w, at + w.length))
        ranges.push([at, at + w.length]);
    if (ranges.length === 0) continue;
    const frag = document.createDocumentFragment();
    for (const p of pieces(text, ranges)) {
      if (p.mark) {
        const m = document.createElement("mark");
        m.textContent = p.text;
        frag.append(m);
      } else frag.append(p.text);
    }
    node.replaceWith(frag);
  }
}

/** The row a card sits beside. */
const cardRow = (c: Card): string | undefined =>
  c.kind === "forget" ? c.row.key : c.kind === "empty" ? undefined : c.rows[0]?.key;

/** The top bar's Trash word, and the sheet it opens. */
export function TrashSheet({ version }: { version: number }) {
  const [open, setOpen] = useState(false);
  // Where the focus was when the sheet opened: it goes back there when the sheet closes.
  const before = useRef<HTMLElement | null>(null);
  // The deletion a link's card asked to look at (trash plan 4.6): its row chosen, in view.
  const [look, setLook] = useState<Look | undefined>();
  const show = useCallback((to?: Look) => {
    setLook(to ? { ...to } : undefined);
    setOpen((was) => {
      if (!was) {
        const a = document.activeElement;
        before.current = a instanceof HTMLElement && !a.closest(".trash-sheet") ? a : null;
      }
      return true;
    });
    // Already open: the search box takes the focus again; the list does, at the row asked for.
    const box = () =>
      document.querySelector<HTMLInputElement>(".trash-sheet .trash-search")?.focus();
    if (to) box();
    else requestAnimationFrame(box);
  }, []);
  const close = useCallback((went?: boolean) => {
    setOpen(false);
    const back = before.current;
    before.current = null;
    // Closed for a note it opened: that note has the page, not what was there before.
    if (went) return;
    // The page under it keeps its cursor, selection and undo; the focus goes back where it was.
    requestAnimationFrame(() => {
      if (back?.isConnected) back.focus({ preventScroll: true });
    });
  }, []);

  // The Files panel's Trash row opens it, and a link's card at the deletion it names.
  useEffect(() => {
    const asked = (e: Event) => {
      const to = (e as CustomEvent<Partial<Look> | null>).detail;
      show(to?.id ? { id: to.id, ...(to.path ? { path: to.path } : {}) } : undefined);
    };
    window.addEventListener("pompom-open-trash", asked);
    return () => window.removeEventListener("pompom-open-trash", asked);
  }, [show]);

  return (
    <>
      <button
        type="button"
        className="trash-button"
        aria-expanded={open}
        aria-label="Trash"
        title="Trash"
        // The note keeps the focus as the sheet opens, so it goes back there when it closes.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => (open ? close() : show())}
      >
        <Bin />
        <span className="trash-word">Trash</span>
      </button>
      {open ? <Sheet version={version} look={look} onClose={close} /> : null}
    </>
  );
}

/** What a link's card asked to look at: a deletion, and the one note of it the link names. */
interface Look {
  id: string;
  path?: string;
}

function Sheet({
  version,
  look,
  onClose,
}: {
  version: number;
  look: Look | undefined;
  onClose: (went?: boolean) => void;
}) {
  const piece = usePiece("trash");
  const wide = useWide();
  const [list, setList] = useState<{
    deletions: Deletion[];
    at: number;
    next?: string;
    /** Which read it came from (`reads`): one behind it is about to be replaced. */
    read: number;
  }>();
  const [listProblem, setListProblem] = useState<string>();
  const [words, setWords] = useState("");
  const [privateOnly, setPrivateOnly] = useState(false);
  const [hits, setHits] = useState<{ words: string; results: Hit[] }>();
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [entries, setEntries] = useState<ReadonlyMap<string, Entry[]>>(new Map());
  const [active, setActive] = useState<string>();
  const [choice, setChoice] = useState<Choice>({ keys: [] });
  const [previewing, setPreviewing] = useState(false);
  const [line, drawLine] = useState<Line>();
  // The line as last said, and the put-back still on its way, for an undo asked before it is drawn.
  const said = useRef<Line | undefined>(undefined);
  const acting = useRef<Promise<unknown> | undefined>(undefined);
  const setLine = useCallback((l: Line | undefined) => {
    said.current = l;
    drawLine(l);
  }, []);
  const [card, setCard] = useState<Card>();
  const [menu, setMenu] = useState<Menu>();
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const [top, setTop] = useState<number>();
  const sheet = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const listbox = useRef<HTMLDivElement>(null);

  // Under the top bar, whatever its height.
  useLayoutEffect(() => {
    const bar = document.querySelector(".topbar");
    if (bar) setTop(Math.round(bar.getBoundingClientRect().bottom));
  }, []);
  // The search box takes the focus as soon as it is drawn (once the piece is known to be on).
  const focused = useRef(false);
  useEffect(() => {
    if (focused.current || !box.current) return;
    focused.current = true;
    box.current.focus({ preventScroll: true });
  });

  // The list, read again whenever the vault changes. Only the latest read speaks: an older reply
  // arriving last never replaces newer rows (an outside review, 8 December 2026).
  const reads = useRef(0);
  /** How many are shown: a read again brings as many, so a row further down is never lost by it. */
  const held = useRef(0);
  held.current = list?.deletions.length ?? 0;
  const load = useCallback(() => {
    const mine = ++reads.current;
    call<{ deletions: Deletion[]; at: number; next?: string }>("trash list", {
      limit: Math.min(LIST_MOST, Math.max(LIST_LIMIT, held.current)),
    }).then(
      (r) => {
        if (mine !== reads.current) return;
        setList({ ...r, read: mine });
        setListProblem(undefined);
      },
      (e: Error) => {
        if (mine !== reads.current) return;
        setListProblem(e.message);
        // The list shown stays the one in hand, its next part still to be had.
        setList((l) => l && { ...l, read: mine });
      },
    );
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again whenever the vault changes
  useEffect(load, [load, version]);

  /** The part being read now, by its list and where it starts: never asked for twice. */
  const adding = useRef<string | undefined>(undefined);
  const more = () => {
    // The next part belongs to the list shown, never to one about to take its place.
    if (!list?.next || list.read !== reads.current) return;
    const mine = list.read;
    const after = list.next;
    const part = `${mine}:${after}`;
    if (adding.current === part) return;
    adding.current = part;
    call<{ deletions: Deletion[]; at: number; next?: string }>("trash list", {
      limit: LIST_LIMIT,
      after,
    })
      .then(
        (r) => {
          if (mine !== reads.current) return;
          setListProblem(undefined);
          setList((l) =>
            l && l.read === mine && l.next === after
              ? {
                  deletions: [...l.deletions, ...r.deletions],
                  at: l.at,
                  read: mine,
                  ...(r.next ? { next: r.next } : {}),
                }
              : l,
          );
        },
        (e: Error) => {
          if (mine === reads.current) setListProblem(e.message);
        },
      )
      .finally(() => {
        if (adding.current === part) adding.current = undefined;
      });
  };

  // Search: results as you type, the latest words winning.
  const typed = words.trim();
  const searching = piece && typed !== "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: searched again whenever the vault changes
  useEffect(() => {
    if (!searching) {
      setHits(undefined);
      return;
    }
    const ctl = new AbortController();
    call<{ results: Hit[] }>(
      "trash search",
      { words: typed, private: privateOnly, limit: 50 },
      ctl.signal,
    ).then(
      (r) => setHits({ words: typed, results: r.results }),
      (e: Error) => {
        if (e.name !== "AbortError") setHits({ words: typed, results: [] });
      },
    );
    return () => ctl.abort();
  }, [searching, typed, privateOnly, version]);

  // A deletion's files, read once when its row is opened (or its preview or third line needs them).
  const asked = useRef(new Set<string>());
  // What a link's card asked to look at, and the last of those chosen or given up.
  const looked = useRef<Look | undefined>(undefined);
  const lookNow = useRef(look);
  lookNow.current = look;
  const needEntries = useCallback(
    (id: string) => {
      if (!piece || asked.current.has(id)) return;
      asked.current.add(id);
      call<Shown>("trash show", { id }).then(
        (s) => setEntries((m) => new Map(m).set(id, s.entries ?? [])),
        (e: Error) => {
          asked.current.delete(id);
          // Said when a link's card waits for them; its folder opened again by hand reads them again.
          if (lookNow.current?.id === id && looked.current !== lookNow.current)
            setListProblem(e.message);
        },
      );
    },
    [piece],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: what the vault holds changed; ask again
  useEffect(() => {
    asked.current.clear();
    setEntries(new Map());
  }, [version]);

  // One time until the list is read: a new one at each drawing made the rows anew, which set the
  // choice anew, which drew again, round and round until the list came (25 December 2026).
  const [since] = useState(Date.now);
  const now = list?.at ?? since;
  const leavesOf = useMemo(
    () => new Map((list?.deletions ?? []).map((d) => [d.id, d.leaves])),
    [list],
  );
  const byId = useMemo(() => new Map((list?.deletions ?? []).map((d) => [d.id, d])), [list]);

  // The rows shown: search results, or the list under its day headings (the Private chip keeping
  // only what was private), and the files of each opened row beneath it.
  const rows = useMemo(() => {
    let out: Row[];
    if (searching) {
      const seen = new Set<string>();
      out = (hits?.results ?? [])
        .map((h) => hitRow(h, now, hits?.words ?? typed, leavesOf.get(h.id)))
        .filter((r) => !seen.has(r.key) && seen.add(r.key));
    } else {
      out = (list?.deletions ?? []).map((d, i) => {
        const r = deletionRow(d, now, i);
        const files = entries.get(d.id);
        // Notes removed together say what they were.
        if (r.kind === "picked" && files?.length) {
          const text = entriesLine(files);
          return { ...r, excerpt: { text, marks: [], cjk: mostlyCjk(text) } };
        }
        return r;
      });
      if (privateOnly) out = onlyPrivate(out);
    }
    return out;
  }, [searching, hits, list, now, typed, leavesOf, entries, privateOnly]);

  const entryRows = useMemo(() => {
    const m = new Map<string, Row[]>();
    for (const r of rows) {
      const d = byId.get(r.id) ?? {
        id: r.id,
        path: r.at,
        deletedAt: r.deletedAt,
        private: r.private,
      };
      const files = entries.get(r.id);
      if (r.opens && files)
        m.set(
          r.key,
          files.map((e) => entryRow(d, e)),
        );
    }
    return m;
  }, [rows, entries, byId]);

  // Rows sliding out after a put-back are no longer among those the keys move through.
  const order = useMemo(
    () => visibleOrder(rows, opened, entryRows).filter((r) => !leaving.has(r.key)),
    [rows, opened, entryRows, leaving],
  );
  const keys = useMemo(() => order.map((r) => r.key), [order]);
  const rowOf = useCallback((key?: string) => order.find((r) => r.key === key), [order]);

  // The picked rows in view say what they held: read their files, a few at a time.
  useEffect(() => {
    if (searching) return;
    for (const r of rows.filter((x) => x.kind === "picked").slice(0, 12)) needEntries(r.id);
  }, [rows, searching, needEntries]);

  // The keys' row stays one that is shown: the first, when it went (put back, or searched away).
  useEffect(() => {
    if (active && keys.includes(active)) return;
    const first = keys[0];
    setActive(first);
    setChoice(first ? { keys: [first], anchor: first } : { keys: [] });
  }, [keys, active]);

  const toggleOpen = (r: Row, to?: boolean) => {
    if (!r.opens) return;
    const now = to ?? !opened.has(r.key);
    if (now) needEntries(r.id);
    setOpened((s) => {
      const next = new Set(s);
      if (now) next.add(r.key);
      else next.delete(r.key);
      return next;
    });
  };

  // The row a link's card asked for: chosen once, when the list first holds it (its next parts read
  // until it does), and the keys go on from there. A choice or words of the user's own meanwhile end
  // it, and the focus moves only from the card, the page's body or the search box (rule 15).
  const lookOver = () => {
    looked.current = look;
  };
  // Already open on a search, or on a narrow window's preview: the list is shown for it.
  useEffect(() => {
    if (!look) return;
    setWords("");
    setPrivateOnly(false);
    setPreviewing(false);
  }, [look]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again as the list grows
  useEffect(() => {
    if (!look || looked.current === look || !list) return;
    if (searching || privateOnly || (!wide && previewing)) return;
    let key = `d:${look.id}`;
    if (!keys.includes(key)) {
      // A read on its way may hold it.
      if (list.read !== reads.current) return;
      if (list.next) return more();
      looked.current = look;
      // Over the list, so an Undo on the line stays.
      setListProblem("That note is no longer in the trash.");
      return;
    }
    // Removed with others (a folder, or notes together): the one note asked for is chosen among
    // them, so Put back brings that one back, as the card's does, never all of them.
    const wanted = look.path;
    const group = wanted !== undefined ? rowOf(key) : undefined;
    if (group?.opens && wanted !== undefined) {
      if (!opened.has(key)) return toggleOpen(group, true);
      const files = entryRows.get(key);
      if (!files) return needEntries(look.id);
      const one = files.find((r) => r.path !== undefined && samePath(r.path, wanted));
      if (!one) {
        // Never the whole row in its place: Put back would bring back all of it.
        looked.current = look;
        setListProblem("That note is not among these.");
        return;
      }
      key = one.key;
    }
    looked.current = look;
    focused.current = true;
    setActive(key);
    setChoice({ keys: [key], anchor: key });
    const a = document.activeElement;
    if (a === box.current || focusFree(a, document.body))
      listbox.current?.focus({ preventScroll: true });
  }, [look, list, keys, searching, privateOnly, wide, previewing, opened, entryRows]);

  const current = rowOf(active);
  const chosen = useMemo(() => {
    const picked = order.filter((r) => choice.keys.includes(r.key));
    return picked.length > 1 ? picked : current ? [current] : [];
  }, [order, choice, current]);

  // The chosen row in view.
  useEffect(() => {
    if (!active) return;
    listbox.current
      ?.querySelector(`[data-key="${CSS.escape(active)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  /** Whether this sheet is still the one shown. */
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  /** The note under the sheet asks about a new row begun in it: the sheet goes, so that is seen. */
  const asksUnder = () => {
    if (newRowsHeld() && here.current) onClose();
  };
  /** Opening a note put back, or the one there now: the sheet stays unless it was asked to close. */
  const go = (path: string, closing: boolean) => {
    if (!closing) {
      void leaveTo(noteHref(path)).then((went) => {
        if (!went) asksUnder();
      });
      return;
    }
    // Put back, then opened by Pompom: in place (docs/stale-page-plan.md, 3). The sheet, with its
    // Open and Undo, closes only once the note under it has let the page go.
    void leaveTo(noteHref(path), { inPlace: true }).then((went) => {
      // Closed meanwhile, and perhaps opened again: that one stays.
      if (went && here.current) onClose(true);
      else if (!went) asksUnder();
    });
  };

  /** The rows leave the list with a short slide, none with reduced motion. */
  const leave = (gone: Row[]) => {
    const ks = gone.map((r) => r.key);
    setLeaving((s) => new Set([...s, ...ks]));
    setTimeout(load, reducedMotion() ? 0 : 150);
  };
  // A fresh list has its own rows: what was leaving is gone from it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: cleared when the list is read again
  useEffect(() => setLeaving(new Set()), [list]);

  /**
   * Put back what is chosen: whole deletions in one change, the files of a group in one more (each
   * undone by Undo on the line, together). A question (privacy, a daily note, a name taken) is asked
   * on a card beside the row, and its answer carries on from where the put-back stopped.
   */
  const putBackNow = async (
    which: Row[],
    o: {
      open?: boolean;
      extra?: Record<string, unknown>;
      inputs?: RestoreInput[];
      done?: { changes: number[]; placed: Restored["placed"]; made: string[] };
    } = {},
  ) => {
    if (which.length === 0) return;
    setCard(undefined);
    setMenu(undefined);
    const inputs = o.inputs ?? restoreInputs(which);
    const changes = [...(o.done?.changes ?? [])];
    const placed = [...(o.done?.placed ?? [])];
    const made = [...(o.done?.made ?? [])];
    const name = namesWords(which);
    for (const [i, input] of inputs.entries()) {
      try {
        const r = await call<Restored>("trash restore", { ...input, ...o.extra });
        changes.push(r.change);
        placed.push(...r.placed);
        made.push(...r.made);
      } catch (e) {
        const rest = inputs.slice(i);
        const done = { changes, placed, made };
        if (changes.length) setLine({ done: "Put back", name: `part of ${name}`, undo: changes });
        if (e instanceof CommandFailed && e.code === "privacy_change")
          return setCard({
            kind: "ask",
            rows: which,
            message: e.message,
            answer:
              e.data.becomes === "private"
                ? "Put back, and make it private"
                : "Put back, and it is no longer private",
            run: () =>
              void putBack(which, {
                ...o,
                inputs: rest,
                done,
                extra: { ...o.extra, privacy: "accept", confirm: e.data.token ?? "" },
              }),
          });
        if (e instanceof CommandFailed && e.code === "daily_change")
          return setCard({
            kind: "ask",
            rows: which,
            message: e.message,
            answer: "Put it back out of Daily",
            run: () =>
              void putBack(which, {
                ...o,
                inputs: rest,
                done,
                extra: { ...o.extra, daily: "accept" },
              }),
          });
        // Something is at its place now: nothing is replaced, ever; the card offers the ways on.
        if (e instanceof CommandFailed && e.code === "refused" && e.data.path && !o.extra?.to)
          return setCard({
            kind: "clash",
            rows: which,
            inputs: rest,
            path: e.data.path,
            ...(e.data.name ? { name: e.data.name } : {}),
            message: e.message,
          });
        return setLine({ problem: `${name} was not put back: ${(e as Error).message}` });
      }
    }
    const one = placed.length === 1 ? placed[0] : undefined;
    const note = one && /\.md$/i.test(one.to) ? one.to : undefined;
    const moved = one !== undefined && one.from !== one.to;
    const elsewhere = moved && folderOf(one.to) !== folderOf(one.from);
    const after = [
      ...(elsewhere ? [`in ${whereWords(folderOf(one.to))}`] : []),
      ...made.map((f) => `· ${f} was made again`),
    ].join(" ");
    setLine({
      done: "Put back",
      name: moved ? nameOfPath(one.to) : name,
      ...(after ? { after } : {}),
      ...(note ? { open: note } : {}),
      undo: changes,
    });
    setChoice({ keys: [] });
    leave(which);
    if (o.open && note) go(note, true);
  };

  const putBack = (...which: Parameters<typeof putBackNow>) => {
    const now = putBackNow(...which);
    acting.current = now;
    void now.finally(() => {
      if (acting.current === now) acting.current = undefined;
    });
    return now;
  };

  /**
   * Undo on the line, or Cmd-Z in the sheet: the last action's changes, newest first. Pressed while
   * a put-back is still on its way, it waits for it and undoes it.
   */
  const undo = async () => {
    if (acting.current) {
      const was = said.current;
      await acting.current;
      // It put nothing back (a question is asked instead): an earlier action is not undone for it.
      if (said.current === was) return;
    }
    const l = said.current;
    if (!l || !("undo" in l) || !l.undo?.length) return;
    try {
      for (const c of [...l.undo].reverse()) await call("change undo", { id: c });
      setLine({ done: "Undone" });
      load();
    } catch (e) {
      setLine({ problem: `Not undone: ${(e as Error).message}` });
    }
  };

  /** Remove from the trash for good: first what it removes, asked on a card. */
  const askRemove = async (which: Row[]) => {
    setMenu(undefined);
    const whole = which.every((r) => r.path === undefined);
    const first = which[0];
    if (!first) return;
    const input: Record<string, unknown> =
      whole && which.length > 1
        ? { id: first.id, also: which.slice(1).map((r) => r.id) }
        : { id: first.id, ...(first.path !== undefined ? { path: first.path } : {}) };
    const rowsAsked = whole ? which : [first];
    try {
      const preview = await call<Removed>("trash remove", { ...input, preview: true });
      setCard({ kind: "remove", rows: rowsAsked, input, preview });
    } catch (e) {
      setLine({ problem: (e as Error).message });
    }
  };
  const remove = async (c: Extract<Card, { kind: "remove" }>) => {
    setCard(undefined);
    try {
      const r = await call<Removed>("trash remove", { ...c.input, confirm: c.preview.token });
      setLine({
        done: "Removed",
        name: namesWords(c.rows),
        after: "from the trash",
        undo: r.changes,
      });
      leave(c.rows);
    } catch (e) {
      setLine({ problem: (e as Error).message });
    }
  };
  const askEmpty = async () => {
    setMenu(undefined);
    try {
      const preview = await call<Removed>("trash empty", { preview: true });
      setCard({ kind: "empty", preview });
    } catch (e) {
      setLine({ problem: (e as Error).message });
    }
  };
  const empty = async (c: Extract<Card, { kind: "empty" }>) => {
    setCard(undefined);
    try {
      const r = await call<Removed>("trash empty", { confirm: c.preview.token });
      setLine({ done: "Emptied the trash", undo: r.changes });
      load();
    } catch (e) {
      setLine({ problem: (e as Error).message });
    }
  };

  const copyText = async (r: Row) => {
    setMenu(undefined);
    try {
      const s = await call<Shown>("trash show", { id: r.id, ...(r.path ? { path: r.path } : {}) });
      await navigator.clipboard.writeText(s.text ?? "");
      setLine({ done: "Copied", name: r.title });
    } catch (e) {
      setLine({ problem: (e as Error).message });
    }
  };

  // Choosing rows, by the pointer.
  const pick = (r: Row, e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => {
    lookOver();
    const how = e.shiftKey ? "range" : e.metaKey || e.ctrlKey ? "toggle" : "one";
    setChoice((c) => choose(c, r.key, how, keys));
    setActive(r.key);
    // A card stays only beside its own row.
    setCard((c) => (c && cardRow(c) === r.key ? c : undefined));
    // On a narrow window, a row is tapped to read it: the preview takes the list's place.
    if (!wide && piece && how === "one") setPreviewing(true);
  };

  /** The keys' row moves by one; with Shift, the rows between are chosen too. */
  const step = (by: number, extend: boolean) => {
    if (keys.length === 0) return;
    lookOver();
    const at = active ? keys.indexOf(active) : -1;
    const next = keys[Math.min(keys.length - 1, Math.max(0, at + by))] as string;
    setActive(next);
    setChoice((c) =>
      extend
        ? choose(
            c.anchor ? c : { keys: [], ...(active ? { anchor: active } : {}) },
            next,
            "range",
            keys,
          )
        : { keys: [next], anchor: next },
    );
  };

  /** A row's menu, by right-click or the keys: on the rows chosen when it is one of them. */
  const menuFor = (r: Row, x?: number, y?: number) => {
    lookOver();
    if (!choice.keys.includes(r.key)) {
      setActive(r.key);
      setChoice({ keys: [r.key], anchor: r.key });
    }
    openMenuAt(r, x, y);
  };

  const openMenuAt = (r: Row, x?: number, y?: number) => {
    const el = listbox.current?.querySelector(`[data-key="${CSS.escape(r.key)}"]`);
    const box = el?.getBoundingClientRect();
    setMenu({
      key: r.key,
      x: x ?? (box ? box.left + 24 : 0),
      y: y ?? (box ? box.bottom - 4 : 0),
    });
  };

  // The sheet's keys (trash plan 4.9), heard on the sheet itself while the focus is in it.
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const k = e.key;
    const mod = e.metaKey || e.ctrlKey;
    const inBox = e.target === box.current;
    const inField = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    const handled = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (k === "Escape") {
      handled();
      if (menu) setMenu(undefined);
      else if (card) setCard(undefined);
      else if (!wide && previewing) setPreviewing(false);
      else if (words) setWords("");
      else onClose();
      return;
    }
    if (!mod && !e.altKey) e.stopPropagation();
    // A field of a card (the folder picker) keeps its own keys, and a button its Enter and Space.
    if (inField && !inBox) return;
    if ((k === "Enter" || k === " ") && (e.target as Element).closest("button, a")) return;
    if (mod && !e.shiftKey && k.toLowerCase() === "z") {
      // In the box with words in it, Cmd-Z takes back typing as usual.
      if (inBox && words) return;
      const l = said.current;
      if (acting.current || (l && "undo" in l && l.undo?.length)) {
        handled();
        void undo();
      }
      return;
    }
    if (menu) return;
    if (k === "ArrowDown" || k === "ArrowUp") {
      handled();
      // From the box, Down goes into the list at its row; Up stays in the box.
      if (inBox && k === "ArrowUp") return;
      if (!inBox) step(k === "ArrowDown" ? 1 : -1, e.shiftKey);
      listbox.current?.focus({ preventScroll: true });
      return;
    }
    if (inBox) {
      if (k === "Enter" && keys.length) {
        handled();
        listbox.current?.focus({ preventScroll: true });
      }
      return;
    }
    if (k === "ArrowRight" && current) {
      handled();
      if (current.opens && !opened.has(current.key)) toggleOpen(current, true);
      else if (current.opens) step(1, false);
      return;
    }
    if (k === "ArrowLeft" && current) {
      handled();
      if (current.parent) {
        setActive(current.parent);
        setChoice({ keys: [current.parent], anchor: current.parent });
      } else if (opened.has(current.key)) toggleOpen(current, false);
      return;
    }
    if (k === "Enter" && chosen.length) {
      handled();
      void putBack(chosen, { open: mod });
      return;
    }
    if (((k === "F10" && e.shiftKey) || k === "ContextMenu") && current) {
      handled();
      menuFor(current);
      return;
    }
    // Typing goes to the search box, wherever the focus is in the sheet.
    if (k.length === 1 && !mod && !e.altKey && piece) box.current?.focus({ preventScroll: true });
    // The page under the sheet hears none of its plain keys (its letters and Space mean other
    // things at rest and on Today); chords such as Cmd-K still reach the page.
  };

  // A card sits beside its row, in the list: on a narrow window the preview makes way for it.
  const beside = card !== undefined && card.kind !== "empty" && card.kind !== "remove";
  useEffect(() => {
    if (beside && !wide) setPreviewing(false);
  }, [beside, wide]);

  const empty0 = list !== undefined && list.deletions.length === 0 && !searching;
  const bare = empty0 && !line;
  // An empty trash has no search box: the focus it held would fall to the page, and the sheet would
  // no longer hear Escape. The sheet takes it instead, unless it is somewhere else on the page.
  useLayoutEffect(() => {
    if (bare && document.activeElement === document.body)
      sheet.current?.focus({ preventScroll: true });
  }, [bare]);
  const menuRow = menu && "key" in menu ? rowOf(menu.key) : undefined;
  const showList = wide || !previewing;
  const showPreview = piece && (wide || previewing);

  return (
    <div
      ref={sheet}
      className={`trash-sheet${wide ? " is-wide" : ""}${empty0 ? " is-empty" : ""}${showPreview && !wide ? " is-previewing" : ""}`}
      role="dialog"
      aria-modal="false"
      aria-label="Trash"
      tabIndex={-1}
      style={top !== undefined ? { top } : undefined}
      onKeyDown={onKeyDown}
    >
      <div className="trash-head">
        {!wide && previewing ? (
          <button
            type="button"
            className="trash-back"
            onClick={() => setPreviewing(false)}
            aria-label="Back to the list"
          >
            <ChevronLeft />
            Back
          </button>
        ) : (
          <h2>Trash</h2>
        )}
        {empty0 ? null : (
          <span className="trash-sub">
            Removed notes stay here for 30 days, and in history after that.
          </span>
        )}
        <span className="trash-head-space" />
        <button
          type="button"
          className="trash-icon"
          aria-label="More"
          title="More: Empty the trash…"
          aria-haspopup="menu"
          aria-expanded={menu !== undefined && "head" in menu}
          onClick={() => setMenu((m) => (m && "head" in m ? undefined : { head: true }))}
        >
          <Dots />
        </button>
        <button
          type="button"
          className="trash-icon"
          aria-label="Close the trash"
          title="Close (Escape)"
          onClick={() => onClose()}
        >
          <Close />
        </button>
        {menu && "head" in menu ? (
          <div className="trash-menu is-head" role="menu" aria-label="Trash">
            <button
              type="button"
              role="menuitem"
              disabled={!list?.deletions.length}
              onClick={() => void askEmpty()}
            >
              Empty the trash…
            </button>
          </div>
        ) : null}
      </div>

      {listProblem && !list ? (
        <p className="trash-problem trash-full">{listProblem}</p>
      ) : bare ? (
        <div className="trash-empty trash-full">
          <div>
            <Mascot mood="sleepy" size={132} title="" />
            <p className="trash-say">
              The trash is empty. Notes you remove stay here for 30 days, so you can put them back.
            </p>
          </div>
        </div>
      ) : (
        <>
          {showList ? (
            <div className="trash-list-side">
              {piece ? (
                <div className="trash-searchrow">
                  <label className="trash-box">
                    <Magnifier />
                    <input
                      ref={box}
                      className="trash-search"
                      type="search"
                      placeholder="Search the trash"
                      aria-label="Search the trash"
                      value={words}
                      onChange={(e) => {
                        lookOver();
                        setWords(e.target.value);
                      }}
                      spellCheck={false}
                      autoComplete="off"
                    />
                  </label>
                  <div className="trash-chips">
                    <button
                      type="button"
                      className="trash-chip"
                      aria-pressed={privateOnly}
                      title="Only what was private"
                      onClick={() => {
                        lookOver();
                        setPrivateOnly((p) => !p);
                      }}
                    >
                      <span className="files-lock trash-chip-lock" aria-hidden="true" />
                      Private
                    </button>
                  </div>
                </div>
              ) : null}
              {listProblem ? <p className="trash-problem">{listProblem}</p> : null}
              <div
                ref={listbox}
                className="trash-list"
                role="listbox"
                aria-label="Trash"
                aria-multiselectable="true"
                tabIndex={0}
                aria-activedescendant={active ? `trash-row-${keys.indexOf(active)}` : undefined}
              >
                {searching && hits && hits.words === typed && rows.length === 0 ? (
                  <div className="trash-none" role="presentation">
                    <p>Nothing in the trash matches {typed}</p>
                    <button
                      type="button"
                      className="trash-link"
                      onClick={() => {
                        onClose();
                        window.dispatchEvent(
                          new CustomEvent("pompom-search", { detail: { words: typed } }),
                        );
                      }}
                    >
                      Search all notes
                    </button>
                  </div>
                ) : null}
                {list === undefined ? (
                  <div className="trash-wait" role="presentation">
                    <Opening className="trash-note" />
                  </div>
                ) : null}
                {!searching && privateOnly && rows.length === 0 && list?.deletions.length ? (
                  <div className="trash-none" role="presentation">
                    <p>Nothing private is in the trash.</p>
                  </div>
                ) : null}
                {(searching ? [{ heading: undefined, rows }] : sections(rows, now)).map((s) => [
                  s.heading ? (
                    <div key={`h:${s.heading}`} className="trash-day" role="presentation">
                      {s.heading}
                    </div>
                  ) : null,
                  ...s.rows.flatMap((r) => [
                    <RowItem
                      key={r.key}
                      row={r}
                      id={`trash-row-${keys.indexOf(r.key)}`}
                      active={r.key === active}
                      chosen={choice.keys.includes(r.key)}
                      leaving={leaving.has(r.key)}
                      opened={opened.has(r.key)}
                      onPick={pick}
                      onOpen={() => toggleOpen(r)}
                      onPutBack={() => void putBack([r])}
                      onPutBackOpen={() => void putBack([r], { open: true })}
                      onMenu={(x, y) => menuFor(r, x, y)}
                    />,
                    cardFor(r),
                    ...(r.opens && opened.has(r.key)
                      ? (entryRows.get(r.key) ?? [{ key: `${r.key}:wait` } as Row]).flatMap((c) =>
                          c.key.endsWith(":wait")
                            ? [
                                <div key={c.key} className="trash-wait" role="presentation">
                                  <Opening className="trash-note" />
                                </div>,
                              ]
                            : [
                                <RowItem
                                  key={c.key}
                                  row={c}
                                  id={`trash-row-${keys.indexOf(c.key)}`}
                                  active={c.key === active}
                                  chosen={choice.keys.includes(c.key)}
                                  leaving={leaving.has(c.key) || leaving.has(r.key)}
                                  opened={false}
                                  onPick={pick}
                                  onOpen={() => {}}
                                  onPutBack={() => void putBack([c])}
                                  onPutBackOpen={() => void putBack([c], { open: true })}
                                  onMenu={(x, y) => menuFor(c, x, y)}
                                />,
                                cardFor(c),
                              ],
                        )
                      : []),
                  ]),
                ])}
                {!searching && list?.next ? (
                  <div className="trash-more" role="presentation">
                    <button type="button" className="trash-link" onClick={more}>
                      Show more
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
          {showPreview ? (
            <Preview
              row={current}
              now={now}
              terms={searching ? searchTerms(typed) : []}
              entries={current ? entries.get(current.id) : undefined}
              needEntries={needEntries}
              onPutBack={(open) => current && void putBack([current], { open })}
              onPick={(key) => {
                if (!current) return;
                toggleOpen(current, true);
                setActive(key);
                setChoice({ keys: [key], anchor: key });
              }}
            />
          ) : null}
          {card && (card.kind === "empty" || card.kind === "remove") ? (
            <RemoveCard
              card={card}
              onGo={() => void (card.kind === "empty" ? empty(card) : remove(card))}
              onCancel={() => setCard(undefined)}
            />
          ) : null}
          <div className="trash-foot" role="status" aria-live="polite">
            {footWords()}
          </div>
        </>
      )}
      {menuRow && menu && "key" in menu ? (
        <RowMenu
          row={menuRow}
          x={menu.x}
          y={menu.y}
          many={chosen.length > 1 && chosen.some((r) => r.key === menuRow.key) ? chosen : undefined}
          onClose={() => setMenu(undefined)}
          onPutBack={(which, open) => void putBack(which, { open })}
          onElsewhere={(which) => {
            setMenu(undefined);
            setCard({ kind: "folder", rows: which, inputs: restoreInputs(which) });
          }}
          onCopy={() => void copyText(menuRow)}
          onRemove={(which) => void askRemove(which)}
          onForget={() => {
            setMenu(undefined);
            setCard({ kind: "forget", row: menuRow });
          }}
        />
      ) : null}
    </div>
  );

  /** The card that belongs beside a row: a clash, a question, the folder picker, erasing. */
  function cardFor(r: Row) {
    if (!card || card.kind === "empty" || card.kind === "remove") return null;
    if (cardRow(card) !== r.key) return null;
    return (
      <div key={`card:${r.key}`} className="trash-ask-item" role="presentation">
        <RowCard
          card={card}
          onClose={() => setCard(undefined)}
          onPutBack={(extra) =>
            card.kind === "clash" || card.kind === "folder"
              ? void putBack(card.rows, { inputs: card.inputs, extra })
              : undefined
          }
          onElsewhere={() =>
            card.kind === "clash" &&
            setCard({ kind: "folder", rows: card.rows, inputs: card.inputs })
          }
          onOpenThere={(path) => go(path, false)}
          onCopied={(cmd) => setLine({ done: "Copied", name: cmd })}
        />
      </div>
    );
  }

  function footWords() {
    if (line && "problem" in line)
      return <span className="trash-foot-problem">{line.problem}</span>;
    if (chosen.length > 1)
      return (
        <>
          <span>
            <b>{chosen.length}</b> chosen
          </span>
          <button type="button" className="trash-link" onClick={() => void putBack(chosen)}>
            Put back {chosen.length}
          </button>
        </>
      );
    if (line)
      return (
        <>
          <span>
            {line.done}
            {line.name ? (
              <>
                {" "}
                <b>{line.name}</b>
              </>
            ) : null}
            {line.after ? ` ${line.after}` : null}
          </span>
          {line.open ? (
            <button
              type="button"
              className="trash-link"
              onClick={() => line.open && go(line.open, true)}
            >
              Open
            </button>
          ) : null}
          {line.undo?.length ? (
            <button type="button" className="trash-link" onClick={() => void undo()}>
              Undo
            </button>
          ) : null}
        </>
      );
    if (searching && hits && hits.words === typed && rows.length)
      return <span>{matchWords(rows.length)}</span>;
    return null;
  }
}

/** One row: its title, signs, where and when, its first words or the passage found, Put back. */
function RowItem({
  row: r,
  id,
  active,
  chosen,
  leaving,
  opened,
  onPick,
  onOpen,
  onPutBack,
  onPutBackOpen,
  onMenu,
}: {
  row: Row;
  id: string;
  active: boolean;
  chosen: boolean;
  leaving: boolean;
  opened: boolean;
  onPick: (r: Row, e: ReactMouseEvent) => void;
  onOpen: () => void;
  onPutBack: () => void;
  onPutBackOpen: () => void;
  onMenu: (x: number, y: number) => void;
}) {
  const title = r.count ? (
    <span>
      {r.title.slice(0, r.count.at)}
      <span {...countMark(r.count.id)}>
        {r.title.slice(r.count.at, r.count.at + r.count.length)}
      </span>
      {r.title.slice(r.count.at + r.count.length)}
    </span>
  ) : (
    <span>
      <Marked text={r.title} marks={r.titleMarks} />
    </span>
  );
  return (
    <div
      id={id}
      data-key={r.key}
      {...(r.index !== undefined ? { "data-index": r.index } : {})}
      className={`trash-row${active ? " is-active" : ""}${chosen ? " is-chosen" : ""}${r.parent ? " is-inside" : ""}${leaving ? " is-leaving" : ""}`}
      role="option"
      aria-selected={chosen || active}
      tabIndex={-1}
      aria-label={`${r.title}${r.private ? ", private" : ""}, ${r.meta}`}
      onClick={(e) => onPick(r, e)}
      onDoubleClick={onPutBackOpen}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(e.clientX, e.clientY);
      }}
      onKeyDown={() => {}}
    >
      <div className="trash-title">
        {r.opens ? (
          <button
            type="button"
            className={`trash-arrow${opened ? " is-open" : ""}`}
            aria-label={opened ? `Close ${r.title}` : `Open ${r.title}`}
            tabIndex={-1}
            onClick={(e) => {
              e.stopPropagation();
              onOpen();
            }}
          >
            ›
          </button>
        ) : null}
        {title}
        {r.private ? <PrivateMark /> : null}
        {r.sign ? (
          <span className="trash-sign">
            {r.signCount ? (
              <>
                {r.sign.slice(0, r.signCount.at)}
                <span {...countMark("trashed-folder")}>
                  {r.sign.slice(r.signCount.at, r.signCount.at + r.signCount.length)}
                </span>
                {r.sign.slice(r.signCount.at + r.signCount.length)}
              </>
            ) : (
              r.sign
            )}
          </span>
        ) : null}
      </div>
      <div className="trash-meta">{r.meta}</div>
      {r.excerpt ? (
        <div className={`trash-excerpt${r.excerpt.cjk ? " is-cjk" : ""}`}>
          <Marked text={r.excerpt.text} marks={r.excerpt.marks} />
        </div>
      ) : null}
      <button
        type="button"
        className="trash-put"
        tabIndex={-1}
        onClick={(e) => {
          e.stopPropagation();
          onPutBack();
        }}
      >
        Put back
      </button>
    </div>
  );
}

/** The chosen row read on the right: a note as at rest, a folder's notes, or what a file is. */
function Preview({
  row,
  now,
  terms,
  entries,
  needEntries,
  onPutBack,
  onPick,
}: {
  row: Row | undefined;
  now: number;
  terms: string[];
  entries: Entry[] | undefined;
  needEntries: (id: string) => void;
  onPutBack: (open: boolean) => void;
  onPick: (key: string) => void;
}) {
  const [shown, setShown] = useState<{ key: string; html?: string; problem?: string }>();
  const body = useRef<HTMLDivElement>(null);
  const isNote = row?.kind === "note";
  // Read once for each row chosen: the row's own object changes as the list is read again.
  const key = row?.key;
  const id = row?.id;
  const path = row?.path;
  const opens = row?.opens;
  useEffect(() => {
    if (!key || !id) return;
    if (opens) {
      needEntries(id);
      return;
    }
    if (!isNote) return;
    // A moment's wait, so running through rows with the keys asks only for the one stopped on.
    const ctl = new AbortController();
    const t = setTimeout(() => {
      call<Shown>("trash show", { id, ...(path ? { path } : {}), html: true }, ctl.signal)
        .then(async (s) => setShown({ key, html: await withFileKeys(s.html ?? "") }))
        .catch((e: Error) => {
          if (e.name !== "AbortError") setShown({ key, problem: e.message });
        });
    }, 40);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [key, id, path, opens, isNote, needEntries]);
  const html = shown?.key === row?.key ? shown?.html : undefined;
  const termsKey = terms.join("\u0000");
  useLayoutEffect(() => {
    const el = body.current;
    if (!el || html === undefined) return;
    markIn(el, termsKey ? termsKey.split("\u0000") : []);
    // Links are drawn but do not navigate: they would leave the trash (trash plan 4.5).
    const stay = (e: MouseEvent) => {
      const a = (e.target as Element).closest("a");
      if (a && !a.matches("a.external, a[target='_blank']")) e.preventDefault();
    };
    el.addEventListener("click", stay);
    return () => el.removeEventListener("click", stay);
  }, [html, termsKey]);
  if (!row) return <section className="trash-preview" aria-label="Preview" />;
  const from = row.kind === "picked" && !row.parent ? row.at : folderOf(row.at);
  return (
    <section className="trash-preview" aria-label="Preview">
      <p className="trash-where">
        In the trash, {removedWords(row.deletedAt, now)} from {from ? from : "the top of the vault"}
      </p>
      <h1 className="trash-preview-title">
        {row.title}
        {row.private ? <PrivateMark /> : null}
      </h1>
      {row.opens ? (
        entries ? (
          <ul className="trash-preview-files">
            {entries.map((e) => (
              <li key={e.path}>
                <button
                  type="button"
                  className="trash-link"
                  onClick={() => onPick(`e:${row.id}:${e.path}`)}
                >
                  {nameOfPath(e.path)}
                </button>
                <span className="trash-preview-folder">{folderLabel(folderOf(e.path))}</span>
                {e.private ? <PrivateMark /> : null}
              </li>
            ))}
          </ul>
        ) : (
          <Opening className="trash-note" />
        )
      ) : isNote ? (
        shown?.key === row.key && shown.problem ? (
          <p className="trash-problem">{shown.problem}</p>
        ) : html === undefined ? (
          <Opening className="trash-note" />
        ) : (
          <div
            // Drawn afresh for new words, so marks never pile up.
            key={`${row.key}\u0000${termsKey}`}
            ref={body}
            className="trash-preview-body note-body"
            // biome-ignore lint/security/noDangerouslySetInnerHtml: drawn by core's renderer and sanitiser (trash show --html)
            dangerouslySetInnerHTML={{ __html: html }}
          />
        )
      ) : (
        <p className="trash-preview-file">This file opens again once it is put back.</p>
      )}
      <div className="trash-acts">
        <button type="button" className="trash-btn is-main" onClick={() => onPutBack(false)}>
          Put back
        </button>
        {isNote ? (
          <button type="button" className="trash-btn" onClick={() => onPutBack(true)}>
            Put back and open
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** A card beside a row: the name taken, a question, another folder, or erasing from history. */
function RowCard({
  card,
  onClose,
  onPutBack,
  onElsewhere,
  onOpenThere,
  onCopied,
}: {
  card: Exclude<Card, { kind: "empty" } | { kind: "remove" }>;
  onClose: () => void;
  onPutBack: (extra: Record<string, unknown>) => void;
  onElsewhere: () => void;
  onOpenThere: (path: string) => void;
  onCopied: (cmd: string) => void;
}) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (card.kind !== "folder") first.current?.focus({ preventScroll: true });
  }, [card]);
  if (card.kind === "ask")
    return (
      <section className="trash-ask" aria-label="Asked first">
        <p className="trash-ask-p">{card.message}</p>
        <button ref={first} type="button" className="trash-opt is-first" onClick={card.run}>
          {card.answer}
        </button>
        <button type="button" className="trash-opt" onClick={onClose}>
          Leave it in the trash
        </button>
      </section>
    );
  if (card.kind === "folder")
    return <FolderPick onPick={(to) => onPutBack({ to })} onClose={onClose} />;
  if (card.kind === "forget") {
    const cmd = `pompom forget --path ${shellQuote(card.row.at)} --preview`;
    return (
      <section className="trash-ask" aria-label="Erase from history">
        <p className="trash-ask-h">Erase from history</p>
        <p className="trash-ask-p">
          Erasing is done in the terminal, since it rewrites history. It erases every version ever
          saved at this path, and anything in the trash holding it. This command shows what it would
          erase; run it again without --preview to erase.
        </p>
        <code className="trash-cmd">{cmd}</code>
        <button
          ref={first}
          type="button"
          className="trash-opt is-first"
          onClick={() => {
            void navigator.clipboard.writeText(cmd).then(() => onCopied("the command"));
            onClose();
          }}
        >
          Copy the command
        </button>
      </section>
    );
  }
  // Something is at its place now. Nothing is replaced, ever (trash plan 4.5).
  const one = card.rows.length === 1 ? card.rows[0] : undefined;
  const single = one !== undefined && (one.path !== undefined || !one.opens);
  const daily = isDailyNote(one?.path ?? one?.at ?? "");
  const what = /\.md$/i.test(card.path) ? "note" : "file";
  return (
    <section className="trash-ask" aria-label="A note is there now">
      <p className="trash-ask-h">
        {single
          ? `A ${what} called ${nameOfPath(card.path)} is there now`
          : "Some of these are there now"}
      </p>
      <p className="trash-ask-p">
        {single
          ? daily
            ? "Nothing is replaced. A daily note keeps its day's name, so it can go back only in another folder."
            : "Nothing is replaced. With a new name, links by path go to the note there now, and links by title may have two notes to choose from."
          : `Nothing is replaced. ${card.message}`}
      </p>
      {single && !daily && card.name ? (
        <button
          ref={first}
          type="button"
          className="trash-opt is-first"
          onClick={() =>
            onPutBack({
              as: what === "note" ? clashName(card.name ?? "") : (card.name ?? "").split("/").pop(),
            })
          }
        >
          Put back as "{clashName(card.name)}"
        </button>
      ) : null}
      {!single ? (
        <button
          ref={first}
          type="button"
          className="trash-opt is-first"
          onClick={() => onPutBack({ renameClashes: true })}
        >
          Put back, with new names where one is there now
        </button>
      ) : null}
      <button
        ref={single && (daily || !card.name) ? first : undefined}
        type="button"
        className="trash-opt"
        onClick={onElsewhere}
      >
        Put back in another folder…
      </button>
      {single && what === "note" ? (
        <button type="button" className="trash-opt" onClick={() => onOpenThere(card.path)}>
          Open the one there now
        </button>
      ) : null}
      {!single ? (
        <button type="button" className="trash-opt" onClick={onClose}>
          Put back none
        </button>
      ) : null}
    </section>
  );
}

/** Another folder to put back in: the Move box's list of folders. */
function FolderPick({
  onPick,
  onClose,
}: {
  onPick: (folder: string) => void;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [at, setAt] = useState(0);
  const data = useFolders(undefined, true);
  const rows = folderRows(data, typed, "\u0000");
  const can = pickable(rows);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus({ preventScroll: true }), []);
  return (
    <section className="trash-ask" aria-label="Put back in another folder">
      <p className="trash-ask-h">Put back in another folder</p>
      <input
        ref={input}
        className="trash-folder-box"
        placeholder="Folder"
        aria-label="Folder"
        value={typed}
        onChange={(e) => {
          setTyped(e.target.value);
          setAt(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            e.stopPropagation();
            setAt((i) =>
              Math.max(0, Math.min(can.length - 1, i + (e.key === "ArrowDown" ? 1 : -1))),
            );
          } else if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            const r = can[at];
            if (r) onPick(r.path);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
      />
      <div className="trash-folders">
        <FolderRows rows={rows} active={at} onPick={onPick} onHover={setAt} />
      </div>
    </section>
  );
}

/** Removing for good, or emptying: how many, what cannot come back, asked once (trash plan 4.8). */
function RemoveCard({
  card,
  onGo,
  onCancel,
}: {
  card: Extract<Card, { kind: "remove" } | { kind: "empty" }>;
  onGo: () => void;
  onCancel: () => void;
}) {
  const p = card.preview;
  const go = useRef<HTMLButtonElement>(null);
  useEffect(() => go.current?.focus({ preventScroll: true }), []);
  const files = `${p.files} file${p.files === 1 ? "" : "s"}`;
  return (
    <div
      className="trash-remove"
      role="alertdialog"
      aria-label={card.kind === "empty" ? "Empty the trash" : "Remove from the trash"}
    >
      <p className="trash-ask-h">
        {card.kind === "empty"
          ? `Empty the trash: ${files}?`
          : `Remove ${namesWords(card.rows)} from the trash?`}
      </p>
      <p className="trash-ask-p">
        {p.historyUnread
          ? "History cannot be read just now, so Pompom cannot tell which could be put back after this. "
          : p.notHeld.length
            ? `${p.notHeld.length} file${p.notHeld.length === 1 ? "" : "s"} cannot be put back after this: history does not hold ${p.notHeld.length === 1 ? "it" : "them"}. `
            : ""}
        They stay in history; to erase a note from history too, use Erase from history.
      </p>
      <div className="trash-acts">
        <button ref={go} type="button" className="trash-btn is-main" onClick={onGo}>
          {card.kind === "empty" ? "Empty the trash" : "Remove"}
        </button>
        <button type="button" className="trash-btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** A row's menu: by right-click, "⋯" or Shift-F10. */
function RowMenu({
  row,
  x,
  y,
  many,
  onClose,
  onPutBack,
  onElsewhere,
  onCopy,
  onRemove,
  onForget,
}: {
  row: Row;
  x: number;
  y: number;
  many: Row[] | undefined;
  onClose: () => void;
  onPutBack: (which: Row[], open: boolean) => void;
  onElsewhere: (which: Row[]) => void;
  onCopy: () => void;
  onRemove: (which: Row[]) => void;
  onForget: () => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    el.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    const away = (e: MouseEvent) => {
      if (!el.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("mousedown", away);
    return () => window.removeEventListener("mousedown", away);
  }, [onClose]);
  const which = many ?? [row];
  const note = !many && row.kind === "note";
  const items: [string, () => void][] = [
    [many ? `Put back ${many.length}` : "Put back", () => onPutBack(which, false)],
    ...(note
      ? ([["Put back and open", () => onPutBack(which, true)]] as [string, () => void][])
      : []),
    ["Put back in another folder…", () => onElsewhere(which)],
    ...(note ? ([["Copy text", onCopy]] as [string, () => void][]) : []),
    [
      many ? `Remove ${many.length} from the trash…` : "Remove from the trash…",
      () => onRemove(which),
    ],
    ...(!many && !row.opens ? ([["Erase from history…", onForget]] as [string, () => void][]) : []),
  ];
  return (
    <div
      ref={el}
      className="trash-menu"
      role="menu"
      aria-label={`${row.title}: menu`}
      style={{
        left: Math.min(x, window.innerWidth - 240),
        top: Math.min(y, window.innerHeight - 260),
      }}
      onKeyDown={(e) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        e.stopPropagation();
        const all = [...(el.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
        const i = all.indexOf(document.activeElement as HTMLButtonElement);
        all[(i + (e.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {items.map(([label, run]) => (
        <button key={label} type="button" role="menuitem" onClick={run}>
          {label}
        </button>
      ))}
    </div>
  );
}
