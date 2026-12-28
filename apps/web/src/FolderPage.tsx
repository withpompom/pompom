// A folder's overview, on the Note screen at #/folder/<path>, marked as a folder so it is never taken
// for a note: the folders it sits in as the same quiet path as a note's, its folders, and a plain
// list of its notes with the first line of each and when each was last edited. A folder always opens
// this page; its own note (index.md, or <Folder>/<Folder>.md), if it has one, is the page's
// introduction at the top and stays in the list (14 November 2026). A page at a time, and only
// the rows on screen drawn. A list, never a database view.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { NotAnswering, useAgain } from "./again.tsx";
import { CommandFailed, call } from "./api.ts";
import { countOpen } from "./atHand.ts";
import { Breakable } from "./breakable.tsx";
import { useContentsSlot } from "./contentsSlot.ts";
import { countMark } from "./countSource.ts";
import { type FilesSummary, useFolderFiles, useKeepPlace } from "./FolderFiles.tsx";
import { inPrivate } from "./filesGroup.ts";
import { nameOfPath } from "./filesModel.ts";
import { FolderMark } from "./folderIcons.tsx";
import { useLeft } from "./leftColumn.ts";
import { FolderCrumbs } from "./NoteTools.tsx";
import { Opening } from "./Opening.tsx";
import { RowIcon } from "./RowIcon.tsx";
import { dayName, noteHref } from "./route.ts";
import { windowTitle } from "./windowTitle.ts";
import { writeIn } from "./writeNext.ts";

interface View {
  path: string;
  note?: { path: string; title: string; icon?: string | null; intro?: string[] };
  notes: { path: string; title: string; firstLine: string; modified: number }[];
  next?: string;
  noteCount: number;
}

const ROW = 76;
const OVER = 6;

const when = (ms: number) => {
  const days = Math.floor((Date.now() - ms) / 86_400_000);
  if (days < 1) return "Edited today";
  if (days < 2) return "Edited yesterday";
  return `Edited ${new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: days > 300 ? "numeric" : undefined }).format(new Date(ms))}`;
};

/** A paragraph's Markdown as plain words, for the introduction's few lines. */
export function plainOf(md: string): string {
  return md
    .replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_m, a: string, b?: string) =>
      (b ?? a).replace(/#.*$/, ""),
    )
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, "")
    .replace(/(\*\*|__|~~|==)(\S(?:.*?\S)?)\1/g, "$2")
    .replace(/(^|[^\w*])[*_](\S(?:.*?\S)?)[*_](?=$|[^\w*])/g, "$1$2")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

type Changes = { version: number; history?: number; last?: { all?: boolean; paths?: string[] } };

export function FolderPage({
  path,
  files: showFiles = false,
  changes,
}: {
  path: string;
  /** Its files shown at once (`#/folder?files`). */
  files?: boolean;
  changes: Changes;
}) {
  const [view, setView] = useState<View | undefined>();
  const [missing, setMissing] = useState(false);
  // At hand counts the overview as opened after 5 seconds in front (docs/at-hand-plan.md, 3).
  const shown = view?.path === path;
  useEffect(() => {
    if (!shown) return;
    const c = countOpen("folder", path, () => undefined);
    return c.stop;
  }, [path, shown]);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | undefined>();
  const [range, setRange] = useState({ from: 0, to: 24 });
  const list = useRef<HTMLDivElement>(null);
  const loading = useRef(false);
  const left = useLeft();
  const slot = useContentsSlot();
  const label = path === "" ? "The top of the vault" : nameOfPath(path);
  /**
   * The folders inside it, from the same command as the Files tree (its counts and privacy), and
   * the folder's own files in counts; the page is drawn once this and `folder view` have both
   * answered, so its line never changes after it is drawn (note-files plan, section 13.2).
   */
  const [listing, setListing] = useState<
    | {
        path: string;
        subs: { path: string; name: string; notes: number; locked: boolean }[];
        files?: FilesSummary;
      }
    | undefined
  >();
  const subs = listing?.path === path ? listing.subs : [];
  // Private itself is every vault's; a folder inside it is the user's own name for something, and
  // so may one be that is not there (it may have moved into Private).
  const named = shown && !missing && !(inPrivate(path) && path.includes("/"));
  useLayoutEffect(() => {
    document.title = windowTitle(named ? label : undefined);
  }, [named, label]);
  const [refresh, setRefresh] = useState(0);
  const keep = useKeepPlace(() => card.current);
  const card = useRef<HTMLElement>(null);
  const lastVersion = useRef<{ path: string; version: number } | undefined>(undefined);
  /** The folder whose page has been drawn: until it is, any change asks for everything. */
  const opened = useRef<string | undefined>(undefined);
  const notesLoaded = useRef(0);
  notesLoaded.current = view?.path === path ? view.notes.length : 0;

  /** The folder not answered: asked again by itself (again.tsx), never "There is no folder". */
  const again = useAgain(path);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again when the vault changes
  useEffect(() => {
    let live = true;
    again.asking();
    const was = lastVersion.current;
    lastVersion.current = { path, version: changes.version };
    const same = was?.path === path;
    const last = changes.last;
    // A change in this folder or below, of everything, unnamed, or after one not seen: everything
    // is asked for again, as far as was loaded. Any other change (a note elsewhere, which may have
    // started or stopped using a file here) asks again only for the counts.
    // A change arriving while the page is still opening drops that first answer, so it is asked for
    // again whole (on a slower machine the icons file, written elsewhere, left it at Opening…).
    const here =
      !same ||
      opened.current !== path ||
      changes.version !== (was?.version ?? 0) + 1 ||
      !last ||
      last.all === true ||
      !last.paths ||
      last.paths.some((p) => path === "" || p.startsWith(`${path}/`));
    const asList = call<{
      rows: { kind: string; path: string; name: string; notes: number; locked: boolean }[];
      otherFiles?: FilesSummary;
    }>("files list", { folder: path, limit: 200 }).then((l) => ({
      path,
      subs: l.rows
        .filter((r) => r.kind === "folder")
        .map((r) => ({ path: r.path, name: r.name, notes: r.notes, locked: r.locked })),
      ...(l.otherFiles ? { files: l.otherFiles } : {}),
    }));
    if (!same) setMissing(false);
    if (here) {
      const limit = same ? Math.min(500, Math.max(50, notesLoaded.current)) : 50;
      Promise.all([
        call<View>("folder view", { path, limit }),
        // The list not answered is the folder not answered (asked again), never a folder drawn
        // without its subfolders; any other refusal of the list leaves the subfolders out, as before.
        asList.catch((e: unknown) => {
          if (e instanceof CommandFailed && e.code !== "unavailable") return { path, subs: [] };
          throw e;
        }),
      ]).then(
        ([v, l]) => {
          if (!live) return;
          again.answered();
          setMissing(false);
          opened.current = path;
          setMissing(false);
          keep(() => {
            setView(v);
            setListing(l);
            if (same) setRefresh((n) => n + 1);
          });
        },
        (e: unknown) => {
          if (!live || again.missed(e)) return;
          // A refresh refused otherwise than "not found" keeps the folder shown (a sync that moved
          // it away and back says nothing wrong); a first load refused says there is no folder.
          const gone = e instanceof CommandFailed && e.code === "not_found";
          if (!gone && opened.current === path) return;
          setMissing(true);
          setView(undefined);
        },
      );
    } else
      asList.then(
        (l) =>
          live &&
          keep(() => {
            setListing(l);
            setRefresh((n) => n + 1);
          }),
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, [path, changes.version, again.attempt]);

  const more = useCallback(async () => {
    if (!view?.next || loading.current) return;
    loading.current = true;
    try {
      const v = await call<View>("folder view", { path, limit: 50, after: view.next });
      setView((now) => {
        if (!now) return now;
        const have = new Set(now.notes.map((n) => n.path));
        return {
          ...now,
          notes: [...now.notes, ...v.notes.filter((n) => !have.has(n.path))],
          ...(v.next ? { next: v.next } : { next: undefined as never }),
        };
      });
    } catch {
      // The list stays as it is.
    } finally {
      loading.current = false;
    }
  }, [view?.next, path]);

  // Only the rows near the window are drawn.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the card and list are drawn once the page is shown
  useLayoutEffect(() => {
    const read = () => {
      const el = list.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + window.scrollY;
      const first = Math.max(0, Math.floor((window.scrollY - top) / ROW) - OVER);
      const last = Math.ceil((window.scrollY + window.innerHeight - top) / ROW) + OVER;
      setRange((r) => (r.from === first && r.to === last ? r : { from: first, to: last }));
    };
    read();
    window.addEventListener("scroll", read, { passive: true });
    window.addEventListener("resize", read);
    // The files' grid opening, closing or showing all moves the list down the page: it is measured
    // again then, so no blank rows show until a scroll.
    const ro = new ResizeObserver(read);
    if (card.current) ro.observe(card.current);
    return () => {
      window.removeEventListener("scroll", read);
      window.removeEventListener("resize", read);
      ro.disconnect();
    };
  }, [shown]);
  useEffect(() => {
    if (view?.next && range.to >= view.notes.length - 2) void more();
  }, [range.to, view, more]);

  const make = async () => {
    const n = name.replace(/\s+/g, " ").trim();
    if (!n) return;
    try {
      const r = await call<{ path: string }>("note new", { name: n, folder: path });
      writeIn(r.path);
      location.hash = noteHref(r.path);
    } catch (e) {
      setProblem((e as Error).message);
    }
  };

  // The Contents tab has no sections to show for a folder.
  const outline =
    slot && left.tab === "contents" && left.open
      ? createPortal(
          <p className="rail-empty contents-empty">
            A folder has no sections. Open a note to see its sections.
          </p>,
          slot,
        )
      : null;

  const filesHere = listing?.path === path ? listing.files : undefined;
  const alone =
    shown && listing?.path === path && subs.length === 0 && (view?.notes.length ?? 0) === 0;
  const files = useFolderFiles({ path, summary: filesHere, alone, show: showFiles, refresh, keep });

  if (again.failed && view?.path !== path)
    return (
      <>
        {outline}
        <NotAnswering again={again} />
      </>
    );
  if (missing)
    return (
      <>
        {outline}
        <p className="status">There is no folder called {path}.</p>
      </>
    );
  if (!view || listing?.path !== path || !shown) return <Opening key={path} className="status" />;

  const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";

  return (
    <article ref={card} className="folder-card">
      {outline}
      {parent ? (
        <div className="folder-where">
          <FolderCrumbs folder={parent} label="Where this folder is" />
        </div>
      ) : null}
      <h1 className="folder-title">
        {path ? <FolderMark path={path} label /> : null}
        <Breakable text={label} />
      </h1>
      <p className="folder-facts">
        {[
          "Folder",
          subs.length ? `${subs.length} folder${subs.length === 1 ? "" : "s"}` : "",
          view.noteCount === 0
            ? subs.length
              ? "no notes directly in it"
              : "No notes yet"
            : `${view.noteCount} note${view.noteCount === 1 ? "" : "s"}`,
        ]
          .filter(Boolean)
          .join(" · ")}
        {files.piece}
      </p>
      {files.grid}
      {view.note ? (
        // The folder's own note introduces the page: its icon, title and first few paragraphs, with
        // Open; it stays in the list below too (14 November 2026).
        <section className="folder-intro" aria-label="About this folder">
          <h2 className="folder-intro-title">
            <RowIcon icon={view.note.icon} />
            <span>{view.note.title}</span>
          </h2>
          {(view.note.intro ?? [])
            .map(plainOf)
            .filter(Boolean)
            .map((t, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the paragraphs are in their fixed order
              <p key={i} className="folder-intro-line">
                {t}
              </p>
            ))}
          <a className="folder-intro-open" href={noteHref(view.note.path)}>
            Open
          </a>
        </section>
      ) : null}
      {subs.length ? (
        // A folder of folders shows them, to open, before its own notes (15 October 2026: the
        // overview of Obsidian_Export said it had no notes and showed nothing to click).
        <nav className="folder-subs" aria-label="Folders in it">
          {subs.map((f) => (
            <a
              key={f.path}
              className="folder-sub"
              href={`#/folder/${f.path.split("/").map(encodeURIComponent).join("/")}`}
            >
              <FolderMark path={f.path} />
              <span className="folder-sub-name">{f.name}</span>
              {f.locked ? <span className="files-lock" role="img" aria-label="Private" /> : null}
              <span className="folder-sub-count" {...countMark("folder-notes")}>
                {f.notes} note{f.notes === 1 ? "" : "s"}
              </span>
            </a>
          ))}
        </nav>
      ) : null}
      {view.notes.length === 0 && alone && (filesHere?.count ?? 0) > 0 ? null : view.notes
          .length === 0 ? (
        <div className="folder-empty">
          <p>
            {subs.length
              ? "No notes directly in this folder. Name one to put here."
              : "This folder has no notes yet. Name the first one here."}
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void make();
            }}
          >
            <input
              aria-label="Name of the new note"
              placeholder="Name of the new note"
              spellCheck={false}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setProblem(undefined);
              }}
            />
            <button type="submit" disabled={!name.trim()}>
              Make the note
            </button>
          </form>
          {problem ? <p className="edit-notice">{problem}</p> : null}
        </div>
      ) : (
        <div
          ref={list}
          className="folder-list-rows"
          style={{ height: view.notes.length * ROW + (view.next ? ROW : 0) }}
        >
          {view.notes.slice(range.from, range.to).map((n, k) => (
            <a
              key={n.path}
              data-anchor={`n:${n.path}`}
              className="folder-note"
              href={noteHref(n.path)}
              style={{ top: (range.from + k) * ROW, height: ROW - 8 }}
            >
              <span className="folder-note-title">{dayName(n.path) ?? n.title}</span>
              <span className="folder-note-line">{n.firstLine}</span>
              <span className="folder-note-when">{when(n.modified)}</span>
            </a>
          ))}
          {view.next ? (
            <p
              className="rail-empty"
              style={{ position: "absolute", top: view.notes.length * ROW }}
            >
              Loading more…
            </p>
          ) : null}
        </div>
      )}
    </article>
  );
}
