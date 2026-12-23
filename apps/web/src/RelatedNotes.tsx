// Related, under Backlinks in the Note's side rail (docs/related-notes-plan.md, sections 1 and 2):
// up to five notes close in meaning that this one does not link to, each with its passage closest
// to this note. Every state says what it is and what to do (rule 12). While the user writes, the list
// stays as it is and refreshes only after 30 seconds without a change; a refresh keeps the notes
// already shown in their places and adds new ones below; and it waits while the pointer or the
// focus is in it.
// Nothing moves (rule 15; 11 December 2026: Related above the cards it was under): the cards
// below are its children. On opening a note they wait up to 150 ms for its answer; a later answer
// finds the room of its first rows held for it; and while the pointer or the focus is in them, Related keeps
// its height, whatever comes.
import {
  type MouseEvent,
  type MutableRefObject,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { call, pieceKnown } from "./api.ts";
import { Breakable } from "./breakable.tsx";
import { RowIcon } from "./RowIcon.tsx";
import { dayName, noteHref, notePageHref } from "./route.ts";
import { usePiece } from "./usePiece.ts";

interface Item {
  path: string;
  title: string;
  icon?: string | null;
  line: number;
  preview: string;
}
interface List {
  state: "ready" | "thin" | "unread" | "daily" | "no model";
  related: Item[];
}
interface Status {
  model: "here" | "missing" | "getting" | "damaged";
  got: number;
  size: number;
  elsewhere: boolean;
  failed?: string;
  reading: boolean;
  read: number;
  total: number;
  stopped: boolean;
  notes: number;
  /** Related waits for search by meaning to read the notes: nothing to get. */
  waitsForMeaning?: boolean;
}

/** A change to the vault refreshes the list only after this long without another. */
const QUIET_MS = 30_000;
/** While the file comes or the vault is read, how often the status is asked. */
const POLL_MS = 2000;
/** While search by meaning reads (hours on a large vault), how often the status is asked. */
const WAIT_POLL_MS = 10_000;
/** The cards below wait this long for the first answer, then are shown under the room held for it. */
const SETTLE_MS = 150;
/** Rows shown at first, beside the note and in the drawer (12 December 2026); the rest one press away. */
const FIRST_ROWS = 3;
const NOT_NOW = "pompom.related.not-now";
const MB = (n: number) => Math.round(n / 1_000_000);

const notNow = () => {
  try {
    return localStorage.getItem(NOT_NOW) === "1";
  } catch {
    return false;
  }
};

/** The list as shown, with the new one's notes: those still there keep their places, new go last. */
function merge(shown: Item[], fresh: Item[]): Item[] {
  const now = new Map(fresh.map((i) => [i.path, i]));
  const kept = shown.filter((i) => now.has(i.path)).map((i) => now.get(i.path) as Item);
  const added = fresh.filter((i) => !shown.some((s) => s.path === i.path));
  return [...kept, ...added].slice(0, 5);
}

export function RelatedNotes({
  path,
  version,
  moving,
  stop,
  children,
}: {
  /** The rail's cards below Related. */
  children: ReactNode;
  path: string;
  version: number;
  /** True while a rename or move of this note runs: the note is leaving its path. */
  moving?: () => boolean;
  /**
   * Set here: what the page calls as a rename or move begins (`stop`, dropping a list still on its
   * way) and as it ends, done or refused (`resume`, asking again for what was dropped or skipped).
   */
  stop?: MutableRefObject<{ stop: () => void; resume: () => void } | undefined>;
}) {
  const on = usePiece("related-notes");
  const [list, setList] = useState<List | undefined>();
  const [status, setStatus] = useState<Status | undefined>();
  const [hidden, setHidden] = useState(notNow);
  const [problem, setProblem] = useState<string | undefined>();
  // The note whose first answer came, or whose wait ran out: its cards below are shown.
  const [answered, setAnswered] = useState<string | undefined>();
  const [late, setLate] = useState<string | undefined>();
  // Every row, asked for with "2 more".
  const [all, setAll] = useState(false);
  const room = useRef<HTMLDivElement>(null);
  // Whether the pointer is in Related, or in the cards below. The focus is read from the page: a
  // button that goes as it is pressed takes the focus with it, and no blur is told.
  const pointer = useRef({ here: false, below: false });
  const belowCards = useRef<HTMLDivElement>(null);
  const belowHeld = () =>
    pointer.current.below || !!belowCards.current?.contains(document.activeElement);
  const held = () => pointer.current.here || !!room.current?.contains(document.activeElement);
  /** Related's height is kept, for the cards below. */
  const frozen = useRef(false);
  /** `keep`, below, as the last render has it: for timers and answers that outlive theirs. */
  const keeps = useRef(() => {});
  const waiting = useRef(false);
  const shown = useRef<Item[]>([]);
  const day = dayName(path) !== undefined;
  // Always the note's path now: a wait begun before a move or rename asks for where it went.
  const at = useRef(path);
  at.current = path;
  // The list on its way, dropped when the note moves or another opens: a list asked for at a path
  // the note has left would be answered "not found" (Stream C's Windows report, 11 November 2026).
  const asking = useRef<AbortController | undefined>(undefined);
  const drop = () => {
    asking.current?.abort();
    asking.current = undefined;
  };
  // A list dropped or not asked while the note moved, asked once the move is over.
  const owed = useRef(false);

  /** `fresh`: a note just opened. `now`: pressed for here, so the pointer is in it. */
  const ask = (fresh: boolean, now = false) => {
    if (!fresh && !now && (held() || belowHeld())) {
      waiting.current = true;
      return;
    }
    // While the note moves, nothing: the page opens it at its new path, which asks afresh.
    if (moving?.()) {
      owed.current = true;
      return;
    }
    owed.current = false;
    waiting.current = false;
    drop();
    const ctl = new AbortController();
    asking.current = ctl;
    const listed = call<List>("related", { note: at.current }, ctl.signal).then(
      (l) => {
        if (asking.current === ctl) asking.current = undefined;
        if (ctl.signal.aborted) return;
        // The pointer went below while it came: asked again once it has left.
        if (!fresh && !now && belowHeld()) {
          waiting.current = true;
          return;
        }
        // The height let go first, if the focus left the cards below with no word of it.
        keeps.current();
        const related = fresh ? l.related : merge(shown.current, l.related);
        shown.current = related;
        setList({ ...l, related });
      },
      () => {
        if (asking.current === ctl) asking.current = undefined;
        if (!ctl.signal.aborted) setList(undefined);
      },
    );
    const told = call<Status>("related status", {}).then(
      (s) => {
        // As the list: what came while the pointer or the focus is below waits for it to leave.
        if (ctl.signal.aborted) return;
        if (!fresh && !now && belowHeld()) waiting.current = true;
        else setStatus(s);
      },
      () => {},
    );
    if (fresh)
      void Promise.all([listed, told]).then(() => {
        if (!ctl.signal.aborted) setAnswered(path);
      });
  };

  // The page's handles for a rename or move, kept current each render and let go on leaving.
  useEffect(() => {
    if (!stop) return;
    stop.current = {
      stop: () => {
        if (asking.current) owed.current = true;
        drop();
      },
      resume: () => {
        if (owed.current && on && !day) ask(shown.current.length === 0);
      },
    };
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: let go once, on leaving
  useEffect(
    () => () => {
      if (stop) stop.current = undefined;
    },
    [],
  );

  // On open: after the note is drawn, a fresh list.
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again for each note
  useEffect(() => {
    shown.current = [];
    setList(undefined);
    setAnswered(undefined);
    setAll(false);
    if (!on || day) return;
    const t = setTimeout(() => ask(true), 50);
    return () => {
      clearTimeout(t);
      drop();
    };
  }, [on, path]);

  // Another note: the wait starts again.
  useEffect(() => {
    setLate(undefined);
    const t = setTimeout(() => setLate(path), SETTLE_MS);
    return () => clearTimeout(t);
  }, [path]);

  // After a change: once the vault has been quiet for 30 seconds.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change restarts the wait
  useEffect(() => {
    if (!on || day || version === 0) return;
    const t = setTimeout(() => ask(false), QUIET_MS);
    return () => clearTimeout(t);
    // A new path starts the wait again too: its own list is asked for as it opens.
  }, [version, path]);

  // While the file comes or the vault is read: its progress, and the list as it fills.
  const busy = status?.model === "getting" || status?.reading;
  // Waiting for search by meaning, or this note not read yet while nothing reads in sight (search's
  // worker reads it): asked again now and then, so the list comes without opening the note again.
  const waits = !busy && (!!status?.waitsForMeaning || list?.state === "unread");
  // biome-ignore lint/correctness/useExhaustiveDependencies: polls while busy
  useEffect(() => {
    if (!on || day || !(busy || waits)) return;
    const t = setInterval(
      () => {
        keeps.current();
        if (belowHeld()) {
          waiting.current = true;
          return;
        }
        void call<Status>("related status", {}).then(
          (s) => {
            if (belowHeld()) {
              waiting.current = true;
              return;
            }
            setStatus(s);
            if (!s.reading && s.model !== "getting" && !s.waitsForMeaning) ask(false);
          },
          () => {},
        );
      },
      busy ? POLL_MS : WAIT_POLL_MS,
    );
    return () => clearInterval(t);
  }, [busy, waits, on, path]);

  const wanted = on && !day;
  // Off, or a day's note: known at once, and the cards below never wait.
  const known = day || (pieceKnown("related-notes") !== undefined && !on);
  const settled = known || answered === path || late === path;
  const model = status?.model;
  // Put away with Not now: no card, whatever is below.
  const put =
    hidden &&
    model !== "damaged" &&
    model !== "getting" &&
    (model === "missing" || list?.state === "no model");
  /**
   * Keeps Related's height, as the least it takes, while the cards below are in use, and lets it go
   * once they are not, or once there is no card here. Never a fixed height: what someone asked for
   * here may be taller, and is seen whole.
   */
  const keep = () => {
    const is = settled && wanted && !put && belowHeld();
    if (is !== frozen.current && room.current) {
      frozen.current = is;
      room.current.style.minHeight = is ? `${room.current.getBoundingClientRect().height}px` : "";
    }
    if (settled && wanted && waiting.current && !is && !held()) ask(false);
  };
  const pointed = (what: Partial<typeof pointer.current>) => {
    Object.assign(pointer.current, what);
    keep();
  };
  // The focus anywhere on the page: it may leave with no blur told here. Nor is one told when the
  // button that has it goes: what goes from the cards below is watched for.
  keeps.current = keep;
  useEffect(() => {
    const moved = () => keeps.current();
    document.addEventListener("focusin", moved);
    const gone = new MutationObserver(() => {
      if (frozen.current || waiting.current) keeps.current();
    });
    if (belowCards.current) gone.observe(belowCards.current, { childList: true, subtree: true });
    return () => {
      document.removeEventListener("focusin", moved);
      gone.disconnect();
    };
  }, []);
  // For each note once its cards show, before they are painted.
  // biome-ignore lint/correctness/useExhaustiveDependencies: as the cards come or go
  useLayoutEffect(() => keep(), [settled, path, wanted, put]);
  // "2 more" goes as it is pressed: the focus moves on to the first note it showed.
  useLayoutEffect(() => {
    if (all)
      room.current
        ?.querySelectorAll<HTMLElement>(".related")
        [FIRST_ROWS]?.focus({ preventScroll: true });
  }, [all]);
  const act = (name: string, input: Record<string, unknown>) => {
    setProblem(undefined);
    void call(name, input).then(
      () => ask(false, true),
      (e: Error) => setProblem(e.message),
    );
  };
  const peek = (e: MouseEvent, to: string) => {
    if (!e.shiftKey) return;
    e.preventDefault();
    location.hash = `${notePageHref(path)}?peek=${encodeURIComponent(to)}`;
  };

  let body: ReactNode;
  // Still on its way, its room held.
  let coming = false;
  if (model === "getting")
    body = (
      <div className="related-state">
        <p className="rail-empty">
          {status?.elsewhere ? "Getting the file in the terminal…" : "Getting the file…"}{" "}
          {MB(status?.got ?? 0)} of {MB(status?.size ?? 0)} MB
        </p>
        <div
          className="related-bar"
          role="progressbar"
          aria-valuenow={status?.got}
          aria-valuemax={status?.size}
        >
          <i style={{ width: `${(100 * (status?.got ?? 0)) / Math.max(1, status?.size ?? 1)}%` }} />
        </div>
        {status?.elsewhere ? null : (
          <button
            type="button"
            className="related-button"
            onClick={() => act("related get", { stop: true })}
          >
            Stop
          </button>
        )}
      </div>
    );
  else if (model === "damaged" || model === "missing" || list?.state === "no model") {
    body = (
      <div className="related-state">
        <p className="rail-empty">
          {model === "damaged"
            ? "The file for related notes is damaged. Get it again (135 MB)."
            : status?.failed
              ? `Couldn't get the file: ${status.failed}.`
              : "Find notes close in meaning to this one, in English and Chinese. Pompom needs a 135 MB file for this, once; nothing from your notes leaves this computer."}
        </p>
        <div className="related-actions">
          <button type="button" className="related-button" onClick={() => act("related get", {})}>
            {status?.failed ? "Try again" : "Get it"}
          </button>
          {model === "damaged" || status?.failed ? null : (
            <button
              type="button"
              className="related-button quiet"
              onClick={() => {
                try {
                  localStorage.setItem(NOT_NOW, "1");
                } catch {
                  // Not kept: it shows again next time.
                }
                setHidden(true);
              }}
            >
              Not now
            </button>
          )}
        </div>
      </div>
    );
  } else if (status?.waitsForMeaning && list && list.state !== "ready")
    body = (
      <p className="rail-empty related-waits">
        Related notes come once search by meaning has read your notes.
      </p>
    );
  else if (status?.stopped)
    body = (
      <div className="related-state">
        <p className="rail-empty">Related notes stopped reading. Your notes are fine.</p>
        <button type="button" className="related-button" onClick={() => act("related retry", {})}>
          Try again
        </button>
      </div>
    );
  else if (list?.state === "thin" && (status?.notes ?? 0) < 30 && !status?.reading)
    body = <p className="rail-empty">Related notes show once there are a few dozen notes.</p>;
  else if (list?.state === "unread" || list?.state === "thin")
    body = (
      <p className="rail-empty">
        {status?.reading
          ? `Reading your notes: ${status.read} of ${status.total}.`
          : "Reading your notes…"}
      </p>
    );
  else if (list?.state === "ready" && list.related.length === 0)
    body = <p className="rail-empty">No notes close to this one yet.</p>;
  else if (list?.state === "ready")
    body = (
      <>
        {(all ? list.related : list.related.slice(0, FIRST_ROWS)).map((r) => (
          <a
            className="backlink related"
            key={r.path}
            href={noteHref(r.path, r.line > 0 ? `L${r.line}` : undefined)}
            onClick={(e) => peek(e, r.path)}
          >
            <span className="backlink-title" title={dayName(r.path) ?? r.title}>
              <RowIcon icon={r.icon} />
              <Breakable text={dayName(r.path) ?? r.title} />
            </span>
            <span className="backlink-text">{r.preview}</span>
          </a>
        ))}
        {!all && list.related.length > FIRST_ROWS ? (
          <button
            type="button"
            className="related-button related-more"
            onClick={() => setAll(true)}
          >
            {list.related.length - FIRST_ROWS} more
          </button>
        ) : null}
        {status?.reading ? (
          <p className="rail-empty">
            Reading your notes: {status.read} of {status.total}
          </p>
        ) : null}
      </>
    );
  else {
    body = <p className="rail-empty">Looking…</p>;
    coming = answered !== path;
  }

  const section = (
    <section
      className={`related-notes${coming ? " coming" : ""}${status?.reading ? " reading" : ""}`}
      aria-labelledby="related-notes-title"
    >
      <h2 className="rail-title" id="related-notes-title">
        Related
      </h2>
      {body}
      {problem ? <p className="rail-empty">{problem}</p> : null}
    </section>
  );
  return (
    <>
      {/* The place, not the card: a card that goes under the pointer tells of no leaving. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: only told where the pointer and the focus are; nothing here is pressed */}
      <div
        className="related-room"
        ref={room}
        data-waits={settled ? undefined : ""}
        onPointerEnter={() => pointed({ here: true })}
        onPointerLeave={() => pointed({ here: false })}
        onBlur={() => setTimeout(() => keeps.current())}
      >
        {wanted && !put ? section : null}
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: only told where the pointer and the focus are; nothing here is pressed */}
      <div
        className="rail-below"
        ref={belowCards}
        data-waits={settled ? undefined : ""}
        onPointerEnter={() => pointed({ below: true })}
        onPointerLeave={() => pointed({ below: false })}
        // The focus is still here as a blur is told: looked at once it has moved.
        onBlur={() => setTimeout(() => keeps.current())}
      >
        {children}
      </div>
    </>
  );
}
