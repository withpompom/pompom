// At hand in the command bar (docs/at-hand-plan.md, sections 1 and 7): the rows of the last
// answer, each the kind's icon, the title and its reason in quiet type; held still while the bar is
// open; and what Enter or a click on a row does, with the row checked first when it is a note.
import { type ReactNode, useEffect, useState } from "react";
import { call, fileHref } from "./api.ts";
import {
  type AtHandAnswer,
  type AtHandRow,
  atHandNow,
  onAtHand,
  reasonWords,
  refreshAtHand,
} from "./atHand.ts";
import { fileKind } from "./fileKind.ts";
import { folderIconOf, useFolderIcons } from "./folderIcons.tsx";
import { showPictures } from "./ImageViewer.tsx";
import { FileDrawing } from "./icons.tsx";
import { PrivateMark } from "./privateMark.tsx";
import { drawnIcon, RowIcon } from "./RowIcon.tsx";
import { dayName } from "./route.ts";

/**
 * The answer the bar shows while it is open: the kept one at once, or the first to arrive when
 * there was none yet. Never swapped for a newer one while the bar is open.
 */
export function useAtHand(on: boolean, note: string | undefined): AtHandAnswer | undefined {
  const [answer, setAnswer] = useState(() => atHandNow(note));
  useEffect(() => {
    if (!on) return;
    refreshAtHand(note);
    return onAtHand(() => {
      const a = atHandNow(note);
      if (a) setAnswer((was) => was ?? a);
    });
  }, [on, note]);
  return on ? answer : undefined;
}

function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg
      className="hand-icon"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

/**
 * The kind's small icon, before the title: drawn in the text's quiet colour. A file is drawn by
 * its own kind, from its path (picture, PDF, audio, video or other; docs/icons-plan.md, 7c).
 */
export function AtHandIcon({ what, path }: { what: AtHandRow["what"]; path: string }) {
  switch (what) {
    case "folder":
      return <HandFolder path={path} />;
    case "file":
      return <FileDrawing kind={fileKind(path)} className="hand-icon" />;
    case "outside":
      return (
        <Glyph>
          <path d="M4 2.5h5.5L12 5v8.5H4z" />
          <path d="M9.5 2.5V5H12" />
          <path d="M13.5 9.5h-5m2-2l-2 2 2 2" />
        </Glyph>
      );
    case "conversation":
      return (
        <Glyph>
          <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />
        </Glyph>
      );
    case "captures":
      return (
        <Glyph>
          <path d="M2.5 9.5l1.5-5.5h8l1.5 5.5v3h-11z" />
          <path d="M2.5 9.5h3.5l.8 1.5h2.4l.8-1.5h3.5" />
        </Glyph>
      );
    case "reminder":
    case "reminders":
      return (
        <Glyph>
          <circle cx="8" cy="8.5" r="5" />
          <path d="M8 6v2.7l1.8 1.1" />
        </Glyph>
      );
    case "change":
    case "filing":
      return (
        <Glyph>
          <path d="M3 8a5 5 0 0 1 8.6-3.5L13 6" />
          <path d="M13 3v3h-3" />
          <path d="M13 8a5 5 0 0 1-8.6 3.5L3 10" />
        </Glyph>
      );
    default:
      return (
        <Glyph>
          <path d="M4 2.5h5.5L12 5v8.5H4z" />
          <path d="M9.5 2.5V5H12" />
          <path d="M6 8.5h4M6 11h3" />
        </Glyph>
      );
  }
}

/**
 * A folder on a row with no fold arrow: its emoji in place of the drawn folder when it has one,
 * saying Folder to screen readers and in its tooltip (docs/icons-plan.md, section 5).
 */
function HandFolder({ path }: { path: string }) {
  useFolderIcons();
  const icon = folderIconOf(path);
  if (icon)
    return (
      <span
        className="hand-icon hand-folder-icon pp-emoji"
        role="img"
        aria-label="Folder"
        title="Folder"
      >
        {drawnIcon(icon)}
      </span>
    );
  return (
    <Glyph>
      <path d="M2 4.5v8h12v-6.5H7.5L6 4.5z" />
    </Glyph>
  );
}

/** A row's title as it reads: a daily note by its day, as everywhere else. */
export const handTitle = (r: AtHandRow) =>
  (r.what === "note" ? dayName(r.target) : undefined) ?? r.title;

/** A row's accessible name: its title and its reason. */
export const handLabel = (r: AtHandRow, now: number) =>
  `${handTitle(r)}${r.private ? ", private" : ""}, ${reasonWords(r.reason, now)}`;

export interface HandOpen {
  /** Close the bar. */
  close: () => void;
  openNote: (path: string, at?: string) => void;
  peek: (path: string) => void;
  /** Said on the bar's line: a row gone, or in the Trash with Put back. */
  say: (words: string, putBack?: () => void) => void;
  /** The row is gone: take it out of the list. */
  drop: (r: AtHandRow) => void;
  /**
   * Whether this choice still stands: false once the bar has closed, another row was chosen or
   * the page moved on, so a check answering late never acts over what you did since.
   */
  current: () => boolean;
  /** When the rows' answer was given: Pompom's moves since then are followed. */
  since: number | undefined;
}

/** Where a vault folder's overview is. */
const folderHref = (path: string) =>
  `#/folder/${path.split("/").map(encodeURIComponent).join("/")}`;

/**
 * Open a row: a note where you left it (checked first: one renamed since opens at its new path,
 * one in the Trash says so with Put back, one gone is dropped), a folder's overview, a picture or
 * PDF large, a file outside the vault, the captures in the tray, a task in its note at its line,
 * and Today for what waits there.
 */
export async function openHandRow(r: AtHandRow, how: HandOpen, beside = false): Promise<void> {
  switch (r.what) {
    case "note": {
      const there = await whereNow(r.target, how.since);
      if (!how.current()) return;
      const go = there === undefined || there.there ? r.target : there.movedTo;
      if (go) return beside ? how.peek(go) : how.openNote(go);
      const trashed = await inTrash(r.target);
      if (!how.current()) return;
      if (trashed)
        return how.say("In the Trash.", () => {
          // Only this note, even when its folder went to the Trash whole.
          void call<{ path: string; placed: { from: string; to: string }[] }>("trash restore", {
            id: trashed.id,
            ...(trashed.folder ? { path: r.target } : {}),
          }).then(
            (p) => how.openNote(p.placed.find((x) => x.from === r.target)?.to ?? p.path),
            (e) => how.say(`Not put back: ${(e as Error).message}`),
          );
        });
      how.drop(r);
      return how.say("No longer there.");
    }
    case "reminder":
      return how.openNote(r.target, r.line ? `L${r.line}` : undefined);
    case "folder":
      how.close();
      location.hash = folderHref(r.target);
      return;
    case "file": {
      how.close();
      const href = await fileHref(r.target);
      if (/\.(png|jpe?g|gif|webp|avif|svg|heic)$/i.test(r.target))
        showPictures([{ src: href, name: r.title }], 0);
      else window.open(href, "_blank", "noopener");
      return;
    }
    case "outside":
      how.close();
      location.hash = `#/opened/${encodeURIComponent(r.target)}`;
      return;
    case "captures":
      how.close();
      window.dispatchEvent(new CustomEvent("pompom-captures-show"));
      return;
    default:
      // An interrupted change, filing's passages, several missed reminders: on Today.
      how.close();
      location.hash = "#/";
  }
}

/**
 * Whether a note is there now, or where Pompom moved it since (followed through its own renames
 * and moves, never guessed from a title); undefined when it could not be asked.
 */
export async function whereNow(
  path: string,
  since: number | undefined,
): Promise<{ there: boolean; movedTo?: string } | undefined> {
  try {
    return await call<{ there: boolean; movedTo?: string }>("recent check", {
      path,
      ...(since !== undefined ? { since } : {}),
    });
  } catch {
    return undefined;
  }
}

/** The deletion holding this note in the Trash, among the newest, if it is there. */
async function inTrash(path: string): Promise<{ id: string; folder: boolean } | undefined> {
  try {
    const r = await call<{ deletions: { id: string; path: string; folder: boolean }[] }>(
      "trash list",
      {
        limit: 50,
      },
    );
    // The note itself, or a folder trashed whole that held it. Notes removed together are kept
    // under their common folder, which says nothing of which notes: those read as gone.
    const d = r.deletions.find(
      (x) => x.path === path || (x.folder && path.startsWith(`${x.path}/`)),
    );
    return d ? { id: d.id, folder: d.path !== path } : undefined;
  } catch {
    return undefined;
  }
}

/** The rows in the bar, under the Last search row. `first` is the index of the first row. */
export function AtHandRows({
  answer,
  rows,
  first,
  active,
  setActive,
  choose,
}: {
  answer: AtHandAnswer;
  rows: AtHandRow[];
  first: number;
  active: number;
  setActive: (n: number) => void;
  choose: (r: AtHandRow) => void;
}) {
  const now = Date.now();
  return (
    <>
      <p className="bar-section">At hand</p>
      {rows.length === 0 ? <p className="bar-empty">Notes you open will show here.</p> : null}
      {rows.map((r, i) => (
        <button
          type="button"
          key={`${r.what}:${r.target}:${r.line ?? ""}:${r.title}`}
          className={`bar-result bar-hand${i + first === active ? " active" : ""}`}
          role="option"
          // Reached by the keys in the box, never by Tab: Enter there opens the selected row.
          tabIndex={-1}
          aria-selected={i + first === active}
          aria-label={handLabel(r, now)}
          data-what={r.what}
          data-target={r.target}
          onMouseMove={() => setActive(i + first)}
          // The focus stays in the box, so the keys still work after a row found gone is dropped.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => choose(r)}
        >
          <span className="bar-hand-head">
            <AtHandIcon what={r.what} path={r.target} />
            <span className="bar-title">
              <RowIcon icon={r.icon} />
              {handTitle(r)}
            </span>
            {r.private ? <PrivateMark madeFrom={r.madeFrom} /> : null}
          </span>
          <span className="bar-why">{reasonWords(r.reason, now)}</span>
        </button>
      ))}
      {answer.quietLine ? (
        <p className="bar-hand-quiet">
          Pompom remembers what you open, for 30 days on this computer.{" "}
          <a href="#/settings">Settings</a>
        </p>
      ) : null}
    </>
  );
}
