// The trash: what was deleted, newest first, each with a way back. A panel over the page, opened
// from the top bar, not a screen of its own. Deleted notes are kept for 30 days.
import { useEffect, useRef, useState } from "react";
import { CommandFailed, call } from "./api.ts";
import { countMark } from "./countSource.ts";
import { Bin } from "./icons.tsx";
import { focusFree } from "./live/trashCard.ts";
import { Opening } from "./Opening.tsx";
import { leaveTo, noteHref } from "./route.ts";

interface Deletion {
  id: string;
  path: string;
  deletedAt: number;
  private: boolean;
  /** A folder trashed whole, or several notes removed in one action: one row each. */
  folder?: boolean;
  picked?: boolean;
  files?: number;
  notes?: number;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What a row is called: the note, the folder with its count, or the notes removed together. */
const nameOf = (d: Deletion) =>
  d.picked
    ? `${d.files === d.notes ? plural(d.notes ?? 0, "note") : plural(d.files ?? 0, "file")}, removed together`
    : d.folder
      ? `${d.path}, folder, ${plural(d.notes ?? 0, "note")}`
      : d.path.replace(/\.md$/, "");

/** Keep nameOf as the one source of wording; only its numeric part gets a marker. */
function markedName(d: Deletion) {
  const name = nameOf(d);
  if (!d.picked && !d.folder) return name;
  const at = d.picked ? 0 : `${d.path}, folder, `.length;
  const end = at + (name.slice(at).match(/^\d+/)?.[0].length ?? 0);
  const mark = d.picked ? countMark("trashed-group") : countMark("trashed-folder");
  // The name remains one flex item, above the Deleted line in .trash-path.
  return (
    <span>
      {name.slice(0, at)}
      <span {...mark}>{name.slice(at, end)}</span>
      {name.slice(end)}
    </span>
  );
}

const when = (ms: number) =>
  new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(ms));

export function TrashPanel({ version }: { version: number }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Deletion[] | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  // The list's own trouble, apart from a put-back's: a list read that works clears it, and only it
  // (an outside review, 8 December 2026: rows showed beside an old connection error).
  const [listProblem, setListProblem] = useState<string | undefined>();
  const [ask, setAsk] = useState<{ d: Deletion; message: string; token: string } | undefined>();
  /** The deletion a link's card asked to look at (trash plan 4.6): shown marked, in view. */
  const [at, setAt] = useState<string | undefined>();
  const panel = useRef<HTMLDivElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: read again whenever the vault changes
  useEffect(() => {
    if (!open) return;
    // Only the latest read speaks: an older reply arriving last never replaces newer rows.
    let latest = true;
    call<{ deletions: Deletion[] }>("trash list", {}).then(
      (r) => {
        if (!latest) return;
        setItems(r.deletions);
        setListProblem(undefined);
      },
      (e: Error) => {
        if (latest) setListProblem(e.message);
      },
    );
    return () => {
      latest = false;
    };
  }, [open, version]);

  // The Trash row in the Files panel opens it, and a link's card at the deletion it names.
  useEffect(() => {
    const show = (e: Event) => {
      setAt((e as CustomEvent<{ id?: string } | null>).detail?.id);
      setOpen(true);
    };
    window.addEventListener("pompom-open-trash", show);
    return () => window.removeEventListener("pompom-open-trash", show);
  }, []);

  useEffect(() => {
    if (!open) {
      setAt(undefined);
      scrolled.current = undefined;
      return;
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const away = (e: MouseEvent) => {
      if (!(e.target as Element).closest(".trash-panel, .trash-button")) setOpen(false);
    };
    window.addEventListener("keydown", key);
    window.addEventListener("mousedown", away);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("mousedown", away);
    };
  }, [open]);

  // The asked row brought into view once, when the list first holds it; never again on a redraw.
  const scrolled = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!open || !at || scrolled.current === at || !items?.some((d) => d.id === at)) return;
    scrolled.current = at;
    const row = panel.current?.querySelector("li.is-asked");
    row?.scrollIntoView({ block: "nearest" });
    // The asked row's Put back takes the focus, so the keys go on from the card (Stream E's recheck),
    // only while nothing else has it: the focus never jumps from where the user went (rule 15).
    if (focusFree(document.activeElement, document.body))
      row?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  }, [open, at, items]);

  const putBack = async (d: Deletion, token?: string) => {
    setProblem(undefined);
    setAsk(undefined);
    try {
      const r = await call<{ path: string }>("trash restore", {
        id: d.id,
        ...(token !== undefined ? { privacy: "accept", confirm: token } : {}),
      });
      setItems((list) => list?.filter((x) => x.id !== d.id));
      if (r.path.endsWith(".md")) {
        setOpen(false);
        // Put back, then opened by Pompom: in place (docs/stale-page-plan.md, 3).
        void leaveTo(noteHref(r.path), { inPlace: true });
      }
    } catch (e) {
      // Putting private notes back where today's settings make them public is asked about first.
      if (e instanceof CommandFailed && e.code === "privacy_change")
        return setAsk({ d, message: e.message, token: e.data.token ?? "" });
      setProblem(`${nameOf(d)} was not put back: ${(e as Error).message}`);
    }
  };

  return (
    <>
      <button
        type="button"
        className="trash-button"
        aria-expanded={open}
        aria-label="Trash"
        title="Trash"
        onClick={() => setOpen((o) => !o)}
      >
        <Bin />
        <span className="trash-word">Trash</span>
      </button>
      {open ? (
        <div className="trash-panel" ref={panel} role="dialog" aria-label="Trash">
          <h2>Trash</h2>
          <p className="trash-note">
            Removed notes stay here for 30 days, and in history after that.
          </p>
          {listProblem ? <p className="edit-notice">{listProblem}</p> : null}
          {problem ? <p className="edit-notice">{problem}</p> : null}
          {ask ? (
            <p className="edit-notice" role="status">
              {ask.message}{" "}
              <button type="button" onClick={() => void putBack(ask.d, ask.token)}>
                Put back, and it is no longer private
              </button>
            </p>
          ) : null}
          {items === undefined ? (
            <Opening className="trash-note" />
          ) : items.length === 0 ? (
            <p className="trash-empty">The trash is empty.</p>
          ) : (
            <ul className="trash-list">
              {items.map((d) => (
                <li key={d.id} className={d.id === at ? "is-asked" : undefined}>
                  <span className="trash-path">
                    {markedName(d)}
                    <span className="trash-when">Deleted {when(d.deletedAt)}</span>
                  </span>
                  <button type="button" onClick={() => void putBack(d)}>
                    Put back
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </>
  );
}
