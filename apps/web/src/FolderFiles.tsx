// A folder's own files on its page (docs/note-files-plan.md, section 13): the piece at the end of the
// line under the folder's title, "128 pictures, 3 PDFs ⌄", with "3 not in a note" beside it when some
// are in no note, and the grid of tiles it opens. At most four rows until Show all; shown all, the
// page scrolls through the tiles when the folder has nothing else, or the grid scrolls in its own
// area when folders or notes follow it. Tiles are drawn only near the window, their files asked for
// a page at a time by their place in the folder's order, so the grid's height is right from the
// count before any file arrives and a scroll far down asks for that stretch at once.

import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { call, fileHref } from "./api.ts";
import { countMark } from "./countSource.ts";
import { FilesMenu, type MenuItem, usedInItems } from "./FilesMenu.tsx";
import { openFile } from "./FilesPanel.tsx";
import { FileTile } from "./FileTile.tsx";
import { revealOrSay, showInLabel } from "./fileActions.ts";
import { showPictures, type ViewerPicture } from "./ImageViewer.tsx";
import { groupsWords, kindOfType, kindWord, numberWords, sizeWords } from "./noteFilesWords.ts";

/** One of the folder's files, as `files list --files` gives it to the user. */
export interface FolderFileT {
  kind: "file";
  path: string;
  name: string;
  type: string;
  size: number;
  modified: number;
  link?: string;
  uses?: number;
  usedIn?: { path: string; title: string }[];
}

/** The folder's files in counts, as `files list` gives them with its first page. */
export interface FilesSummary {
  count: number;
  groups: { type: string; count: number }[];
  summary: string;
  free?: number;
}

/** Files asked for at a time: four rows of twelve, the first page drawn at once. */
export const FILES_PAGE = 48;
const GAP = 8;
const ROWS_CLOSED = 4;

const KEY = "pompom.folder-files.open";
const remembered = () => {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
};
const remember = (open: boolean) => {
  try {
    localStorage.setItem(KEY, open ? "1" : "0");
  } catch {}
};

function usePhone(): boolean {
  const query = "(max-width: 600px)";
  const [phone, setPhone] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setPhone(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return phone;
}

const tileOf = (f: FolderFileT) => ({
  path: f.path,
  name: f.name,
  kind: kindOfType(f.type),
  size: f.size,
});

const describe = (f: FolderFileT) =>
  `${f.name}, ${kindWord(kindOfType(f.type))}, ${sizeWords(f.size)}${f.uses === 0 ? ", not in a note" : ""}`;

function hint(f: FolderFileT): string {
  const lines = [`${f.name} · ${kindWord(kindOfType(f.type))} · ${sizeWords(f.size)}`];
  if (f.uses === 0) lines.push("Not in a note");
  else if (f.uses !== undefined) lines.push(`In ${f.uses} note${f.uses === 1 ? "" : "s"}`);
  lines.push("Opens the file");
  return lines.join("\n");
}

/**
 * Keeps what is on screen where it was when an answer replaces what was drawn: the first row or
 * tile in view (`data-anchor`) and its distance from the top are put back after the change.
 */
export function useKeepPlace(root: () => Element | null) {
  const pending = useRef<{ id: string; top: number } | undefined>(undefined);
  const rootNow = useRef(root);
  rootNow.current = root;
  const keep = useCallback((change: () => void) => {
    const el = rootNow.current();
    if (el)
      for (const a of el.querySelectorAll<HTMLElement>("[data-anchor]")) {
        const r = a.getBoundingClientRect();
        if (r.bottom > 0 && r.top < window.innerHeight) {
          pending.current = { id: a.dataset.anchor ?? "", top: r.top };
          break;
        }
      }
    change();
  }, []);
  useLayoutEffect(() => {
    const p = pending.current;
    if (!p) return;
    pending.current = undefined;
    const el = rootNow.current()?.querySelector<HTMLElement>(`[data-anchor="${CSS.escape(p.id)}"]`);
    if (!el) return;
    const by = el.getBoundingClientRect().top - p.top;
    if (Math.abs(by) < 1) return;
    // A tile in the grid's own scrolling area is put back by scrolling that area.
    const area = el.closest<HTMLElement>(".folder-files-scroll");
    if (area) area.scrollTop += by;
    else window.scrollBy(0, by);
  });
  return keep;
}

type Pages = { key: string; pages: Map<number, FolderFileT[]> };

export function useFolderFiles({
  path,
  summary,
  alone,
  show = false,
  refresh,
  keep,
}: {
  path: string;
  /** Undefined while the page's first answer is awaited. */
  summary: FilesSummary | undefined;
  /** The folder has no folders or notes: the files are all its page shows. */
  alone: boolean;
  /** Asked for by the address (`#/folder?files`): shown, all of them, whatever was remembered. */
  show?: boolean;
  /** Changes whenever what was loaded should be asked for again (a change in the vault). */
  refresh: number;
  /** Keeps what is on screen in its place across a change (`useKeepPlace`). */
  keep: (change: () => void) => void;
}): { piece: ReactNode; grid: ReactNode } {
  const phone = usePhone();
  const tile = phone ? 64 : 96;
  const step = tile + GAP;
  const [open, setOpen] = useState(() => alone || show || remembered());
  const [all, setAll] = useState(alone || show);
  const [only, setOnly] = useState<"all" | "free">("all");
  const [width, setWidth] = useState(0);
  const [range, setRange] = useState({ from: 0, to: 0 });
  const [pages, setPages] = useState<Pages>({ key: "", pages: new Map() });
  const [menu, setMenu] = useState<{ x: number; y: number; f: FolderFileT; keys: boolean }>();
  const [said, setSaid] = useState("");
  const [at, setAt] = useState(0);
  const focusWanted = useRef(false);
  const box = useRef<HTMLDivElement | null>(null);
  const [boxEl, setBoxEl] = useState<HTMLDivElement | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const showAll = useRef<HTMLButtonElement>(null);
  const asking = useRef(
    new Map<string, { gen: number; answer: Promise<FolderFileT[] | undefined> }>(),
  );
  /** Counts the vault's changes seen: answers to questions asked before the latest are dropped. */
  const generation = useRef(0);
  const gridId = "folder-files-grid";

  // Another folder: its own first state (a files-only folder opens shown all).
  const seenPath = useRef(path);
  const seenAlone = useRef(alone);
  const seenShow = useRef(show);
  if (seenPath.current !== path || seenAlone.current !== alone || seenShow.current !== show) {
    const changedFolder = seenPath.current !== path;
    const askedNow = show && !seenShow.current;
    seenPath.current = path;
    seenAlone.current = alone;
    seenShow.current = show;
    if (changedFolder || alone || askedNow) {
      setOpen(alone || show || remembered());
      setAll(alone || show);
      setOnly("all");
      setAt(0);
      setMenu(undefined);
    }
  }

  const key = `${path}|${only}`;
  const keyNow = useRef(key);
  keyNow.current = key;
  const total = summary ? (only === "free" ? (summary.free ?? 0) : summary.count) : 0;
  const cols = Math.max(1, Math.floor((width + GAP) / step));
  const rows = Math.ceil(total / cols);
  const closedCount = Math.min(total, ROWS_CLOSED * cols);
  const shownRows = all ? rows : Math.min(rows, ROWS_CLOSED);
  const height = Math.max(0, shownRows * step - GAP);
  const scrolls = all && !alone;
  const loadedPages = useMemo(
    () => (pages.key === key ? pages.pages : new Map<number, FolderFileT[]>()),
    [pages, key],
  );
  const fileAt = (i: number) => loadedPages.get(Math.floor(i / FILES_PAGE))?.[i % FILES_PAGE];

  // The grid's width, for its columns, watched from the moment its element is drawn (the page may
  // draw it only after its answers came, so this follows the element, not the state).
  useLayoutEffect(() => {
    const el = boxEl;
    if (!el) return;
    const read = () => setWidth(el.clientWidth);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [boxEl]);

  // Which rows are near the window: of the page, or of the grid's own scrolling area; read again
  // once the grid's element is drawn.
  // biome-ignore lint/correctness/useExhaustiveDependencies: boxEl marks the element's arrival
  useLayoutEffect(() => {
    if (!open) return;
    const read = () => {
      const el = box.current;
      if (!el) return;
      let first: number;
      let last: number;
      if (scrolls) {
        const s = scroller.current;
        if (!s) return;
        first = Math.floor(s.scrollTop / step) - 2;
        last = Math.ceil((s.scrollTop + s.clientHeight) / step) + 2;
      } else {
        const top = el.getBoundingClientRect().top;
        first = Math.floor(-top / step) - 2;
        last = Math.ceil((window.innerHeight - top) / step) + 2;
      }
      const from = Math.max(0, first) * cols;
      const to = Math.min(all ? total : closedCount, Math.max(0, last) * cols);
      setRange((r) => (r.from === from && r.to === to ? r : { from, to }));
    };
    read();
    const s = scrolls ? scroller.current : null;
    (s ?? window).addEventListener("scroll", read, { passive: true });
    window.addEventListener("resize", read);
    return () => {
      (s ?? window).removeEventListener("scroll", read);
      window.removeEventListener("resize", read);
    };
  }, [open, scrolls, step, cols, all, total, closedCount, boxEl]);

  /**
   * Ask for one page of the folder's files. One question per page and generation: a second ask
   * shares the first's answer; a refresh starts a new generation, and an answer from an older
   * one, or for another folder or view, is thrown away (section 13.2).
   */
  const askPage = useCallback(
    (p: number, forKey: string): Promise<FolderFileT[] | undefined> => {
      const name = `${forKey}#${p}`;
      const gen = generation.current;
      const was = asking.current.get(name);
      if (was && was.gen === gen) return was.answer;
      const answer = (async () => {
        try {
          const l = await call<{ rows: FolderFileT[] }>("files list", {
            folder: path,
            files: true,
            limit: FILES_PAGE,
            offset: p * FILES_PAGE,
            ...(forKey.endsWith("|free") ? { free: true } : {}),
          });
          const rows = l.rows.filter((r) => r.kind === "file");
          if (keyNow.current !== forKey || generation.current !== gen) return rows;
          keep(() =>
            setPages((had) => {
              const base = had.key === forKey ? had.pages : new Map<number, FolderFileT[]>();
              return { key: forKey, pages: new Map(base).set(p, rows) };
            }),
          );
          return rows;
        } catch {
          return undefined;
        } finally {
          if (asking.current.get(name)?.gen === gen) asking.current.delete(name);
        }
      })();
      asking.current.set(name, { gen, answer });
      return answer;
    },
    [path, keep],
  );

  // The pages of the tiles near the window, asked for as they come into it; a little after a
  // scroll stops, so a fast scroll to the end asks only for where it ends.
  useEffect(() => {
    if (!open || !summary || range.to <= range.from) return;
    const t = setTimeout(() => {
      for (let p = Math.floor(range.from / FILES_PAGE); p * FILES_PAGE < range.to; p++)
        if (!loadedPages.has(p)) void askPage(p, key);
    }, 40);
    return () => clearTimeout(t);
  }, [open, summary, range, key, loadedPages, askPage]);

  // A change in the vault: the pages on screen (and the focused tile's) are asked for again, so
  // counts, Used in and which files are in no note are current, the tiles keeping their places
  // meanwhile; the pages loaded further away are forgotten, to be asked for when scrolled back to.
  // So the work follows what is on screen, not how far the grid was ever scrolled.
  const lastRefresh = useRef(refresh);
  useEffect(() => {
    if (lastRefresh.current === refresh) return;
    lastRefresh.current = refresh;
    generation.current++;
    const end = Math.ceil(total / FILES_PAGE);
    const want = new Set<number>();
    for (let p = Math.floor(range.from / FILES_PAGE); p * FILES_PAGE < range.to; p++) want.add(p);
    want.add(Math.floor(at / FILES_PAGE));
    setPages((was) => {
      if (was.key !== key) return was;
      return { key, pages: new Map([...was.pages].filter(([p]) => p < end && want.has(p))) };
    });
    for (const p of want) if (p < end) void askPage(p, key);
  }, [refresh, key, total, range, at, askPage]);

  const toggle = (to: boolean, view: "all" | "free" = "all") => {
    setOpen(to);
    if (view !== only) setAt(0);
    setOnly(view);
    if (!alone) remember(to);
    if (!to) setMenu(undefined);
  };

  /** The tiles' index of a place, kept inside what exists. */
  const clampAt = (i: number) => Math.max(0, Math.min(i, (all ? total : closedCount) - 1));

  /** Moves the focus to tile `i`, scrolling it into the grid's view without moving the page more than needed. */
  const focusTile = (i: number) => {
    const to = clampAt(i);
    setAt(to);
    focusWanted.current = true;
    const row = Math.floor(to / cols);
    const top = row * step;
    if (scrolls && scroller.current) {
      const s = scroller.current;
      if (top < s.scrollTop) s.scrollTop = top;
      else if (top + tile > s.scrollTop + s.clientHeight) s.scrollTop = top + tile - s.clientHeight;
    } else if (box.current) {
      const r = box.current.getBoundingClientRect();
      const y = r.top + top;
      if (y < 0) window.scrollBy(0, y - 8);
      else if (y + tile > window.innerHeight) window.scrollBy(0, y + tile - window.innerHeight + 8);
    }
  };
  // The focus follows `at` once its tile is drawn (it may wait for its page).
  useLayoutEffect(() => {
    if (!focusWanted.current) return;
    const el = box.current?.querySelector<HTMLElement>(`[data-index="${at}"] .note-files-go`);
    if (el) {
      focusWanted.current = false;
      el.focus({ preventScroll: true });
    }
  });

  /** The folder's pictures from the loaded run around `i`, and more after it as the viewer asks. */
  const view = async (i: number) => {
    const p0 = Math.floor(i / FILES_PAGE);
    let a = p0;
    while (loadedPages.has(a - 1)) a--;
    let b = p0;
    while (loadedPages.has(b + 1)) b++;
    const files: FolderFileT[] = [];
    for (let p = a; p <= b; p++) files.push(...(loadedPages.get(p) ?? []));
    const pics = files.filter((f) => kindOfType(f.type) === "picture");
    const shownAt = pics.findIndex((f) => f.path === fileAt(i)?.path);
    const toPicture = async (f: FolderFileT): Promise<ViewerPicture> => ({
      src: await fileHref(f.path),
      name: f.name,
    });
    let next = b + 1;
    const forKey = key;
    const more = async (signal: AbortSignal): Promise<ViewerPicture[]> => {
      // A page at a time, passing over pages with no pictures, until the folder's end.
      while (!signal.aborted && next * FILES_PAGE < total) {
        const rows = loadedPages.get(next) ?? (await askPage(next, forKey));
        if (!rows) throw new Error("not reached");
        next++;
        const got = rows.filter((f) => kindOfType(f.type) === "picture");
        if (got.length) return Promise.all(got.map(toPicture));
      }
      return [];
    };
    showPictures(await Promise.all(pics.map(toPicture)), Math.max(0, shownAt), more);
  };
  const openAt = (i: number) => {
    const f = fileAt(i);
    if (!f) return;
    if (kindOfType(f.type) === "picture") void view(i);
    else void openFile(f.path, f.name, kindOfType(f.type));
  };

  const items = (f: FolderFileT): MenuItem[] => {
    const out: MenuItem[] = [
      {
        label: kindOfType(f.type) === "picture" ? "Open full size" : "Open",
        run: () => void openFile(f.path, f.name, kindOfType(f.type)),
      },
      { label: showInLabel, run: () => revealOrSay(f.path) },
    ];
    if (f.link) {
      const link = f.link;
      out.push({
        label: "Copy link",
        run: () =>
          void navigator.clipboard.writeText(link).then(
            () => {
              setSaid(`Link to ${f.name} copied`);
              setTimeout(() => setSaid(""), 1600);
            },
            () => setSaid("Could not copy the link"),
          ),
      });
    }
    out.push(...usedInItems(f.uses, f.usedIn, "Not in a note"));
    return out;
  };

  if (!summary || summary.count === 0) return { piece: null, grid: null };

  const words = groupsWords(summary.groups, phone);
  const free = summary.free ?? 0;
  const piece = (
    <span className="folder-files-pieces">
      <button
        type="button"
        className={`note-files-piece${open && only === "all" ? " is-open" : ""}`}
        {...countMark("folder-files")}
        aria-expanded={open && only === "all"}
        aria-controls={gridId}
        title={open && only === "all" ? "Hide the folder's files" : "Show the folder's files"}
        onClick={() => toggle(!(open && only === "all"), "all")}
      >
        {words}
        <svg className="note-files-chevron" viewBox="0 0 10 10" width="10" height="10" aria-hidden>
          <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
        </svg>
      </button>
      {free > 0 ? (
        <button
          type="button"
          className={`folder-files-free${open && only === "free" ? " is-open" : ""}`}
          {...countMark("unused-files")}
          aria-pressed={open && only === "free"}
          aria-controls={gridId}
          title={
            open && only === "free"
              ? "Show all the folder's files"
              : "Show only the files no note uses"
          }
          onClick={() => (open && only === "free" ? toggle(true, "all") : toggle(true, "free"))}
        >
          {numberWords(free)} not in a note
        </button>
      ) : null}
    </span>
  );

  if (!open) return { piece, grid: null };

  // The tiles drawn: those near the window, and the focused one wherever it is.
  const drawn = new Set<number>();
  for (let i = range.from; i < range.to; i++) drawn.add(i);
  const last = (all ? total : closedCount) - 1;
  if (at <= last) drawn.add(at);
  // The grid's one Tab stop: the focused tile, kept inside what exists now (a shorter list after
  // a change or "not in a note"), or the first tile drawn while its own page is on its way.
  let tabAt = Math.max(0, Math.min(at, last));
  if (!fileAt(tabAt)) tabAt = [...drawn].sort((x, y) => x - y).find((i) => fileAt(i)) ?? tabAt;

  // After a change, a page asked again can hold a file that a neighbouring page, still from before
  // the change, holds too (a file removed before them moves each on by one): it is drawn once, at
  // its newer place, and the older place waits empty for its own page's newer answer.
  const placed = new Set<string>();
  const tiles = [...drawn]
    .sort((x, y) => x - y)
    .map((i) => {
      const had = fileAt(i);
      const f = had && !placed.has(had.path) ? had : undefined;
      if (f) placed.add(f.path);
      const style = {
        position: "absolute" as const,
        left: (i % cols) * step,
        top: Math.floor(i / cols) * step,
      };
      if (!f)
        return <span key={`w${i}`} className="folder-files-empty" style={style} aria-hidden />;
      return (
        <div key={f.path} data-index={i} data-anchor={`f:${f.path}`} style={style}>
          <FileTile
            f={tileOf(f)}
            className={f.uses === 0 ? "is-free" : undefined}
            tabIndex={i === tabAt ? 0 : -1}
            label={describe(f)}
            hint={hint(f)}
            onFocus={() => setAt(i)}
            onOpen={() => openAt(i)}
            onMenu={(x, y) => {
              setAt(i);
              setMenu({ x, y, f, keys: false });
            }}
          />
        </div>
      );
    });

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!box.current?.contains(e.target as Node)) return;
    const rowsOnScreen = Math.max(
      1,
      Math.floor((scrolls ? (scroller.current?.clientHeight ?? 0) : window.innerHeight) / step),
    );
    let lastLoaded = 0;
    for (const [p, rs] of loadedPages)
      lastLoaded = Math.max(lastLoaded, p * FILES_PAGE + rs.length - 1);
    const moves: Record<string, number> = {
      ArrowRight: at + 1,
      ArrowLeft: at - 1,
      ArrowDown: at + cols,
      ArrowUp: at - cols,
      PageDown: at + cols * rowsOnScreen,
      PageUp: at - cols * rowsOnScreen,
      Home: 0,
      End: Math.min(lastLoaded, (all ? total : closedCount) - 1),
    };
    const to = moves[e.key];
    if (to !== undefined) {
      e.preventDefault();
      focusTile(to);
    } else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      const f = fileAt(at);
      const t = box.current
        ?.querySelector(`[data-index="${at}"] .note-files-go`)
        ?.getBoundingClientRect();
      if (!f || !t) return;
      e.preventDefault();
      setMenu({ x: t.left, y: t.bottom + 4, f, keys: true });
    }
  };

  const area = (
    // biome-ignore lint/a11y/useSemanticElements: a group of tiles with one Tab stop, not a form's fieldset
    <div
      ref={(el) => {
        box.current = el;
        setBoxEl(el);
      }}
      id={gridId}
      className="folder-files-grid"
      role="group"
      aria-label={only === "free" ? "The folder's files in no note" : "The folder's files"}
      style={{ height, ["--tile" as string]: `${tile}px` }}
      onKeyDown={onKeyDown}
    >
      {tiles}
    </div>
  );

  const grid = (
    <section className="folder-files" aria-label="Files in this folder">
      {scrolls ? (
        <div
          ref={scroller}
          className="folder-files-scroll"
          style={{ maxHeight: phone ? "50vh" : "66vh" }}
        >
          {area}
        </div>
      ) : (
        area
      )}
      {total > ROWS_CLOSED * cols && !alone ? (
        <button
          ref={showAll}
          type="button"
          className="folder-files-all"
          onClick={() => {
            const hidden = all && at >= closedCount;
            setAll(!all);
            if (all && scroller.current) scroller.current.scrollTop = 0;
            // Show fewer hides the focused tile: the focus stays on this button.
            if (hidden) setAt(0);
          }}
        >
          {all ? "Show fewer" : `Show all ${numberWords(total)}`}
        </button>
      ) : null}
      {only === "free" && total === 0 ? (
        <p className="note-files-none">Every file here is in a note now</p>
      ) : null}
      <span className="note-files-said" aria-live="polite">
        {said}
      </span>
      {menu ? (
        <FilesMenu
          x={menu.x}
          y={menu.y}
          items={items(menu.f)}
          label={`${menu.f.name}: actions`}
          focus={menu.keys}
          onClose={() => {
            const keys = menu.keys;
            setMenu(undefined);
            if (keys) focusTile(at);
          }}
        />
      ) : null}
    </section>
  );
  return { piece, grid };
}
