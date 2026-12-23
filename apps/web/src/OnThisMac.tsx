// On this Mac in the command bar (docs/markdown-reader-plan.md, "Finding and choosing files from
// Pompom", 1): Markdown files and folders elsewhere in the home folder whose names match, found by
// Spotlight through the server, below the vault's own results. The page is given ids, names and
// shortened folders only; choosing a row asks the server, which opens it inside a grant already
// made or shows macOS's own open panel at it. Nothing typed here is kept.
import { useCallback, useEffect, useRef, useState } from "react";
import { call } from "./api.ts";
import { choosePanel } from "./openPanel.ts";

/** One row as the server gives it. */
export interface FoundRow {
  id: string;
  name: string;
  folder: boolean;
  where: string;
}

/** What a find answered, for the words it was asked with. */
export interface FoundAnswer {
  for: string;
  rows: FoundRow[];
  more: boolean;
  spotlight: "ok" | "off" | "slow";
  /** Documents, Desktop and Downloads, those Spotlight leaves out (macOS has not allowed them). */
  leftOut?: string[];
  /** Whether macOS was asked already: then the button opens System Settings. */
  asked?: boolean;
  /** macOS's question from an earlier press is still open, past the press's time. */
  waiting?: boolean;
  /** When it arrived, ms: its rows go 25 seconds later, also while it is asked again. */
  at?: number;
}

/** The wait after the last key before Spotlight is asked. */
export const FIND_DEBOUNCE_MS = 150;
/** Rows go a little before their ids do on the server (30 seconds), so none is chosen dead. */
export const ROWS_SHOWN_MS = 25_000;

/** Whether the page runs on a Mac, where Spotlight can be asked. */
export const onAMac = (platform = typeof navigator !== "undefined" ? navigator.platform : "") =>
  /Mac/.test(platform);

/**
 * The answer for `words`, asked 150 ms after the last key and only once `asking` (a key typed in
 * this opening of the bar). An older answer arriving late is dropped; the server stops its search.
 */
export function useOnThisMac(
  words: string,
  asking: boolean,
): { answer: FoundAnswer | undefined; again: () => void } {
  const [answer, setAnswer] = useState<FoundAnswer>();
  /** Goes up to ask again for the same words (after the guarded folders' button). */
  const [round, setRound] = useState(0);
  const again = useCallback(() => setRound((n) => n + 1), []);
  const ticket = useRef(0);
  const lastRound = useRef(0);
  const shown = useRef<FoundAnswer | undefined>(undefined);
  shown.current = answer;
  useEffect(() => {
    const mine = ++ticket.current;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    // Every new text starts with no rows: an answer for words typed earlier never comes back,
    // past its ids' lifetime (Codex review). Asking again for the same words (a new round) keeps
    // what shows until the new answer replaces it, so nothing blinks, and still within its time.
    const kept = round !== lastRound.current ? shown.current : undefined;
    lastRound.current = round;
    if (kept?.at === undefined) setAnswer(undefined);
    else
      expiry = setTimeout(
        () => {
          if (mine === ticket.current) setAnswer(undefined);
        },
        Math.max(0, ROWS_SHOWN_MS - (Date.now() - kept.at)),
      );
    const q = words.trim();
    if (!asking || q === "" || q.length > 200) {
      setAnswer(undefined);
      return;
    }
    const t = setTimeout(() => {
      call<Omit<FoundAnswer, "for"> & { stale?: boolean }>("opened find", { words: q }).then(
        (r) => {
          if (mine !== ticket.current) return;
          // Another tab's find took this one's place: what was kept for a new round goes too.
          if (r.stale) return setAnswer(undefined);
          clearTimeout(expiry);
          setAnswer({
            at: Date.now(),
            for: words,
            rows: r.rows,
            more: r.more,
            spotlight: r.spotlight,
            ...(r.leftOut?.length
              ? { leftOut: r.leftOut, asked: r.asked ?? false, waiting: r.waiting ?? false }
              : {}),
          });
          expiry = setTimeout(() => {
            if (mine === ticket.current) setAnswer(undefined);
          }, ROWS_SHOWN_MS);
        },
        // Refused (too many finds, switched off) or failed: the section shows nothing.
        () => {
          if (mine === ticket.current) setAnswer(undefined);
        },
      );
    }, FIND_DEBOUNCE_MS);
    return () => {
      clearTimeout(t);
      clearTimeout(expiry);
    };
  }, [words, asking, round]);
  // Rows for other words never show, even for the moment before the next answer.
  return { answer: answer?.for === words ? answer : undefined, again };
}

/** Folders named as the line says them: "Documents, Desktop and Downloads". */
export function folderList(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * The one line when Spotlight leaves out Documents, Desktop or Downloads, with its button: the
 * first press makes macOS ask about each folder in Pompom's name; once macOS has asked, it never
 * asks again, so the button opens System Settings, where the answers are kept.
 */
/** The Allow press under way, for the whole page, until its answer is back. */
let allowing: Promise<void> | undefined;
/** Why the last press was refused, until the next answer after it. */
let lastRefusal: string | undefined;

export function LeftOutLine({
  leftOut,
  asked,
  answeredAt,
  macAsking = false,
  onDone,
}: {
  leftOut: string[];
  asked: boolean;
  /** The server says macOS's question from an earlier press is still open (Codex recheck). */
  macAsking?: boolean;
  /** When the answer showing arrived: the button waits until a newer one replaces it. */
  answeredAt: number | undefined;
  /** Ask Spotlight again once macOS has its answer. */
  onDone: () => void;
}) {
  // A press still waiting on macOS is the page's, not this line's: a line shown again for new words
  // or a reopened bar keeps waiting with it (Codex review).
  const [waiting, setWaiting] = useState(allowing !== undefined);
  const [refused, setRefused] = useState<string | undefined>(lastRefusal);
  // The button keeps waiting until the answer asked for after the press arrives, so the old words
  // never flash back in between (Claude review); a refusal stays until then too.
  const mountedAt = useRef(answeredAt);
  useEffect(() => {
    // The answer this line mounted with changes nothing; each later one ends a refusal.
    if (answeredAt === mountedAt.current) return;
    mountedAt.current = undefined;
    if (allowing === undefined) setWaiting(false);
    lastRefusal = undefined;
    setRefused(undefined);
  }, [answeredAt]);
  useEffect(() => {
    let mounted = true;
    void allowing?.finally(() => {
      if (!mounted) return;
      setWaiting(false);
      setRefused(lastRefusal);
    });
    return () => {
      mounted = false;
    };
  }, []);
  const allow = () => {
    if (waiting || allowing) return;
    setWaiting(true);
    setRefused(undefined);
    lastRefusal = undefined;
    const press = call("opened allow-folders", {}).then(
      () => onDone(),
      // Refused (too many windows) or failed: said in the line, and Spotlight is not asked again;
      // kept for the page, so a line shown again meanwhile says it too (Codex recheck).
      (e: unknown) => {
        lastRefusal =
          e instanceof Error && e.message ? e.message : "macOS was not asked. Try again.";
        setWaiting(false);
        setRefused(lastRefusal);
      },
    );
    allowing = press.finally(() => {
      allowing = undefined;
    });
  };
  const them = leftOut.length === 1 ? "it" : "them";
  return (
    <p className="bar-mac-note bar-mac-left">
      <span>
        {refused ??
          `${folderList(leftOut)} ${leftOut.length === 1 ? "is" : "are"} not searched until macOS lets Pompom read ${them}.`}
      </span>
      <button
        type="button"
        className="bar-mac-allow"
        onClick={allow}
        disabled={waiting || macAsking}
        title={
          asked
            ? `Opens System Settings at Files and Folders, where you can turn ${them} on for Pompom`
            : "macOS asks you about each folder"
        }
      >
        {waiting || macAsking ? "Waiting for macOS…" : asked ? "Allow in System Settings" : "Allow"}
      </button>
    </p>
  );
}

/**
 * The section: last in the bar, so arriving rows grow it downwards and nothing above moves; it
 * never takes the highlight by itself, so Return keeps acting on the row already chosen. The
 * arrows reach its rows from the bar's last row (`active`).
 */
export function OnThisMacSection({
  answer,
  active,
  onPoint = () => {},
  onChoose,
  onAgain = () => {},
}: {
  answer: FoundAnswer | undefined;
  /** The row the arrows are on, if they are in this section. */
  active?: number;
  /** The pointer moved over a row: the arrows' place moves there, as it does for the bar's rows. */
  onPoint?: (i: number) => void;
  /** The bar closes before the panel shows. */
  onChoose: () => void;
  /** Ask again for the same words, once macOS has answered about the guarded folders. */
  onAgain?: () => void;
}) {
  if (!answer) return null;
  const { rows, more, spotlight } = answer;
  const leftOut = spotlight === "ok" ? (answer.leftOut ?? []) : [];
  // With nothing found, the line still shows until macOS has been asked once: the file may well be
  // in a folder left out. After that it shows only beside rows, so a refusal is not repeated at
  // every search.
  const lineAlone = leftOut.length > 0 && !answer.asked;
  // Rows all left out of 300 matches still say to type more (Codex review).
  if (spotlight === "ok" && rows.length === 0 && !more && !lineAlone) return null;
  const choose = (row: FoundRow, folder = false) => {
    onChoose();
    void choosePanel({ found: row.id, ...(folder ? { foundFolder: true } : {}) });
  };
  return (
    <section className="bar-mac" aria-label="On this Mac">
      <p className="bar-section">On this Mac</p>
      {spotlight !== "ok" ? <p className="bar-mac-note">Spotlight did not answer.</p> : null}
      {rows.map((row, i) => (
        <div key={row.id} className={`bar-mac-row${i === active ? " active" : ""}`}>
          <button
            type="button"
            className="bar-mac-open"
            aria-current={i === active ? "true" : undefined}
            onMouseMove={() => onPoint(i)}
            onClick={() => choose(row)}
            title={row.folder ? `Open the folder “${row.name}”` : `Open “${row.name}”`}
          >
            <span className="bar-mac-name">
              {row.folder ? (
                <span className="bar-mac-kind" aria-hidden="true">
                  ▸
                </span>
              ) : null}
              {row.name}
            </span>
            <span className="bar-where">{row.where}</span>
          </button>
          {row.folder ? null : (
            <button
              type="button"
              className="bar-mac-folder"
              onMouseMove={() => onPoint(i)}
              onClick={() => choose(row, true)}
              aria-label={`Open the folder holding “${row.name}”`}
              title="Open the folder holding it"
            >
              →
            </button>
          )}
        </div>
      ))}
      {more ? <p className="bar-mac-note">More on this Mac: type more of the name</p> : null}
      {leftOut.length > 0 ? (
        <LeftOutLine
          leftOut={leftOut}
          asked={answer.asked ?? false}
          answeredAt={answer.at}
          macAsking={answer.waiting ?? false}
          onDone={onAgain}
        />
      ) : null}
    </section>
  );
}
