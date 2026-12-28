// The note's own tools: its title with rename and trash, and its history in the side rail.

import {
  Fragment,
  type MutableRefObject,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { CommandFailed, call } from "./api.ts";
import { trashQuestionOf } from "./fileActions.ts";
import { GUIDELINES_FIXED, GUIDELINES_STAYS, isGuidelines } from "./guidelines.ts";
import { by, inDay, pointSaid } from "./historyWords.ts";
import { Bin, ChevronRight, MoveToFolder } from "./icons.tsx";
import { TITLE_FIND, type TitleFind } from "./live/find.ts";
import { imeFieldEvent } from "./live/ime.ts";
import type { LiveControl, PutBackEdit } from "./live/LiveEditor.tsx";
import {
  announceMoved,
  FolderRows,
  folderRows,
  type MoveQuestion,
  type MoveTarget,
  moveNote,
  pickable,
  typedFolder,
  useFolders,
} from "./Move.tsx";
import { drawnIcon } from "./RowIcon.tsx";
import { folderHref } from "./route.ts";
import { formatWhen } from "./when.ts";

interface Version {
  id: number;
  at: number;
  author: string;
  reason: string;
  hash: string | null;
  /** What the save after it changed ("Added 12 words"). */
  change?: string;
}

/** A recent save in a few words: what it changed, and why when it was more than an edit (K0004). */
const saveSaid = (v: Version) => {
  const why = v.reason || "Saved";
  if (!v.change) return why;
  if (why === "Edited" || why === "Saved") return v.change;
  return `${why}: ${v.change.charAt(0).toLowerCase()}${v.change.slice(1)}`;
};

/** One way to write a time in the panel: "Today 23:14", "Tue 17 Nov 10:57" (plan section 4). */
const when = (ms: number) => formatWhen(ms);

const message = (e: unknown) =>
  e instanceof CommandFailed || e instanceof Error ? e.message : String(e);

/** The name to ask about, or null when the title has not changed. */
export function renameTarget(field: string, title: string): string | null {
  const next = field.replace(/[\r\n]+/g, " ").trim();
  return next !== "" && next !== title.replace(/[\r\n]+/g, " ").trim() ? next : null;
}

/** The note's title, which can be renamed in place, and a way to move the note to the trash. */
/** Save what is typed first, and hold the note still, while a rename or move runs. */
export interface Hold {
  /** Save what is typed in the editor first; false if it could not be. */
  beforeChange?: () => Promise<boolean>;
  /** The rename or move is over, done or not. */
  afterChange?: () => void;
  /**
   * Save first and hold the note still for one move: the release of that hold, bound to it, or
   * false if what is typed could not be saved. A late release never frees a newer hold.
   */
  begin?: () => Promise<false | (() => void)>;
}

/**
 * The note's title, editable in place as in Obsidian. A changed title shows the question under it
 * while you type, so one Enter answers it, as Rename does, and Escape puts the name back (decided
 * 5 December 2026: a second Enter read as a bug). The focus comes back to
 * the title, at the new name's end, once the page has followed the note.
 */
/**
 * A note's icon before its title (docs/emoji-plan.md, section 6): its own button, apart from the
 * title's field, so renaming never touches the icon. With none set, a faint smiley in the margin,
 * where block handles sit, so nothing moves. The note's page and Today's both use it.
 */
export function NoteIconButton({
  icon,
  onPick,
}: {
  icon?: string | undefined;
  onPick: (button: HTMLElement) => void;
}) {
  return (
    <button
      type="button"
      className={icon ? "note-icon pp-emoji" : "note-icon-add"}
      aria-label={icon ? `Icon ${icon}: change or remove` : "Add icon"}
      title={icon ? "Change icon" : "Add icon"}
      onClick={(e) => onPick(e.currentTarget)}
    >
      {icon ? drawnIcon(icon) : <SmileIcon />}
    </button>
  );
}

/** The path whose title takes the focus back when a rename started from it is over. */
let titleAfterRename: { path: string; at: number } | undefined;

export function NoteHeading({
  path,
  title,
  onRenamed,
  beforeChange,
  afterChange,
  icon,
  onPickIcon,
}: Hold & {
  path: string;
  title: string;
  onRenamed: (to: string, change: number, links: number) => void;
  /** The note's icon (docs/emoji-plan.md, section 6), drawn before the title. */
  icon?: string | undefined;
  /** Open the picker for the icon, under the button pressed; given only while emoji is on. */
  onPickIcon?: ((button: HTMLElement) => void) | undefined;
}) {
  const [name, setName] = useState(title);
  const [problem, setProblem] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);

  // Enter never writes in the title: one an input method sends as it confirms a word is left alone
  // by the keys below, and would put a space into the name. A paste is another kind of input.
  useEffect(() => {
    const t = field.current;
    const noBreak = (e: InputEvent) => {
      if (e.inputType === "insertLineBreak" || e.inputType === "insertParagraph")
        e.preventDefault();
    };
    t?.addEventListener("beforeinput", noBreak);
    return () => t?.removeEventListener("beforeinput", noBreak);
  }, []);

  // Another note, or the same one renamed: the field shows its name.
  useEffect(() => {
    setName(title);
    setProblem(undefined);
  }, [title]);

  // After a rename, done or not, the title has the focus back, at its end, once the page holds the
  // note at the path it ended at (the heading may be drawn afresh there).
  useEffect(() => {
    const t = field.current;
    const back = titleAfterRename;
    if (busy || !t || back?.path !== path) return;
    titleAfterRename = undefined;
    // Not after a page that never came (the note went elsewhere meanwhile).
    if (Date.now() - back.at > 10_000) return;
    // Only when nothing else has the focus: the title was disabled while the rename ran, so the
    // focus fell to the page; if the user went into the note's text meanwhile, it stays there, and the
    // keys typed next reach the note, never the title (rule 15; review of a-rename-enter).
    const on = document.activeElement;
    if (on && on !== document.body && on !== t && !on.closest(".rename-confirm")) return;
    t.focus();
    t.setSelectionRange(t.value.length, t.value.length);
  }, [busy, path]);

  // The find bar's matches in a first line that repeats the title, which is folded out of sight,
  // lit here instead (docs/links-drawn-plan.md, card T).
  const [found, setFound] = useState<TitleFind | null>(null);
  useEffect(() => {
    const on = (e: Event) => setFound((e as CustomEvent<TitleFind | null>).detail);
    document.addEventListener(TITLE_FIND, on);
    return () => document.removeEventListener(TITLE_FIND, on);
  }, []);
  const lit =
    found && found.title === title && name === title
      ? found.ranges.filter((r) => r.from >= 0 && r.to <= name.length && r.from < r.to)
      : [];

  const next = renameTarget(name, title);
  const changed = next !== null;
  // The AGENTS note keeps its name, where AI tools look for it (agent guidelines plan, section 4):
  // its title reads as any title, and typing in it says why it stays.
  const fixed = isGuidelines(path);

  const cancel = () => {
    setName(title);
    setProblem(undefined);
  };

  const rename = async () => {
    if (!changed) return cancel();
    setBusy(true);
    titleAfterRename = { path, at: Date.now() };
    if (beforeChange && !(await beforeChange())) {
      setBusy(false);
      return setProblem("Your latest edits could not be saved, so the note was not renamed.");
    }
    try {
      const r = await call<{ to: string; change: number; updated: { links: number }[] }>(
        "note rename",
        { note: path, name: next },
      );
      titleAfterRename = { path: r.to, at: Date.now() };
      onRenamed(
        r.to,
        r.change,
        r.updated.reduce((n, u) => n + u.links, 0),
      );
      setBusy(false);
      // The page follows the note to its new path, and the hold ends when it arrives; a rename
      // that kept the path ends it here.
      if (r.to === path) afterChange?.();
    } catch (e) {
      setProblem(message(e));
      setBusy(false);
      afterChange?.();
    }
  };

  return (
    <div className="note-heading">
      {onPickIcon ? <NoteIconButton icon={icon} onPick={onPickIcon} /> : null}
      <h1 className={lit.length ? "note-title note-title-found" : "note-title"}>
        {lit.length ? (
          <div className="note-title-marks" aria-hidden="true">
            {lit.map((m, i) => (
              <Fragment key={m.from}>
                {name.slice(i ? (lit[i - 1] as { to: number }).to : 0, m.from)}
                <mark className={i === found?.current ? "current" : undefined}>
                  {name.slice(m.from, m.to)}
                </mark>
              </Fragment>
            ))}
            {name.slice((lit[lit.length - 1] as { to: number }).to)}
          </div>
        ) : null}
        <textarea
          ref={field}
          className="note-title-field"
          aria-label="Title"
          // A new name typed and not yet answered: no reload comes under it (api.ts).
          data-unsaved={name !== title ? "" : undefined}
          rows={1}
          spellCheck={false}
          value={name}
          disabled={busy}
          readOnly={fixed}
          aria-description={fixed ? GUIDELINES_STAYS : undefined}
          onPaste={fixed ? () => setProblem(GUIDELINES_FIXED) : undefined}
          onChange={(e) => {
            // A title is one line: a line break or tab pasted becomes a space.
            setName(e.target.value.replace(/[\r\n\t\v\f]+/g, " "));
            setProblem(undefined);
          }}
          onKeyDown={(e) => {
            // An input method's own Enter and Escape choose or drop what it is composing.
            if (imeFieldEvent(e.nativeEvent)) return;
            if (
              fixed &&
              !e.metaKey &&
              !e.ctrlKey &&
              (e.key.length === 1 ||
                e.key === "Backspace" ||
                e.key === "Delete" ||
                e.key === "Enter")
            ) {
              e.preventDefault();
              setProblem(GUIDELINES_FIXED);
              return;
            }
            // Home and End stay in the title: Chrome would otherwise scroll the whole page when the
            // caret is already there.
            if ((e.key === "Home" || e.key === "End") && !e.metaKey && !e.ctrlKey) {
              e.preventDefault();
              const t = e.currentTarget;
              const at = e.key === "Home" ? 0 : t.value.length;
              if (e.shiftKey) {
                const anchor =
                  t.selectionDirection === "backward" ? t.selectionEnd : t.selectionStart;
                t.setSelectionRange(
                  Math.min(anchor, at),
                  Math.max(anchor, at),
                  at < anchor ? "backward" : "forward",
                );
              } else t.setSelectionRange(at, at);
              return;
            }
            // One Enter renames, as Rename does; with the name unchanged it does nothing.
            if (e.key === "Enter") {
              e.preventDefault();
              if (changed) void rename();
            }
            if (e.key === "Escape") {
              e.preventDefault();
              cancel();
              field.current?.blur();
            }
          }}
        />
      </h1>
      {changed ? (
        <div className="rename-confirm">
          <span>Rename this note to “{next}”? Links to it will be updated.</span>
          <button
            type="button"
            className="rename-yes"
            disabled={busy}
            onClick={() => void rename()}
          >
            Rename
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              cancel();
              field.current?.focus();
            }}
          >
            Cancel
          </button>
        </div>
      ) : null}
      {problem ? <p className="edit-notice">{problem}</p> : null}
    </div>
  );
}

/**
 * Where the note is, and Move: another folder, existing or new, typed or picked from a list that
 * filters as you type. Links to the note are updated by the same command as the terminal's
 * `pompom note move`, which asks first when the move would change the note's privacy, take a day's
 * note out of Daily, or meet a name already there.
 */
/** The folders shown above a note's title: all of them up to three, else the first, "…" and the last two. */
function crumbsOf(folder: string): { name: string; path: string }[] {
  const parts = folder.split("/").filter(Boolean);
  if (!parts.length) return [{ name: "Top of the vault", path: "" }];
  const all = parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join("/") }));
  if (all.length <= 3) return all;
  const hidden = all[all.length - 3] as { path: string };
  return [
    all[0] as { name: string; path: string },
    { name: "…", path: hidden.path },
    ...all.slice(-2),
  ];
}

/**
 * A folder path as a quiet line of links, each opening its folder's page (14 November 2026):
 * above a note's title, where the note's own folder is the current place (`here`), and above a
 * folder page's title, where the folders shown are the ones it sits in. A long path keeps its first
 * folder and its last two; a note at the top of the vault says so, so the line never floats as a
 * stray word. A click once only showed the folder in Files, which looked like nothing when Files
 * already showed it (14 November 2026 evening).
 */
export function FolderCrumbs({
  folder,
  label,
  here,
}: {
  folder: string;
  label: string;
  here?: boolean;
}) {
  return (
    <nav className="crumbs" aria-label={label} data-folder={folder}>
      {crumbsOf(folder).map((c, i, all) => {
        const last = here === true && i === all.length - 1;
        return (
          <Fragment key={c.path}>
            {i > 0 ? (
              <span className="crumb-sep" aria-hidden="true">
                <ChevronRight />
              </span>
            ) : null}
            {c.path === "" ? (
              <span className="crumb crumb-here" aria-current="location">
                {c.name}
              </span>
            ) : (
              <a
                className={last ? "crumb crumb-here" : "crumb"}
                aria-current={last ? "location" : undefined}
                title={`Open the folder ${c.path}`}
                aria-label={c.name === "…" ? `Folders between: ${c.path}` : undefined}
                href={folderHref(c.path)}
              >
                {c.name}
              </a>
            )}
          </Fragment>
        );
      })}
    </nav>
  );
}

/** The note's "…" menu reaches the folder box through this: Move to… opens it, Make private moves. */
export interface FolderControl {
  open(): void;
  moveTo(folder: string): void;
}

export function FolderButton({
  path,
  folder,
  beforeChange,
  afterChange,
  begin,
  control,
  inMenu,
}: Hold & {
  path: string;
  folder: string;
  control?: MutableRefObject<FolderControl | undefined>;
  /**
   * Only the room the box opens from, under the note menu's button, with no path and no caret: a
   * daily note, whose page shows its day and not its folder, moves from its "…" menu as from its row
   * in Files (26 November 2026: the two menus show the same rows).
   */
  inMenu?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState(folder);
  /** Typed since the box opened: until then every folder shows. */
  const [typed, setTyped] = useState(false);
  const [active, setActive] = useState(-1);
  const [question, setQuestion] = useState<MoveQuestion | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const data = useFolders(path, open);
  const rows = folderRows(data, typed ? to : "", folder);
  // The AGENTS note stays at the top: Move says why, under itself and when chosen (section 4).
  const fixed = isGuidelines(path);
  const picks = pickable(rows);

  /** A move asked from the menu that stopped at a question: the box opens on it, kept. */
  const keepQuestion = useRef(false);
  useEffect(() => {
    if (!open) return;
    // Opened on a menu move's question: the box keeps where it was going and what it asks.
    if (!keepQuestion.current) {
      setTo(folder);
      setQuestion(undefined);
    }
    keepQuestion.current = false;
    setTyped(false);
    setActive(-1);
    field.current?.select();
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) setOpen(false);
    };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", away);
      window.removeEventListener("keydown", key);
    };
  }, [open, folder]);
  // Opened from the menu, the focus goes back to the menu's button as the box closes, as the bin's
  // question does, unless it went somewhere of its own meanwhile.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) wasOpen.current = true;
    else if (wasOpen.current) {
      wasOpen.current = false;
      const at = document.activeElement;
      if (inMenu && box.current?.isConnected && (at === document.body || at === null))
        menuButtonBy(box.current)?.focus();
    }
  }, [open, inMenu]);

  const move = async (target: MoveTarget) => {
    if (typedFolder(target.folder) === folder && target.name === undefined) return setOpen(false);
    // The box says where the note is going, not the letters typed to find it (9 November 2026).
    setTo(target.folder);
    setBusy(true);
    setProblem(undefined);
    setQuestion(undefined);
    try {
      const hold = {
        ...(beforeChange ? { beforeChange } : {}),
        ...(afterChange ? { afterChange } : {}),
        ...(begin ? { begin } : {}),
      };
      const r = await moveNote(path, { ...target, folder: typedFolder(target.folder) }, hold);
      setBusy(false);
      if ("question" in r) return setQuestion(r.question);
      setOpen(false);
      // The page follows the note; the hold ends when it arrives.
      announceMoved(r.moved, r.release);
    } catch (e) {
      setProblem(message(e));
      setBusy(false);
    }
  };
  /** The row picked with the keys, or else what is typed. */
  const chosen = () => picks[active]?.path ?? to;
  const openBox = () => {
    if (fixed) return setProblem((p) => (p ? undefined : GUIDELINES_FIXED));
    setProblem(undefined);
    setOpen((o) => !o);
  };
  if (control)
    control.current = {
      open: () => {
        if (!open) openBox();
        else field.current?.focus();
      },
      // Make private: the same move as choosing the Private folder in the box, with its hold and
      // its question; the box opens only to show a question or a problem.
      moveTo: (to) => {
        if (fixed) return openBox();
        void (async () => {
          const shown = await moveFromMenu(to);
          if (shown) {
            keepQuestion.current = true;
            setOpen(true);
          }
        })();
      },
    };
  /** A move from the menu: true when it stopped with something to show in the box. */
  const moveFromMenu = async (to: string): Promise<boolean> => {
    if (typedFolder(to) === folder) return false;
    setBusy(true);
    setProblem(undefined);
    setQuestion(undefined);
    try {
      const hold = {
        ...(beforeChange ? { beforeChange } : {}),
        ...(afterChange ? { afterChange } : {}),
        ...(begin ? { begin } : {}),
      };
      const r = await moveNote(path, { folder: typedFolder(to) }, hold);
      setBusy(false);
      if ("question" in r) {
        setTo(to);
        setQuestion(r.question);
        return true;
      }
      announceMoved(r.moved, r.release);
      return false;
    } catch (e) {
      setProblem(message(e));
      setBusy(false);
      return true;
    }
  };

  return (
    <span className={inMenu ? "folder-tool in-menu" : "folder-tool"} ref={box}>
      {inMenu ? null : (
        <>
          {/* Where the note is, as a quiet path (14 November 2026, from Google Drive's heading). */}
          <FolderCrumbs folder={folder} label="Where this note is" here />
          <button
            type="button"
            className="folder-move"
            aria-label="Move"
            aria-expanded={open}
            title={fixed ? GUIDELINES_STAYS : "Move this note to another folder"}
            aria-describedby={fixed ? "guidelines-stays" : undefined}
            onClick={openBox}
          >
            {/* A word where you look, not a bare chevron (30 November 2026: "this icon is not very
                obvious for moving the note to a different folder"). */}
            <MoveToFolder />
            <span className="folder-move-word">Move</span>
          </button>
        </>
      )}
      {fixed && !inMenu ? (
        <small id="guidelines-stays" className="folder-move-why">
          {GUIDELINES_STAYS}
        </small>
      ) : null}
      {fixed && problem ? (
        <div className="trash-confirm" role="alert">
          <p className="edit-notice">{problem}</p>
        </div>
      ) : null}
      {open ? (
        <form
          className="trash-confirm folder-confirm"
          aria-label="Move to a folder"
          onSubmit={(e) => {
            e.preventDefault();
            void move({ folder: chosen() });
          }}
        >
          <label className="trash-confirm-text" htmlFor="move-to">
            Move to a folder. A new name makes a new folder; links to this note are updated.
          </label>
          <input
            id="move-to"
            ref={field}
            className="folder-input"
            role="combobox"
            aria-expanded={!question}
            aria-autocomplete="list"
            value={to}
            placeholder="Type to find a folder"
            autoComplete="off"
            spellCheck={false}
            // biome-ignore lint/a11y/noAutofocus: the box opened to be typed in
            autoFocus
            onChange={(e) => {
              setTo(e.target.value);
              setTyped(true);
              setQuestion(undefined);
              setProblem(undefined);
              // The best match is ready for Enter.
              setActive(typedFolder(e.target.value) ? 0 : -1);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !question) {
                e.preventDefault();
                const by = e.key === "ArrowDown" ? 1 : -1;
                setActive((a) => Math.max(0, Math.min(picks.length - 1, a + by)));
              }
            }}
          />
          {question ? (
            <div className="move-question" role="alert">
              <p className="move-question-text">{question.message}</p>
              <div className="trash-confirm-actions">
                <button
                  type="button"
                  className="rename-yes"
                  disabled={busy}
                  onClick={() => void move(question.next)}
                >
                  {question.answer}
                </button>
                <button type="button" onClick={() => setOpen(false)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <FolderRows
              rows={rows}
              active={active}
              onHover={setActive}
              onPick={(p) => void move({ folder: p })}
            />
          )}
          {problem ? <p className="edit-notice">{problem}</p> : null}
          {question ? null : (
            <div className="trash-confirm-actions">
              <button type="submit" className="rename-yes" disabled={busy}>
                Move
              </button>
              <button type="button" onClick={() => setOpen(false)}>
                Cancel
              </button>
            </div>
          )}
        </form>
      ) : null}
    </span>
  );
}

/**
 * The bin: moves the note to the trash at once, with Undo on the line that follows, as Delete in
 * the Files panel does (1 November 2026, trash plan D8). The note is saved first.
 */
/** The note menu's button beside the bin's room, where the focus goes back after its question. */
const menuButtonBy = (box: HTMLElement | null) =>
  box?.parentElement?.querySelector<HTMLButtonElement>(".note-menu-button") ?? null;

export function TrashButton({
  path,
  onTrashed,
  beforeChange,
  afterChange,
  opener,
}: Hold & {
  path: string;
  onTrashed: (id: string) => void;
  /**
   * Given, the bin is the note menu's last row (14 November 2026, header option A): no button
   * here, only the room its question and problem open from, under the menu's button; the menu's row
   * starts the same flow through this.
   */
  opener?: MutableRefObject<(() => void) | undefined>;
}) {
  const [problem, setProblem] = useState<string | undefined>();
  // The AGENTS note's question, asked before it goes (docs/agent-guidelines-plan.md, section 5).
  const [ask, setAsk] = useState<ReturnType<typeof trashQuestionOf>>();
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  // The question takes the focus to Keep it, so a habitual Enter keeps the note (Claude review,
  // 10 November 2026); answered or dismissed, the focus goes back to the bin.
  const keep = useRef<HTMLButtonElement>(null);
  const bin = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (ask) {
      asked.current = true;
      keep.current?.focus();
    } else if (asked.current) {
      asked.current = false;
      if (box.current?.isConnected && document.activeElement === document.body)
        (bin.current ?? menuButtonBy(box.current))?.focus();
    }
  }, [ask]);

  // A problem's line goes with a click elsewhere, or Escape; the question too, keeping the note.
  useEffect(() => {
    if (!problem && !ask) return;
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) {
        setProblem(undefined);
        setAsk(undefined);
      }
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setProblem(undefined);
        setAsk(undefined);
      }
    };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", away);
      window.removeEventListener("keydown", key);
    };
  }, [problem, ask]);

  const trash = async (accept = false) => {
    if (busy) return;
    setProblem(undefined);
    setAsk(undefined);
    setBusy(true);
    if (beforeChange && !(await beforeChange())) {
      setBusy(false);
      return setProblem("Your latest edits could not be saved, so the note was not moved.");
    }
    try {
      const r = await call<{ id: string }>("note trash", {
        note: path,
        ...(accept ? { guidelines: "accept" } : {}),
      });
      onTrashed(r.id);
    } catch (e) {
      const q = trashQuestionOf(e);
      if (q) setAsk(q);
      else setProblem(message(e));
    } finally {
      setBusy(false);
      afterChange?.();
    }
  };

  if (opener) opener.current = () => void trash();

  return (
    <span className={opener ? "trash-tool in-menu" : "trash-tool"} ref={box}>
      {opener ? null : (
        <button
          type="button"
          className="icon-button"
          ref={bin}
          aria-label="Move to the trash"
          title="Move to the trash"
          disabled={busy}
          onClick={() => void trash()}
        >
          <Bin />
        </button>
      )}
      {problem ? (
        <div className="trash-confirm" role="alert">
          <p className="edit-notice">{problem}</p>
        </div>
      ) : null}
      {ask ? (
        <div className="trash-confirm" role="alertdialog" aria-label={ask.message}>
          <p className="edit-notice">{ask.message}</p>
          <div className="trash-confirm-actions">
            <button type="button" className="rename-yes" onClick={() => void trash(true)}>
              {ask.answer}
            </button>
            <button ref={keep} type="button" onClick={() => setAsk(undefined)}>
              {ask.keep}
            </button>
          </div>
        </div>
      ) : null}
    </span>
  );
}

interface CheckpointRow {
  commit: string;
  at: number;
  author: string;
  message: string;
  /** What it changed, in words, worked out when the list is asked for. */
  said?: string;
}

interface Part {
  op: "equal" | "removed" | "added";
  text: string;
}
interface Block {
  text: string;
  lines: { from: number; to: number };
}
type Change =
  | { type: "added"; after: Block }
  | { type: "removed"; before: Block }
  | { type: "changed" | "moved"; before: Block; after: Block; parts?: Part[] };
type Property =
  | { field: string; change: "added" | "removed"; values: unknown[] }
  | { field: string; change: "changed"; old: unknown; new: unknown };
interface Diff {
  changed: boolean;
  properties: Property[];
  blocks: Change[];
}

/** A burst: saves less than 30 seconds apart, and what it deleted, in words. */
interface BurstRow {
  id: number;
  at: number;
  end: number;
  saves: number;
  deleted: string | null;
  /** What it did, body first then properties ("removed the alias Trinity College Dublin"). */
  words: string;
}
interface Bursts {
  entry: string;
  before: string | null;
  first: boolean;
  base: string | null;
  bursts: BurstRow[];
}

/** One stretch of a put-back: where it goes and how sure that is. */
interface Stretch {
  burst: number;
  kind: "deleted" | "added";
  status: string;
  reason?: string;
  flag?: string;
  under?: string;
  included: boolean;
  text: string;
  at?: number;
  /** For a part of the properties: its field. */
  field?: string;
}
interface Reversed {
  /** What the answer writes: sent back with an approval, so nothing else is written. */
  shown?: string;
  base: string;
  exact: boolean;
  changed: boolean;
  written: boolean;
  words: string;
  /** The words as a change's reason: properties counted, never named. */
  reason: string;
  properties: boolean;
  rough: boolean;
  edits: PutBackEdit[];
  parts: Stretch[];
  checkpoint?: string;
  /** The editor's mark (`seen()`) from before it was worked out, kept with a preview. */
  seen?: number;
  /** Why it may not be written, such as private words into a note that is no longer private. */
  refused?: string;
  /** What the burst offers: Put back, or Restore the version before this, or nothing. */
  offer: "putBack" | "restore" | "none";
  /** Why there is no Put back, in one line. */
  why?: string;
  restore?: { id: number } | { commit: string };
  /** Some bursts asked for were gone, as writing went on: worked out again once they are read. */
  stale?: boolean;
}

/** What a put-back is asked for: one entry, some of its bursts, and parts put back as well. */
interface Ask {
  entry: string;
  bursts?: number[];
  parts: "deleted" | "all";
  also?: number[];
}

const LABEL: Record<Change["type"], string> = {
  added: "Added",
  removed: "Deleted",
  changed: "Changed",
  moved: "Moved",
};

const show = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

const CHANGED_SINCE = "The note changed since; here is the restored text on the note as it is now.";

/** A whole version put back, worked out without writing (`history revert --preview`). */
interface Revert {
  base: string;
  edits?: PutBackEdit[];
  reason?: string;
  refused?: string;
}

/** What a change did: the old text struck through, the new underlined. */
function ChangeView({ change }: { change: Change }) {
  if (change.type === "added")
    return (
      <p className="diff-text">
        <ins>{change.after.text.trim()}</ins>
      </p>
    );
  if (change.type === "removed")
    return (
      <p className="diff-text">
        <del>{change.before.text.trim()}</del>
      </p>
    );
  if (!change.parts) return <p className="diff-text">{change.after.text.trim()}</p>;
  return (
    <p className="diff-text">
      {change.parts.map((p, i) => {
        const Tag = p.op === "added" ? "ins" : p.op === "removed" ? "del" : "span";
        // biome-ignore lint/suspicious/noArrayIndexKey: parts have no identity but their order
        return <Tag key={i}>{p.text}</Tag>;
      })}
    </p>
  );
}

/** Where a stretch goes, in words, for the preview. */
function placeWords(p: Stretch): string {
  if (p.kind === "added") return p.included ? "Taken out." : (p.reason ?? "Left as it is.");
  switch (p.status) {
    case "exact":
      return "Goes back in its place.";
    case "there":
      return "Already there.";
    case "nowhere":
      return "Pompom cannot tell where this went. Copy it to put it where you want.";
    default:
      return p.reason ?? "Placed with less certainty.";
  }
}

/**
 * The bursts of one change, each saying what it did (docs/history-props-plan.md, sections 3 and 4).
 * With one burst there is no choosing: its offer shows at once. With several, a burst is chosen by
 * a click, on a soft highlight with a small round mark (never a checkbox), none to start with, so
 * Pompom never chooses between changes for you. What the chosen bursts offer is worked out as they
 * are chosen: Put back when any part comes back or awaits your choice; otherwise one line why, and
 * Restore the version before this.
 */
function Deletions({
  entry,
  bursts,
  busy,
  preview,
  offerFor,
  restoreFor,
  onPutBack,
  onChoose,
  onConfirm,
  onCancel,
}: {
  entry: string;
  bursts: BurstRow[];
  busy: boolean;
  preview: { ask: Ask; result: Reversed; note?: string } | undefined;
  /** The put-back worked out for these bursts, shown nowhere: what they offer. */
  offerFor: (ask: Ask) => Promise<Reversed>;
  /** Restore the version before this, with its confirmation. */
  restoreFor: (restore: NonNullable<Reversed["restore"]>) => ReactNode;
  onPutBack: (ask: Ask) => void;
  onChoose: (ask: Ask) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const rows = bursts.filter((b) => b.words);
  const key = rows.map((b) => b.id).join(",");
  const one = rows.length === 1;
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  // biome-ignore lint/correctness/useExhaustiveDependencies: by the bursts' ids
  useEffect(() => {
    setChosen((t) => new Set([...t].filter((id) => rows.some((b) => b.id === id))));
  }, [key]);
  const ids = one
    ? [(rows[0] as BurstRow).id]
    : rows.filter((b) => chosen.has(b.id)).map((b) => b.id);
  const ask: Ask = { entry, bursts: ids, parts: "deleted" };
  const askKey = `${entry}:${ids.join(",")}`;
  const [worked, setWorked] = useState<{ key: string; result: Reversed } | undefined>();
  // Worked out again whenever the bursts are read again, as the note may have changed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: by what is chosen and the bursts read
  useEffect(() => {
    if (ids.length === 0) return;
    let live = true;
    offerFor(ask).then(
      // A stale offer is not shown: the one before stays until the bursts are read again as the
      // note saves, and asked again (no flicker while you write).
      (result) => {
        if (live && !result.stale) setWorked({ key: askKey, result });
      },
      () => live && setWorked(undefined),
    );
    return () => {
      live = false;
    };
  }, [askKey, bursts]);
  if (rows.length === 0) return <p className="rail-empty">Nothing changed here.</p>;
  const toggle = (id: number) =>
    setChosen((t) => {
      const next = new Set(t);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const mine = preview && preview.ask.entry === entry ? preview : undefined;
  const offer = worked?.key === askKey ? worked.result : undefined;
  return (
    <div className="history-deletions">
      <ul className="burst-list">
        {rows.map((b) => {
          const words = (
            <>
              <span className="history-when">{formatWhen(b.at)}</span>
              <span className="burst-words">{b.words}</span>
            </>
          );
          return (
            <li key={b.id}>
              {one ? (
                <div className="burst-row">{words}</div>
              ) : (
                <button
                  type="button"
                  className={`burst-row burst-choice${chosen.has(b.id) ? " is-chosen" : ""}`}
                  aria-pressed={chosen.has(b.id)}
                  onClick={() => toggle(b.id)}
                  disabled={busy || mine !== undefined}
                >
                  <span className="burst-mark" aria-hidden="true" />
                  <span className="burst-text">{words}</span>
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {mine ? (
        <Preview
          preview={mine}
          busy={busy}
          restoreFor={restoreFor}
          onChoose={onChoose}
          onConfirm={onConfirm}
          onCancel={onCancel}
        />
      ) : ids.length === 0 ? (
        <p className="rail-empty">Choose what to put back.</p>
      ) : !offer ? null : offer.offer === "putBack" ? (
        <button
          type="button"
          className="history-action"
          disabled={busy}
          onClick={() => onPutBack(ask)}
        >
          {ids.length > 1 ? "Put back what these deleted" : "Put back what this deleted"}
        </button>
      ) : (
        <div className="history-offer">
          {offer.why ? <p className="history-why">{offer.why}</p> : null}
          {offer.offer === "restore" && offer.restore ? restoreFor(offer.restore) : null}
        </div>
      )}
    </div>
  );
}

/** A put-back that needs a look first: each part, where it goes and why, then Put back or Cancel. */
function Preview({
  preview,
  busy,
  restoreFor,
  onChoose,
  onConfirm,
  onCancel,
}: {
  preview: { ask: Ask; result: Reversed; note?: string };
  busy: boolean;
  /** Restore the version before it, with its confirm, where nothing can be put back by parts. */
  restoreFor: (restore: NonNullable<Reversed["restore"]>) => ReactNode;
  onChoose: (ask: Ask) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { result, ask, note } = preview;
  const [copied, setCopied] = useState<number | undefined>();
  const something = result.edits.length > 0 && !result.refused;
  return (
    <section className="history-preview" aria-label="Preview what will be restored">
      {note ? <p className="history-preview-note">{note}</p> : null}
      {result.refused ? <p className="edit-notice">{result.refused}</p> : null}
      <p className="history-preview-title">{result.words}</p>
      <ol className="putback-parts">
        {result.parts.map((p, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts are known by their order
          <li key={i} className={`putback-part putback-${p.status}`}>
            <p className="diff-text">
              {p.kind === "added" ? <del>{p.text.trim()}</del> : <ins>{p.text.trim()}</ins>}
            </p>
            {p.flag === "rename" ? null : <p className="putback-why">{placeWords(p)}</p>}
            {p.flag === "duplicate" || p.flag === "similar" || p.flag === "rename" ? (
              <div className="putback-choice">
                <span>
                  {p.flag === "duplicate"
                    ? "The note has this text elsewhere."
                    : p.flag === "rename"
                      ? p.reason
                      : `A similar paragraph is ${p.under ? `under ${p.under}` : "in the note"}.`}
                </span>
                <button
                  type="button"
                  aria-pressed={p.included}
                  disabled={busy}
                  onClick={() =>
                    onChoose({
                      ...ask,
                      also: p.included
                        ? (ask.also ?? []).filter((n) => n !== i)
                        : [...(ask.also ?? []), i],
                    })
                  }
                >
                  {p.included ? "Leave it" : "Put it back here as well"}
                </button>
              </div>
            ) : null}
            {p.flag === "id" ? (
              <p className="putback-why">
                Its block id is on another block now, so it comes back without it.
              </p>
            ) : null}
            {p.status === "nowhere" ? (
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  void navigator.clipboard?.writeText(p.text).then(
                    () => setCopied(i),
                    () => {},
                  );
                }}
              >
                {copied === i ? "Copied" : "Copy"}
              </button>
            ) : null}
          </li>
        ))}
      </ol>
      {result.properties && !result.parts.some((p) => p.field) ? (
        <p className="putback-why">Its change to the properties stays as it is.</p>
      ) : null}
      {result.rough ? (
        <p className="putback-why">Much of the note changed, so no part can be placed surely.</p>
      ) : null}
      {!something && result.offer === "restore" && result.restore ? (
        <div className="history-offer">
          {result.why && !result.rough ? <p className="history-why">{result.why}</p> : null}
          {restoreFor(result.restore)}
        </div>
      ) : null}
      <div className="history-confirm">
        {something ? (
          <button type="button" disabled={busy} onClick={onConfirm}>
            Put back
          </button>
        ) : null}
        <button type="button" disabled={busy} onClick={onCancel}>
          {something ? "Cancel" : "Close"}
        </button>
      </div>
    </section>
  );
}

/** Save points listed at first, how many more each press brings, and the most the list gives. */
const FIRST_POINTS = 12;
const MORE_POINTS = 30;
const MOST_POINTS = 1000;

/**
 * The note's history: Editing now, with what was deleted in it, burst by burst; checkpoints, each
 * opening on what it did compared with the version before it; and recent saves, each readable and
 * put back whole. Putting back what was deleted brings each stretch back in its place as one change,
 * made in the editor when the note is open there, so one Cmd-Z takes it out.
 */
export function HistoryPanel({
  path,
  version,
  onRestored,
  editor,
}: {
  path: string;
  version: number;
  onRestored: () => void;
  /** The open editor, which makes a put-back itself so it never races typing. */
  editor?: () => LiveControl | undefined;
}) {
  const [versions, setVersions] = useState<Version[] | undefined>();
  /** Every recent save listed, not only the newest twelve. */
  const [allSaves, setAllSaves] = useState(false);
  const [checkpoints, setCheckpoints] = useState<CheckpointRow[]>([]);
  /** How many save points to list, for this note; another note starts again at the first few. */
  const [asking, setAsking] = useState({ path, points: FIRST_POINTS });
  const points = asking.path === path ? asking.points : FIRST_POINTS;
  /** How many are listed now: what to go back to when the earlier ones cannot be read. */
  const [listed, setListed] = useState(FIRST_POINTS);
  const list = useRef<HTMLOListElement>(null);
  /** The first row the button was asked for, while the keyboard was on it. */
  const firstNew = useRef<number | undefined>(undefined);
  /** Git history being off on this computer, in a quiet line (core's historyOffLine). */
  const [off, setOff] = useState<string | null>(null);
  const [now, setNow] = useState<Bursts | undefined>();
  const [open, setOpen] = useState<{ id: number; text: string | null } | undefined>();
  const [opened, setOpened] = useState<
    { commit: string; diff: Diff | null; bursts: Bursts | null } | undefined
  >();
  /** Only the newest look asked for is shown; an older answer arriving late is dropped. */
  const asked = useRef(0);
  /** A whole-version put-back being confirmed, and the note's hash when it was asked. */
  const [confirm, setConfirm] = useState<{ what: number | string; base: string } | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<
    { ask: Ask; result: Reversed; note?: string } | undefined
  >();
  /** The ten-second notice after a put-back, with its Undo. */
  const [notice, setNotice] = useState<{ words: string; checkpoint?: string } | undefined>();

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(undefined), 10_000);
    return () => clearTimeout(t);
  }, [notice]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refetch when the note changes
  useEffect(() => {
    let live = true;
    call<{ versions: Version[]; checkpoints: CheckpointRow[]; off?: string | null }>(
      "history list",
      {
        note: path,
        // One more than is shown says whether there are earlier ones.
        limit: Math.min(points + 1, MOST_POINTS),
        words: true,
      },
    ).then(
      (r) => {
        if (!live) return;
        setVersions(r.versions);
        setCheckpoints(r.checkpoints);
        setListed(points);
        setOff(r.off ?? null);
      },
      (e) => {
        if (!live) return;
        if (points === FIRST_POINTS || points === listed) return setVersions((v) => v ?? []);
        // What is listed stays, and the button can be pressed again.
        setAsking({ path, points: listed });
        setProblem(`Earlier versions were not read. ${message(e)}`);
      },
    );
    call<Bursts>("history bursts", { note: path, entry: "now" }).then(
      (r) => live && setNow(r),
      () => live && setNow(undefined),
    );
    return () => {
      live = false;
    };
  }, [path, version, points]);

  // The button goes once the note's first version is listed. A keyboard that was on it goes on to
  // the first row it brought, not back to the top of the page; one that has moved on is left alone.
  const morePoints = checkpoints.length > listed;
  useLayoutEffect(() => {
    const at = firstNew.current;
    if (at === undefined || listed <= at) return;
    firstNew.current = undefined;
    if (morePoints || document.activeElement !== document.body) return;
    list.current?.querySelectorAll<HTMLElement>(".checkpoint-row")[at]?.focus();
  }, [listed, morePoints]);

  // An open checkpoint's bursts follow the note, as a put-back may change what they find.
  // biome-ignore lint/correctness/useExhaustiveDependencies: when the note changes
  useEffect(() => {
    if (opened) void openCheckpoint(opened.commit, true);
  }, [version]);

  const showSave = async (id: number) => {
    if (open?.id === id) return setOpen(undefined);
    try {
      const r = await call<{ text: string | null; existed: boolean }>("history show", { id });
      setProblem(undefined);
      setOpen({ id, text: r.existed ? r.text : null });
    } catch (e) {
      setProblem(`Not opened. ${message(e)}`);
    }
  };

  /** A checkpoint opens on what it did: compared with the version just before it, not with now. */
  const openCheckpoint = async (commit: string, again = false) => {
    const ask = ++asked.current;
    try {
      const b = await call<Bursts>("history bursts", { note: path, entry: commit });
      const d = b.before
        ? (
            await call<{ diff: Diff }>("history diff", {
              note: path,
              from: b.before,
              to: commit,
            })
          ).diff
        : null;
      if (ask === asked.current) setOpened({ commit, diff: d, bursts: b });
    } catch (e) {
      if (ask !== asked.current) return;
      if (!again) setOpened({ commit, diff: null, bursts: null });
      setProblem(message(e));
    }
  };

  const done = () => {
    setConfirm(undefined);
    setOpen(undefined);
    setPreview(undefined);
    setProblem(undefined);
    onRestored();
  };

  /** The note's hash now, as saved: what a whole-version put-back is bound to. */
  const savedHash = async (): Promise<string | undefined> => {
    const ctl = editor?.();
    if (ctl) {
      if (!(await ctl.flush())) {
        setProblem("Your latest edits could not be saved, so nothing was put back.");
        return undefined;
      }
      return ctl.savedHash();
    }
    try {
      return (await call<Bursts>("history bursts", { note: path, entry: "now" })).base ?? undefined;
    } catch (e) {
      setProblem(message(e));
      return undefined;
    }
  };

  const askToPutBack = async (what: number | string) => {
    const base = await savedHash();
    if (base) setConfirm({ what, base });
  };

  const puttingBack = useRef(false);
  const putVersionBack = async (input: { id?: number; commit?: string }) => {
    // One at a time: a second click on Restore while the first is out would find the note moved by
    // the first and say it changed since (Gemini's review of Q2, 10 December 2026).
    // Kept in a ref: two quick presses come before the page is drawn busy.
    if (!confirm || puttingBack.current) return;
    puttingBack.current = true;
    setBusy(true);
    const changedSince = async () => {
      setProblem("The note changed since you confirmed. Look again, then put it back.");
      const base = await savedHash();
      setConfirm(base ? { what: confirm.what, base } : undefined);
      onRestored();
    };
    try {
      // With the note open, the editor makes it, as one change Cmd-Z takes out, worked out on the
      // version you confirmed and made only on it.
      const ctl = editor?.();
      if (ctl) {
        if (!(await ctl.flush())) {
          setProblem("Your latest edits could not be saved, so nothing was put back.");
          return;
        }
        if (ctl.savedHash() !== confirm.base) return void (await changedSince());
        const seen = ctl.seen();
        const r = await call<Revert>("history revert", { note: path, ...input, preview: true });
        if (r.refused) return setProblem(r.refused);
        if (r.edits && r.base === confirm.base) {
          if (r.edits.length > 0) {
            const made = await ctl.applyEdits(r.base, r.edits, seen);
            if (made !== "applied") return void (await changedSince());
            const saved = await ctl.saveAs(r.reason ?? "Put back an earlier version");
            if (!saved.saved) {
              setProblem(
                "The version is in the note but could not be saved yet. Your text is kept.",
              );
              return;
            }
          }
          setOpened(undefined);
          done();
          return;
        }
        if (r.base !== confirm.base) return void (await changedSince());
        // Not text: the command writes it.
      }
      // Bound to the note as it was when you confirmed: if it changed since, nothing is written.
      await call("history revert", { note: path, ...input, base: confirm.base });
      setOpened(undefined);
      done();
    } catch (e) {
      if (e instanceof CommandFailed && e.code === "conflict") await changedSince();
      else setProblem(message(e));
    } finally {
      puttingBack.current = false;
      setBusy(false);
    }
  };

  /**
   * Put back what a change deleted, or undo a put-back. With the note open in the editor, the
   * editor makes it: what is typed is saved first, the put-back is worked out on that saved
   * version, carried through anything typed since, made as one change after any composition, and
   * saved with its own words as a checkpoint of its own. Otherwise the command writes it.
   */
  const reverseIt = async (ask: Ask, approved?: Reversed): Promise<void> => {
    setBusy(true);
    setProblem(undefined);
    const input = {
      note: path,
      entry: ask.entry,
      parts: ask.parts,
      ...(ask.bursts?.length ? { bursts: ask.bursts.join(",") } : {}),
      ...(ask.also?.length ? { also: ask.also.join(",") } : {}),
    };
    try {
      const ctl = editor?.();
      if (ctl) {
        if (!(await ctl.flush())) {
          setProblem("Your latest edits could not be saved, so nothing was put back.");
          return;
        }
        // Worked out on the saved version and made only on it: when your own typing or a save comes
        // between, it is worked out again on the new save, a few times at most, and then shown
        // instead; when anything else changed the note, it is shown at once.
        let r = approved;
        // An approved preview counts from when it was worked out; one with no mark from any
        // version from elsewhere seen here at all.
        let seen = approved?.seen ?? -1;
        let made: "applied" | "moved" | "unknown" = "moved";
        for (let round = 0; round < 3 && made !== "applied"; round++) {
          if (round > 0 && !(await ctl.flush())) break;
          const base = ctl.savedHash();
          if (!r || round > 0) {
            seen = ctl.seen();
            const fresh = await call<Reversed>("history reverse", {
              ...input,
              preview: true,
              ...(base ? { base } : {}),
            });
            // An approved put-back that had to be worked out again is shown again, never made.
            if (approved && round > 0)
              return setPreview({ ask, result: { ...fresh, seen }, note: CHANGED_SINCE });
            r = { ...fresh, seen };
          }
          // An approved preview is checked again as it is made: the Private rule as it stands
          // now, and the same edits, or it is shown again (Codex review, 22 November 2026).
          if (approved && round === 0) {
            const mark = ctl.seen();
            const check = await call<Reversed>("history reverse", {
              ...input,
              preview: true,
              base: approved.base,
            });
            if (check.refused || JSON.stringify(check.edits) !== JSON.stringify(approved.edits))
              return setPreview({
                ask,
                result: { ...check, seen: mark },
                ...(check.refused ? {} : { note: CHANGED_SINCE }),
              });
          }
          if (!approved && (r.changed || !r.exact || r.refused))
            return setPreview({ ask, result: r, ...(r.changed ? { note: CHANGED_SINCE } : {}) });
          if (r.edits.length === 0) {
            setPreview(undefined);
            setProblem("There is nothing to put back.");
            return;
          }
          made = await ctl.applyEdits(r.base, r.edits, seen);
          // Changed since by something else: shown on the note as it is now, never worked out
          // again and made on its own. Only this editor's own typing and saves are carried
          // through (docs/history-plan.md 3.7; docs/history-props-plan.md, section 7).
          if (made === "unknown") break;
        }
        if (made !== "applied" || !r) {
          await ctl.flush();
          const fresh = ctl.savedHash();
          const mark = ctl.seen();
          const again = await call<Reversed>("history reverse", {
            ...input,
            preview: true,
            ...(fresh ? { base: fresh } : {}),
          });
          return setPreview({ ask, result: { ...again, seen: mark }, note: CHANGED_SINCE });
        }
        setPreview(undefined);
        const words = ask.parts === "all" ? "Removed the restored text" : r.words;
        // Saved with the reason, which never names a property's value (it can become a save
        // point's message); the words are shown.
        const saved = await ctl.saveAs(ask.parts === "all" ? words : r.reason);
        if (!saved.saved) {
          setProblem(
            "The restored text is in the note but could not be saved yet. Your text is kept.",
          );
          return;
        }
        setNotice(
          ask.parts === "all"
            ? { words }
            : { words, ...(saved.checkpoint ? { checkpoint: saved.checkpoint } : {}) },
        );
        onRestored();
        return;
      }
      const r = approved ?? (await call<Reversed>("history reverse", { ...input, preview: true }));
      if (!approved && (!r.exact || r.refused)) return setPreview({ ask, result: r });
      if (r.edits.length === 0) {
        setPreview(undefined);
        setProblem("There is nothing to put back.");
        return;
      }
      const w = await call<Reversed>("history reverse", { ...input, base: r.base, shown: r.shown });
      if (!w.written) return setPreview({ ask, result: w, note: CHANGED_SINCE });
      setPreview(undefined);
      setNotice(
        ask.parts === "all"
          ? { words: "Removed the restored text" }
          : { words: w.words, ...(w.checkpoint ? { checkpoint: w.checkpoint } : {}) },
      );
      onRestored();
    } catch (e) {
      setProblem(message(e));
    } finally {
      setBusy(false);
    }
  };

  /** A choice in the preview: worked out again, on the version the preview was made on. */
  const choose = async (ask: Ask) => {
    if (!preview) return;
    setBusy(true);
    try {
      const r = await call<Reversed>("history reverse", {
        note: path,
        entry: ask.entry,
        parts: ask.parts,
        preview: true,
        base: preview.result.base,
        ...(ask.bursts?.length ? { bursts: ask.bursts.join(",") } : {}),
        ...(ask.also?.length ? { also: ask.also.join(",") } : {}),
      });
      // Worked out on the preview's version: its mark stays.
      const seen = preview.result.seen;
      setPreview({
        ask,
        result: { ...r, ...(seen !== undefined ? { seen } : {}) },
        ...(r.changed ? { note: CHANGED_SINCE } : {}),
      });
    } catch (e) {
      setProblem(message(e));
    } finally {
      setBusy(false);
    }
  };

  /** What some bursts offer, worked out without showing a preview. */
  const offerFor = (ask: Ask) =>
    call<Reversed>("history reverse", {
      note: path,
      entry: ask.entry,
      parts: ask.parts,
      preview: true,
      // Asked while you write: a burst read a moment ago may have grown into the next since, which
      // is no error here (an error answer would be one in the console), only an offer to drop.
      skipGone: true,
      ...(ask.bursts?.length ? { bursts: ask.bursts.join(",") } : {}),
    });

  /** Restore the version before a burst: asked first, bound to the note as it was then. */
  const restoreFor = (r: { id: number } | { commit: string }) => {
    const what = "id" in r ? `restore:${r.id}` : `restore:${r.commit}`;
    return confirm?.what === what ? (
      <div className="history-confirm">
        <span>Put the note back as it was just before this? The current one is kept.</span>
        <button type="button" disabled={busy} onClick={() => void putVersionBack(r)}>
          Restore
        </button>
        <button type="button" disabled={busy} onClick={() => setConfirm(undefined)}>
          Cancel
        </button>
      </div>
    ) : (
      <button type="button" className="history-action" onClick={() => void askToPutBack(what)}>
        Restore the version before this
      </button>
    );
  };

  const deletions = (entry: string, bursts: BurstRow[]) => (
    <Deletions
      entry={entry}
      bursts={bursts}
      busy={busy}
      preview={preview}
      offerFor={offerFor}
      restoreFor={restoreFor}
      onPutBack={(ask) => void reverseIt(ask)}
      onChoose={(ask) => void choose(ask)}
      onConfirm={() => preview && void reverseIt(preview.ask, preview.result)}
      onCancel={() => setPreview(undefined)}
    />
  );

  const editingNow = now && now.bursts.length > 0 ? now : undefined;

  return (
    <section className="history">
      <h2 className="rail-title">History</h2>
      {notice ? (
        <div className="history-notice" role="status">
          <span>{notice.words}.</span>
          {notice.checkpoint ? (
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => {
                const entry = notice.checkpoint as string;
                setNotice(undefined);
                void reverseIt({ entry, parts: "all" });
              }}
            >
              Undo
            </button>
          ) : null}
        </div>
      ) : null}
      {versions === undefined ? <p className="rail-empty">Looking…</p> : null}
      {versions?.length === 0 && checkpoints.length === 0 && !editingNow ? (
        <p className="rail-empty">
          Every change to this note shows here. Open one to see it, or put back what it deleted.
        </p>
      ) : null}
      {problem ? <p className="edit-notice">{problem}</p> : null}
      {off ? <p className="rail-empty history-off">{off}</p> : null}
      {editingNow ? (
        <div className="history-now">
          <h3 className="rail-subtitle">
            Editing now
            <span className="history-since">
              {" "}
              since {when((editingNow.bursts[0] as BurstRow).at)}
            </span>
          </h3>
          {deletions("now", editingNow.bursts)}
        </div>
      ) : null}
      {editingNow && checkpoints.length > 0 ? <h3 className="rail-subtitle">Save points</h3> : null}
      <ol className="history-list" ref={list}>
        {checkpoints.slice(0, listed).map((c) => (
          <li key={c.commit} className="history-item">
            <button
              type="button"
              className="checkpoint-row"
              aria-expanded={opened?.commit === c.commit}
              onClick={() => {
                if (opened?.commit === c.commit) {
                  asked.current++;
                  setOpened(undefined);
                } else void openCheckpoint(c.commit);
              }}
            >
              <span className="history-when">{when(c.at)}</span>
              <span className="history-what">
                {pointSaid(c, path)}
                {by(c.author)}
              </span>
            </button>
            {opened?.commit === c.commit && opened.bursts ? (
              <div className="history-version">
                {opened.bursts.first ? (
                  <p className="rail-empty">This is how the note started.</p>
                ) : !opened.diff?.changed ? (
                  <p className="rail-empty">This changed nothing you can see.</p>
                ) : (
                  <>
                    <p className="rail-empty">What this did:</p>
                    {opened.diff.properties.map((p) => (
                      <p key={p.field} className="diff-property">
                        {p.field}:{" "}
                        {p.change === "changed"
                          ? `${show(p.old)} → ${show(p.new)}`
                          : `${p.change === "added" ? "added" : "removed"} ${p.values.map(show).join(", ")}`}
                      </p>
                    ))}
                    {opened.diff.blocks.map((b, i) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: a change is known by its place
                      <div key={i} className={`diff-change diff-${b.type}`}>
                        <span className="diff-label">{LABEL[b.type]}</span>
                        <ChangeView change={b} />
                      </div>
                    ))}
                    {deletions(c.commit, opened.bursts.bursts)}
                  </>
                )}
                {confirm?.what === c.commit ? (
                  <div className="history-confirm">
                    <span>Put the whole note back as it was then? The current one is kept.</span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void putVersionBack({ commit: c.commit })}
                    >
                      Put it back
                    </button>
                    <button type="button" disabled={busy} onClick={() => setConfirm(undefined)}>
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => void askToPutBack(c.commit)}
                  >
                    Put the whole note back as it was then
                  </button>
                )}
              </div>
            ) : null}
          </li>
        ))}
      </ol>
      {morePoints ? (
        <button
          type="button"
          className="history-more"
          onClick={(e) => {
            firstNew.current = document.activeElement === e.currentTarget ? listed : undefined;
            setProblem(undefined);
            setAsking({ path, points: listed + MORE_POINTS });
          }}
        >
          Show earlier versions
        </button>
      ) : null}
      {versions && versions.length > 0 ? <h3 className="rail-subtitle">Recent saves</h3> : null}
      <ol className="history-list">
        {(versions ?? []).slice(0, allSaves ? undefined : 12).map((v) => (
          <li key={v.id} className="history-item">
            <button type="button" className="history-row" onClick={() => void showSave(v.id)}>
              <span className="history-when">{when(v.at)}</span>
              <span className="history-what">
                {inDay(path, saveSaid(v))}
                {by(v.author)}
              </span>
            </button>
            {open?.id === v.id ? (
              <div className="history-version">
                {open.text === null ? (
                  <p className="rail-empty">The note did not exist yet, or is not text.</p>
                ) : (
                  <pre className="history-text">{open.text}</pre>
                )}
                {v.hash === null ? null : confirm?.what === v.id ? (
                  <div className="history-confirm">
                    <span>Put this version back? The current one is kept in history.</span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void putVersionBack({ id: v.id })}
                    >
                      Put it back
                    </button>
                    <button type="button" disabled={busy} onClick={() => setConfirm(undefined)}>
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => void askToPutBack(v.id)}
                  >
                    Put this version back
                  </button>
                )}
              </div>
            ) : null}
          </li>
        ))}
      </ol>
      {versions && versions.length > 12 && !allSaves ? (
        <button type="button" className="history-more" onClick={() => setAllSaves(true)}>
          Show {versions.length - 12} earlier {versions.length - 12 === 1 ? "save" : "saves"}
        </button>
      ) : null}
    </section>
  );
}

/** The faint smiley of Add icon. */
function SmileIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M8.5 14.5c.9 1.2 2.1 1.8 3.5 1.8s2.6-.6 3.5-1.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <circle cx="9.2" cy="10" r="1.1" fill="currentColor" />
      <circle cx="14.8" cy="10" r="1.1" fill="currentColor" />
    </svg>
  );
}
