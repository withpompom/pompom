// The Contents column's outline: the note's sections as a tree. Folds are the editor's own, kept
// in step both ways; each row can show how long its section is, the filter narrows the list, and the
// keys work as a tree's do. Drawn into the left column's slot by the note page. Rows are memoised
// and take plain values, so a key typed in a paragraph redraws none of them.
import {
  type DragEvent,
  type MutableRefObject,
  memo,
  type KeyboardEvent as ReactKey,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { foldText, type Hit, matchSections } from "./contentsFilter.ts";
import { useProgressLine } from "./contentsProgress.ts";
import { keysHere } from "./keysHere.ts";
import type { SectionPlace } from "./live/blocks.ts";
import type { LiveControl } from "./live/LiveEditor.tsx";
import { ownSizes } from "./live/sections.ts";

export interface ContentsRow {
  text: string;
  label: string;
  level: number;
  folded: boolean;
  foldable: boolean;
  /** Pompom's section of passages from the daily notes: set apart, its dates folded here. */
  days?: boolean;
}

export interface Resume {
  /** The heading to continue at, or "" when the place has none. */
  label: string;
  go(): void;
  /** Gone on the first key: kept in place, so nothing under it moves. */
  gone: boolean;
}

interface Props {
  rows: ContentsRow[];
  /** Live Preview: folds, levels and moves work. In Reading the same list jumps and filters. */
  live: boolean;
  control: MutableRefObject<LiveControl | undefined>;
  /** The row the window is at. */
  current: number;
  /** Moves on after a pause in typing and on save: when the length bars are measured again. */
  tick: number;
  href(text: string): string;
  jump(index: number): void;
  jumpToLine(index: number, line: number): void;
  resume?: Resume | undefined;
  /** Reading has no editor text to hand: the filter then reads headings only. */
  reading?: boolean;
  /** Which note this is, so what is open here does not follow to the next one. */
  noteKey?: string;
  /** A file opened from outside the vault: its sections never move to a note. */
  opened?: boolean;
}

/** One entry's drag: the heading's line, where it could land and the text it began on. */
interface Drag {
  index: number;
  line: number;
  places: SectionPlace[];
  version: unknown;
  over?: number;
}

const MENU_W = 236;

interface MenuItem {
  label: string;
  key?: string;
  off?: string | undefined;
  /** Says what happened in its own row for a moment. */
  feedback?: boolean;
  run(): unknown;
}

const blockOpen = (e: { preventDefault(): void }) => e.preventDefault();

function mark(label: string, query: string): ReactNode {
  const q = foldText(query.trim());
  if (!q) return label;
  const f = foldText(label);
  const at = f.length === label.length ? f.indexOf(q) : -1;
  if (at < 0) return label;
  return (
    <>
      {label.slice(0, at)}
      <mark>{label.slice(at, at + q.length)}</mark>
      {label.slice(at + q.length)}
    </>
  );
}

interface RowProps {
  index: number;
  row: ContentsRow;
  indent: number;
  live: boolean;
  isCurrent: boolean;
  tabbable: boolean;
  bar: number;
  query: string;
  dropClass: string;
  hint: string | null;
  hits: Hit[];
  more: number;
  href: string;
  menuOpen: boolean;
  api: Api;
}

interface Api {
  jump(index: number): void;
  jumpToLine(index: number, line: number): void;
  toggle(index: number, all: boolean): void;
  openMenu(index: number, from: HTMLElement): void;
  dragStart(index: number, e: DragEvent): void;
  dragEnd(): void;
  dragOver(index: number, e: DragEvent): void;
  drop(index: number, e: DragEvent): void;
  key(index: number, e: ReactKey): void;
  focused(index: number): void;
}

function Row(p: RowProps) {
  const { row, index, api } = p;
  const expandable = p.live && row.foldable;
  return (
    <li
      role="none"
      style={{ paddingLeft: `${p.indent * 14}px` }}
      className={
        [p.dropClass, row.days ? "contents-days" : ""].filter(Boolean).join(" ") || undefined
      }
      draggable={p.live}
      onDragStart={(e) => api.dragStart(index, e)}
      onDragEnd={api.dragEnd}
      onDragOver={(e) => api.dragOver(index, e)}
      onDrop={(e) => api.drop(index, e)}
    >
      {p.hint ? <span className="contents-hint">{p.hint}</span> : null}
      <div className={`contents-item${row.folded ? " is-folded" : ""}`}>
        <span
          className={`contents-arrow${expandable ? "" : " none"}`}
          aria-hidden="true"
          title={
            expandable
              ? row.folded
                ? "Unfold this section. Alt-click: every section at this level"
                : "Fold this section. Alt-click: every section at this level"
              : undefined
          }
          onMouseDown={blockOpen}
          onClick={(e) => expandable && api.toggle(index, e.altKey)}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d={row.folded ? "M6 3.5 10.5 8 6 12.5" : "M3.5 6 8 10.5 12.5 6"} />
          </svg>
        </span>
        <a
          href={p.href}
          role="treeitem"
          data-index={index}
          data-level={row.level}
          aria-level={p.indent + 1}
          aria-selected={p.isCurrent}
          aria-expanded={expandable ? !row.folded : undefined}
          aria-current={p.isCurrent ? "location" : undefined}
          tabIndex={p.tabbable ? 0 : -1}
          className={p.isCurrent ? "contents-link current" : "contents-link"}
          title={
            p.live
              ? "Drag to move this section, or press Alt-Shift-Up or Down"
              : row.label.length > 22
                ? row.label
                : undefined
          }
          onFocus={() => api.focused(index)}
          onClick={(e) => {
            e.preventDefault();
            api.jump(index);
          }}
          onKeyDown={(e) => api.key(index, e)}
        >
          {mark(row.label, p.query)}
        </a>
        {p.bar > 0 ? (
          <span
            className="contents-bar"
            aria-hidden="true"
            title="How much this section holds: the longest has the full bar"
          >
            <i style={{ width: `${p.bar}%` }} />
          </span>
        ) : (
          <span className="contents-bar" aria-hidden="true" />
        )}
        <button
          type="button"
          tabIndex={-1}
          className="contents-more"
          aria-label={`Menu for ${row.label}`}
          aria-haspopup="menu"
          aria-expanded={p.menuOpen}
          title="Section menu"
          onMouseDown={blockOpen}
          onClick={(e) => api.openMenu(index, e.currentTarget)}
        >
          …
        </button>
      </div>
      {p.hits.length ? (
        // biome-ignore lint/a11y/useSemanticElements: a group of tree items, not a form control
        <div className="contents-hits" role="group">
          {p.hits.map((h) => (
            <div
              key={h.line}
              role="treeitem"
              aria-level={p.indent + 2}
              aria-selected={false}
              tabIndex={-1}
              className="contents-hit"
              data-index={index}
              data-line={h.line}
              title={`${h.before}${h.match}${h.after}`}
              onClick={() => api.jumpToLine(index, h.line)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  api.jumpToLine(index, h.line);
                } else api.key(index, e);
              }}
            >
              {h.before}
              <mark>{h.match}</mark>
              {h.after}
            </div>
          ))}
          {p.more > 0 ? <div className="contents-more-hits">and {p.more} more</div> : null}
        </div>
      ) : null}
    </li>
  );
}

/** A row is drawn again only when something it shows changed: its words, level, fold, bar, matches. */
const RowMemo = memo(Row, (a, b) => {
  const keys = Object.keys(a) as (keyof RowProps)[];
  return keys.every((k) =>
    k === "row"
      ? a.row.text === b.row.text &&
        a.row.label === b.row.label &&
        a.row.level === b.row.level &&
        a.row.folded === b.row.folded &&
        a.row.foldable === b.row.foldable &&
        a.row.days === b.row.days
      : a[k] === b[k],
  );
});

/** A step on the length scale: the share of the longest section, in fives, with long ones eased. */
export function barOf(own: number, max: number): number {
  if (own <= 0 || max <= 0) return 0;
  return Math.max(5, Math.round((Math.sqrt(own / max) * 100) / 5) * 5);
}

/** The rows on show with no filter: a folded heading's own rows below it are not. */
function unfolded(rows: readonly ContentsRow[], live: boolean): number[] {
  const out: number[] = [];
  let hideBelow = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] as ContentsRow;
    if (hideBelow && r.level > hideBelow) continue;
    hideBelow = 0;
    out.push(i);
    if (live && r.folded) hideBelow = r.level;
  }
  return out;
}

export function Contents(props: Props) {
  const { live, control, current, tick } = props;
  // The dates under Pompom's section fold in this list only; the note below stays as it is.
  const [daysOpen, setDaysOpen] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each note starts with them folded
  useEffect(() => setDaysOpen(false), [props.noteKey]);
  const rows = useMemo(
    () => props.rows.map((r) => (r.days ? { ...r, foldable: true, folded: !daysOpen } : r)),
    [props.rows, daysOpen],
  );
  const olRef = useRef<HTMLOListElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const progress = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);

  // The row that takes Tab: the last one focused, or the one the window is at.
  const [tab, setTab] = useState(0);
  const propsRef = useRef(props);
  propsRef.current = props;

  // ---- The filter ----------------------------------------------------------------------------
  const [open, setOpen] = useState(false);
  const [raw, setRaw] = useState("");
  const [query, setQuery] = useState("");
  const composing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const apply = useCallback((v: string) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setQuery(v), 90);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  const clear = () => {
    clearTimeout(timer.current);
    setRaw("");
    setQuery("");
  };
  // Worked out again on each pause in typing, so what it lists is the note as it is.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` is the pause
  const matches = useMemo(() => {
    if (!query.trim()) return undefined;
    const c = control.current;
    const hs = c?.headings() ?? [];
    // Reading's list and the editor's can differ (headings in raw HTML): then headings only.
    const same = hs.length === rows.length;
    return matchSections(
      same ? hs : rows.map((r, i) => ({ label: r.label, level: r.level, from: i })),
      same && c ? c.text() : "",
      query,
    );
  }, [query, rows, control, tick]);

  // ---- Which rows show -----------------------------------------------------------------------
  const top = rows.length ? Math.min(...rows.map((r) => r.level)) : 1;
  const shown = useMemo(() => {
    if (matches) {
      const out: number[] = [];
      for (let i = 0; i < rows.length; i++) if (matches.rows.has(i)) out.push(i);
      return out;
    }
    return unfolded(rows, live);
  }, [rows, matches, live]);
  // A window inside a folded section is at the folded heading above it.
  const at = useMemo(() => {
    if (current < 0) return -1;
    if (shown.includes(current)) return current;
    let best = -1;
    for (const i of shown) if (i < current) best = i;
    return best;
  }, [shown, current]);
  const tabRow = shown.includes(tab) ? tab : at >= 0 ? at : (shown[0] ?? -1);

  // ---- Length bars: measured on a pause or a save, never under the fingers ---------------------
  const [bars, setBars] = useState<number[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again on each pause or save
  useEffect(() => {
    const c = control.current;
    const hs = c?.headings() ?? [];
    if (!c || hs.length !== propsRef.current.rows.length) return setBars([]);
    const own = ownSizes(hs, c.docLength()).map((n, i) => {
      const h = hs[i];
      // Less the heading's own line; what is left of a few line breaks is an empty section.
      const words = Math.max(0, n - (h ? h.text.length + h.level + 1 : 0));
      return words <= 3 ? 0 : words;
    });
    const max = Math.max(...own, 0);
    setBars(own.map((n) => barOf(n, max)));
  }, [tick, control]);

  // ---- The progress line: how far through the note the window is -----------------------------
  useProgressLine(progress, ".note-card");

  // ---- Drag: put a section elsewhere ---------------------------------------------------------
  const [drag, setDrag] = useState<Drag | undefined>();
  const dragRef = useRef(drag);
  dragRef.current = drag;
  // The headings changed: a drag begun before moves nothing.
  // biome-ignore lint/correctness/useExhaustiveDependencies: on each change of the headings
  useEffect(() => setDrag(undefined), [rows]);

  // ---- The section menu ----------------------------------------------------------------------
  const [menu, setMenu] = useState<{ index: number; left: number; top: number } | undefined>();
  const [said, setSaid] = useState<string | undefined>();

  const focusRow = useCallback((index: number) => {
    // At once when the row is there, so the focus never falls to the page in between (a menu
    // closing takes its focused item with it); again on the next frame, for a row drawn anew, but
    // only if the focus fell to the page: a row or field focused in between keeps it, so a quick
    // Left then Down, or a click elsewhere, is never undone a frame later.
    const go = () => olRef.current?.querySelector<HTMLElement>(`a[data-index="${index}"]`)?.focus();
    go();
    requestAnimationFrame(() => {
      const now = document.activeElement;
      if (!now || now === document.body) go();
    });
  }, []);

  const lineOf = useCallback(
    (i: number) => propsRef.current.control.current?.headings()[i]?.line ?? -1,
    [],
  );
  const keyRef = useRef<(i: number, e: ReactKey) => void>(() => {});

  const api: Api = useMemo(
    () => ({
      jump: (i) => propsRef.current.jump(i),
      jumpToLine: (i, line) => propsRef.current.jumpToLine(i, line),
      toggle(i, all) {
        if (propsRef.current.rows[i]?.days) return setDaysOpen((o) => !o);
        const c = propsRef.current.control.current;
        const hs = c?.headings() ?? [];
        const h = hs[i];
        if (!c || !h) return;
        if (all) c.foldLevel(h.level);
        else c.foldSection(i);
      },
      openMenu(i, from) {
        const r = from.getBoundingClientRect();
        const left = Math.max(8, Math.min(window.innerWidth - MENU_W - 8, r.right - MENU_W));
        setMenu({ index: i, left, top: r.bottom + 4 });
      },
      dragStart(i, e) {
        const c = propsRef.current.control.current;
        const h = c?.headings()[i];
        if (!c || !h) return;
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("application/x-pompom-section", String(h.line));
        setDrag({
          index: i,
          line: h.line,
          places: c.sectionPlaces(h.line),
          version: c.docVersion(),
        });
      },
      dragEnd: () => setDrag(undefined),
      dragOver(i, e) {
        const d = dragRef.current;
        const place = d?.places.find((p) => p.line === lineOf(i));
        if (!d || !place) return;
        e.preventDefault();
        if (d.over !== place.index) setDrag({ ...d, over: place.index });
      },
      drop(i, e) {
        const d = dragRef.current;
        const place = d?.places.find((p) => p.line === lineOf(i));
        if (!d || !place) return;
        e.preventDefault();
        const c = propsRef.current.control.current;
        // Only on the text the drag began on: changed meanwhile, nothing moves.
        if (c && c.docVersion() === d.version) c.moveSection(d.line, place.index);
        setDrag(undefined);
      },
      focused: (i) => setTab(i),
      key: (i, e) => keyRef.current(i, e),
    }),
    [lineOf],
  );

  /** The treeitems on screen, in order: headings and the matches shown under them. */
  const items = () => [...(olRef.current?.querySelectorAll<HTMLElement>("[role=treeitem]") ?? [])];

  const openFilter = () => {
    setOpen(true);
    requestAnimationFrame(() => field.current?.focus());
  };

  function onKey(i: number, e: ReactKey) {
    const p = propsRef.current;
    const list = items();
    const here = list.indexOf(e.currentTarget as HTMLElement);
    const move = (to: number) => {
      const el = list[Math.max(0, Math.min(list.length - 1, to))];
      if (el) {
        e.preventDefault();
        el.focus();
      }
    };
    if (e.nativeEvent.isComposing) return;
    const c = p.control.current;
    const plain = !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
    if (e.key === "Escape" && queryNow.current) {
      // The filter first; the column's own Escape comes on the next press.
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation();
      clear();
      // A row the filter found under a fold goes with the filter: the heading that hides it.
      let to = i;
      for (const n of unfolded(rows, p.live)) if (n <= i) to = n;
      focusRow(to);
      return;
    }
    if (e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey && p.live && c) {
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        const h = c.headings()[i];
        const line = h && c.stepSection(h.line, e.key === "ArrowUp" ? -1 : 1);
        // The focus stays on its entry, wherever it now is.
        if (line)
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              const at = c.headings().findIndex((x) => x.line === line);
              if (at >= 0) focusRow(at);
            }),
          );
        return;
      }
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        c.shiftLevel(i, e.key === "ArrowLeft" ? -1 : 1);
        return;
      }
    }
    if ((e.key === "F10" && e.shiftKey) || e.key === "ContextMenu") {
      e.preventDefault();
      api.openMenu(i, e.currentTarget as HTMLElement);
      return;
    }
    if (!plain) return;
    switch (e.key) {
      case "ArrowDown":
        return move(here + 1);
      case "ArrowUp":
        return move(here - 1);
      case "Home":
        return move(0);
      case "End":
        return move(list.length - 1);
      case "/":
        e.preventDefault();
        return openFilter();
      case "ArrowRight": {
        const h = rows[i];
        if (p.live && h?.days && h.folded) {
          e.preventDefault();
          setDaysOpen(true);
        } else if (p.live && h?.foldable && h.folded) {
          e.preventDefault();
          c?.foldSection(i, false);
        } else if (here >= 0 && list[here + 1] && Number(list[here + 1]?.dataset.index) !== i)
          move(here + 1);
        else if (list[here + 1]?.classList.contains("contents-hit")) move(here + 1);
        return;
      }
      case "ArrowLeft": {
        const h = rows[i];
        if (p.live && h?.days && !h.folded && !queryNow.current) {
          e.preventDefault();
          setDaysOpen(false);
        } else if (p.live && h?.foldable && !h.folded && !queryNow.current) {
          e.preventDefault();
          c?.foldSection(i, true);
        } else {
          // To the parent: the nearest row above at a shallower level.
          const level = h?.level ?? 1;
          for (let j = i - 1; j >= 0; j--) {
            if ((p.rows[j]?.level ?? 1) < level && shownNow.current.includes(j)) {
              e.preventDefault();
              focusRow(j);
              return;
            }
          }
        }
        return;
      }
    }
  }
  keyRef.current = onKey;
  const queryNow = useRef(query);
  queryNow.current = query;
  const shownNow = useRef(shown);
  shownNow.current = shown;

  const menuItems = (index: number): MenuItem[] => {
    const c = control.current;
    const row = rows[index];
    if (!row) return [];
    const need = live && c ? undefined : "Switch to editing";
    const lvOff = (by: -1 | 1) => need ?? c?.levelOff(index, by);
    const all = c?.headings().filter((h) => h.level === row.level && h.foldable) ?? [];
    const allFolded = all.length > 0 && all.every((h) => h.folded);
    return [
      ...(props.opened
        ? []
        : [
            {
              label: "Move to another note…",
              off: need,
              run: () => c?.moveSectionToNote(index),
            },
          ]),
      {
        label: "Copy link to this section",
        feedback: true,
        run: () => (c ? c.copySectionLink(index) : keysHere("Use Cmd-C")),
      },
      { label: "Add a section after", off: need, run: () => c?.addSectionAfter(index) },
      {
        label: allFolded ? "Unfold all at this level" : "Fold all at this level",
        off: need ?? (all.length ? undefined : "Nothing to fold here"),
        run: () => c?.foldLevel(row.level),
      },
      {
        label: "Raise one level",
        key: "Alt-Shift-Left",
        off: lvOff(-1),
        run: () => c?.shiftLevel(index, -1),
      },
      {
        label: "Lower one level",
        key: "Alt-Shift-Right",
        off: lvOff(1),
        run: () => c?.shiftLevel(index, 1),
      },
    ];
  };

  const closeMenu = useCallback(
    (back: boolean) => {
      setMenu((m) => {
        if (m && back) focusRow(m.index);
        return undefined;
      });
      setSaid(undefined);
    },
    [focusRow],
  );

  // ---- Drawing -------------------------------------------------------------------------------
  const dragging = !!drag;
  const endPlace = drag?.places.find((p) => p.line === null);
  return (
    <nav className="contents" aria-label="Contents" ref={navRef}>
      <div className="contents-head">
        <h2 className="rail-title">Contents</h2>
        <button
          type="button"
          className="contents-magnifier"
          aria-label="Filter sections"
          aria-pressed={open}
          title="Filter sections (press / in the list)"
          onMouseDown={blockOpen}
          onClick={() => {
            if (!open) return openFilter();
            setOpen(false);
            clear();
          }}
        >
          <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.5 10.5 14 14" />
          </svg>
        </button>
      </div>
      {props.resume ? (
        <button
          type="button"
          className="contents-resume"
          hidden={false}
          aria-hidden={props.resume.gone}
          tabIndex={props.resume.gone ? -1 : 0}
          style={props.resume.gone ? { visibility: "hidden" } : undefined}
          onClick={props.resume.go}
        >
          {props.resume.label ? (
            <>
              Continue at <em>{props.resume.label}</em>
            </>
          ) : (
            "Continue where you left off"
          )}
        </button>
      ) : null}
      {open ? (
        <div className="contents-field">
          <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.5 10.5 14 14" />
          </svg>
          <input
            ref={field}
            type="text"
            value={raw}
            aria-label="Filter sections"
            placeholder="Filter sections"
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => {
              setRaw(e.target.value);
              // Waits while an input method is composing: it applies on the composition's end.
              if (!composing.current && !(e.nativeEvent as InputEvent).isComposing)
                apply(e.target.value);
            }}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={(e) => {
              composing.current = false;
              apply((e.target as HTMLInputElement).value);
            }}
            onBlur={() => {
              if (!raw) setOpen(false);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape" && raw) {
                // Clears the filter and stops there: the column's own Escape is the next press.
                e.preventDefault();
                e.stopPropagation();
                e.nativeEvent.stopImmediatePropagation();
                clear();
                return;
              }
              if (e.key === "ArrowDown" || e.key === "Enter") {
                e.preventDefault();
                items()[0]?.focus();
              }
            }}
          />
          {raw ? (
            <button
              type="button"
              className="contents-clear"
              aria-label="Clear the filter"
              tabIndex={-1}
              onMouseDown={blockOpen}
              onClick={() => {
                clear();
                field.current?.focus();
              }}
            >
              ×
            </button>
          ) : null}
        </div>
      ) : null}
      {matches && matches.total === 0 ? (
        <p className="contents-none">Nothing in this note matches “{query.trim()}”</p>
      ) : null}
      <div className="contents-tree">
        <div role="tree" aria-label="Sections" ref={treeRef}>
          <ol ref={olRef} role="presentation" className={dragging ? "is-dragging" : undefined}>
            {shown.map((i) => {
              const r = rows[i] as ContentsRow;
              const line = dragging ? lineOf(i) : -1;
              const place = drag?.places.find((p) => p.line === line);
              const over = !!drag && !!place && drag.over === place.index;
              const dropClass = drag
                ? `${place ? "contents-drop" : "contents-off"}${over ? " is-over" : ""}${drag.index === i ? " is-dragged" : ""}`
                : "";
              return (
                <RowMemo
                  key={i}
                  index={i}
                  row={r}
                  indent={r.level - top}
                  live={live}
                  isCurrent={i === at}
                  tabbable={i === tabRow}
                  bar={bars[i] ?? 0}
                  query={matches ? query : ""}
                  dropClass={dropClass}
                  hint={over ? (place?.under ? `under ${place.under}` : "at the top level") : null}
                  hits={matches?.hits.get(i) ?? NO_HITS}
                  more={matches?.more.get(i) ?? 0}
                  href={props.href(r.text)}
                  menuOpen={menu?.index === i}
                  api={api}
                />
              );
            })}
            {endPlace && drag ? (
              <li
                className={`contents-drop contents-end${drag.over === endPlace.index ? " is-over" : ""}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (drag.over !== endPlace.index) setDrag({ ...drag, over: endPlace.index });
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const c = control.current;
                  if (c && c.docVersion() === drag.version)
                    c.moveSection(drag.line, endPlace.index);
                  setDrag(undefined);
                }}
              >
                To the end
              </li>
            ) : null}
          </ol>
        </div>
        <div className="contents-progress" ref={progress} aria-hidden="true">
          <i />
        </div>
      </div>
      {menu
        ? createPortal(
            <SectionMenu
              left={menu.left}
              top={menu.top}
              title={rows[menu.index]?.label ?? ""}
              items={menuItems(menu.index)}
              said={said}
              onSay={setSaid}
              onClose={closeMenu}
            />,
            document.body,
          )
        : null}
    </nav>
  );
}

const NO_HITS: Hit[] = [];

function SectionMenu({
  left,
  top,
  title,
  items,
  said,
  onSay,
  onClose,
}: {
  left: number;
  top: number;
  title: string;
  items: MenuItem[];
  said: string | undefined;
  onSay(s: string | undefined): void;
  onClose(back: boolean): void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(() =>
    Math.max(
      0,
      items.findIndex((i) => !i.off),
    ),
  );
  const [spoken, setSpoken] = useState<number>(-1);
  useEffect(() => {
    el.current?.querySelectorAll<HTMLElement>("[role=menuitem]")[at]?.focus();
  }, [at]);
  useEffect(() => {
    const away = (e: MouseEvent) => {
      if (!el.current?.contains(e.target as Node)) onClose(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [onClose]);
  const choose = (i: number) => {
    const item = items[i];
    if (!item || item.off) return;
    const result = item.run();
    if (item.feedback) {
      setSpoken(i);
      void Promise.resolve(result).then((t) => {
        onSay(typeof t === "string" ? t : "Done");
        setTimeout(() => onClose(true), 700);
      });
      return;
    }
    onClose(false);
  };
  const step = (by: number) => {
    let n = at;
    for (let k = 0; k < items.length; k++) {
      n = (n + by + items.length) % items.length;
      if (!items[n]?.off) return setAt(n);
    }
  };
  return (
    <div
      ref={el}
      className="contents-menu"
      role="menu"
      aria-label={`Section: ${title}`}
      style={{ left, top, width: MENU_W }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          e.nativeEvent.stopImmediatePropagation();
          onClose(true);
        } else if (e.key === "ArrowDown") {
          e.preventDefault();
          step(1);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          step(-1);
        } else if (e.key === "Tab") {
          e.preventDefault();
          onClose(true);
        }
      }}
    >
      <div className="contents-menu-title">{title}</div>
      {items.map((it, i) => (
        <button
          key={it.label}
          type="button"
          role="menuitem"
          tabIndex={-1}
          aria-disabled={it.off ? true : undefined}
          className={`contents-menu-item${it.off ? " is-off" : ""}`}
          onMouseMove={() => !it.off && setAt(i)}
          onClick={() => choose(i)}
        >
          <span>{it.label}</span>
          <span className="contents-menu-key">
            {spoken === i ? (said ?? "") : (it.off ?? it.key ?? "")}
          </span>
        </button>
      ))}
    </div>
  );
}
