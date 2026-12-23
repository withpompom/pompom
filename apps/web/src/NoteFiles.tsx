// A note's own files (docs/note-files-plan.md): the piece at the end of the line under the title,
// "2 pictures, 1 PDF ⌄", and the row of small tiles it opens. A tile goes to its file in the text,
// or opens it when it has no place there; its menu opens it, shows it in Finder or copies its link.
//
// Writing is never disturbed (rule 15): the line keeps the piece's room whether it shows or not,
// the row has one fixed height while open, and a remembered open row opens only as the note is
// first drawn.

import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { call, pieceOn } from "./api.ts";
import { countMark } from "./countSource.ts";
import { FilesMenu, type MenuItem, usedInItems } from "./FilesMenu.tsx";
import { openFile } from "./FilesPanel.tsx";
import { FileTile } from "./FileTile.tsx";
import { revealOrSay, showInLabel } from "./fileActions.ts";
import type { LiveControl } from "./live/LiveEditor.tsx";
import { filesWords, kindWord, type NoteFileT, sizeWords } from "./noteFilesWords.ts";
import { usePiece } from "./usePiece.ts";

const KEY = "pompom.note-files.open";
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

/** One question in flight per note, shared by the page's first drawing and the piece. */
const inFlight = new Map<string, { p: Promise<NoteFileT[]>; ctl: AbortController }>();
function askNoteFiles(path: string, signal?: AbortSignal): Promise<NoteFileT[]> {
  let entry = inFlight.get(path);
  if (!entry) {
    const ctl = new AbortController();
    const p = pieceOn("note-files")
      .then((yes) =>
        yes
          ? call<{ files: NoteFileT[] }>("note files", { path }, ctl.signal).then((r) => r.files)
          : Promise.reject(new Error("off")),
      )
      .finally(() =>
        setTimeout(() => {
          if (inFlight.get(path)?.p === p) inFlight.delete(path);
        }, 0),
      );
    entry = { p, ctl };
    inFlight.set(path, entry);
  }
  const p = entry.p;
  if (!signal) return p;
  return new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    p.then(resolve, reject);
  });
}

/**
 * Drops the question on its way for the note at `path`, as a rename or move of it begins: asked at
 * a path the note has left, it would be answered "not found" (as Related's list was, 11 November).
 */
export function dropNoteFiles(path: string): void {
  const entry = inFlight.get(path);
  if (!entry) return;
  inFlight.delete(path);
  entry.ctl.abort();
}

/**
 * For the note's first drawing: with the row remembered open, the note waits a moment for its
 * files, so the row is drawn with it and never pushes the text down later (rule 15).
 */
export function noteFilesFirst(path: string): Promise<unknown> {
  if (!remembered()) return Promise.resolve();
  return Promise.race([
    askNoteFiles(path).catch(() => undefined),
    new Promise((r) => setTimeout(r, 200)),
  ]);
}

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

/** The room kept at the line's end, less the chevron and the button's edges (styles.css). */
const ROOM_WORDS = 176 - 36;
let measure: CanvasRenderingContext2D | null | undefined;
/** The long form when it fits the room kept for the piece, else the short form, "6 files". */
function fittedWords(list: NoteFileT[], phone: boolean, line: Element | null): string {
  const long = filesWords(list, phone);
  const short = filesWords(list, true);
  if (long === short || !line) return long;
  measure ??= document.createElement("canvas").getContext("2d");
  if (!measure) return short;
  measure.font = getComputedStyle(line).font;
  return measure.measureText(long).width <= ROOM_WORDS ? long : short;
}

const describe = (f: NoteFileT) => `${f.name}, ${kindWord(f.kind)}, ${sizeWords(f.size)}`;

function hint(f: NoteFileT): string {
  const lines = [`${f.name} · ${kindWord(f.kind)} · ${sizeWords(f.size)}`];
  if (f.others > 0) lines.push(`Also in ${f.others} other note${f.others === 1 ? "" : "s"}`);
  lines.push(f.inText ? "Goes to it in the note" : "Opens the file");
  return lines.join("\n");
}

/**
 * The piece and the row, for the note at `path`. `version` asks again (a change seen by the index).
 * Each is null while the piece is off.
 */
export function useNoteFiles({
  path,
  version,
  control,
  drawn,
  moving,
}: {
  path: string;
  version: number;
  control: RefObject<LiveControl | null | undefined>;
  /** The note at `path` is on screen: a remembered open row then stays closed (rule 15). */
  drawn: boolean;
  /** True while the note is leaving `path` (a rename or move): nothing is asked there. */
  moving?: () => boolean;
}): { piece: ReactNode; row: ReactNode; on: boolean } {
  const on = usePiece("note-files");
  const phone = usePhone();
  const [files, setFiles] = useState<{ path: string; files: NoteFileT[] } | undefined>();
  const drawnNow = useRef(drawn);
  drawnNow.current = drawn;
  const [open, setOpen] = useState(false);
  /** The note whose remembered open state was taken in, as it was first drawn. */
  const decided = useRef<string | undefined>(undefined);
  const [menu, setMenu] = useState<{ x: number; y: number; f: NoteFileT; keys: boolean }>();
  const [said, setSaid] = useState("");
  const at = useRef(0);
  const row = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const rowId = "note-files-row";

  /** Asked again after an answer that did not come (a busy server), a little later each time. */
  const [again, setAgain] = useState(0);
  const tries = useRef({ path, n: 0 });
  if (tries.current.path !== path) tries.current = { path, n: 0 };
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again on each change seen
  useEffect(() => {
    // While the note moves, nothing: the page opens it at its new path, which asks afresh.
    if (moving?.()) return;
    const ctl = new AbortController();
    let wait: ReturnType<typeof setTimeout> | undefined;
    // Asked as the note itself is asked for, not after the piece's switch is known, so the
    // answer is in hand when the note is first drawn.
    askNoteFiles(path, ctl.signal)
      .then((list) => ({ files: list }))
      .then(
        (r) => {
          tries.current.n = 0;
          // The same answer again (a change elsewhere in the vault) draws nothing anew.
          setFiles((was) =>
            was?.path === path && JSON.stringify(was.files) === JSON.stringify(r.files)
              ? was
              : { path, files: r.files },
          );
          if (decided.current !== path) {
            decided.current = path;
            at.current = 0;
            // Opened only as the note is first drawn: an answer after it keeps the row closed, so
            // the text never moves down under the reader (rule 15).
            setOpen(remembered() && r.files.length > 0 && !drawnNow.current);
          }
        },
        (e: unknown) => {
          const t = tries.current;
          const dropped = e instanceof Error && (e.message === "off" || e.name === "AbortError");
          if (!ctl.signal.aborted && t.n < 5 && !dropped && !moving?.())
            wait = setTimeout(() => setAgain((n) => n + 1), 500 * 2 ** t.n++);
        },
      );
    return () => {
      ctl.abort();
      clearTimeout(wait);
    };
  }, [path, version, again]);

  if (!on) return { piece: null, row: null, on };
  const list = files?.path === path ? files.files : [];
  const shows = list.length > 0 || (open && files?.path === path);
  const toggle = (to = !open) => {
    setOpen(to);
    remember(to);
  };
  const go = (f: NoteFileT) => {
    if (f.inText && control.current?.showFile(f.path)) return;
    void openFile(f.path, f.name, f.kind);
  };
  const tiles = () => [...(row.current?.querySelectorAll<HTMLElement>(".note-files-go") ?? [])];
  const focusTile = (i: number) => {
    const all = tiles();
    if (!all.length) return;
    at.current = Math.max(0, Math.min(i, all.length - 1));
    for (const [j, t] of all.entries()) t.tabIndex = j === at.current ? 0 : -1;
    all[at.current]?.focus();
    all[at.current]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  const items = (f: NoteFileT): MenuItem[] => [
    {
      label: f.kind === "picture" ? "Open full size" : "Open",
      run: () => void openFile(f.path, f.name, f.kind),
    },
    { label: showInLabel, run: () => revealOrSay(f.path) },
    {
      label: "Copy link",
      run: () =>
        void navigator.clipboard.writeText(f.link).then(
          () => {
            setSaid(`Link to ${f.name} copied`);
            setTimeout(() => setSaid(""), 1600);
          },
          () => setSaid("Could not copy the link"),
        ),
    },
    ...(f.usedIn ? usedInItems(f.others, f.usedIn, "Only in this note") : []),
  ];
  const words = list.length
    ? fittedWords(list, phone, document.querySelector(".note-meta"))
    : "No files";

  const piece = (
    <span className="note-files-room">
      {shows ? (
        <button
          ref={button}
          type="button"
          className={`note-files-piece${open ? " is-open" : ""}`}
          {...countMark("note-files")}
          aria-expanded={open}
          aria-controls={rowId}
          title={open ? "Hide the note's files" : "Show the note's files"}
          onClick={() => toggle()}
        >
          {words}
          <svg
            className="note-files-chevron"
            viewBox="0 0 10 10"
            width="10"
            height="10"
            aria-hidden
          >
            <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
          </svg>
        </button>
      ) : null}
    </span>
  );

  const rowEl =
    open && shows ? (
      <div
        ref={row}
        id={rowId}
        className="note-files-row"
        role="toolbar"
        aria-label="The note's files"
        aria-orientation="horizontal"
        onKeyDown={(e) => {
          // Keys in the menu (drawn on the page, but inside this row in React's tree) are its own.
          if (!row.current?.contains(e.target as Node)) return;
          const i = at.current;
          if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
            e.preventDefault();
            focusTile(i + (e.key === "ArrowRight" ? 1 : -1));
          } else if (e.key === "Home" || e.key === "End") {
            e.preventDefault();
            focusTile(e.key === "Home" ? 0 : list.length - 1);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            toggle(false);
            button.current?.focus();
          } else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
            const f = list[i];
            const t = tiles()[i]?.getBoundingClientRect();
            if (!f || !t) return;
            e.preventDefault();
            setMenu({ x: t.left, y: t.bottom + 4, f, keys: true });
          }
        }}
      >
        {list.length === 0 ? (
          <p className="note-files-none">No files in this note now</p>
        ) : (
          list.map((f, i) => (
            <FileTile
              key={f.path}
              f={f}
              className={f.how === "linked" ? "is-linked" : undefined}
              tabIndex={i === Math.min(at.current, list.length - 1) ? 0 : -1}
              label={describe(f)}
              hint={hint(f)}
              mark={f.how === "linked" ? <span className="note-files-linked">linked</span> : null}
              onFocus={() => {
                at.current = i;
                for (const [j, t] of tiles().entries()) t.tabIndex = j === i ? 0 : -1;
              }}
              onOpen={() => go(f)}
              onMenu={(x, y) => {
                at.current = i;
                setMenu({ x, y, f, keys: false });
              }}
            />
          ))
        )}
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
              if (keys) focusTile(at.current);
            }}
          />
        ) : null}
      </div>
    ) : null;

  return { piece, row: rowEl, on };
}
