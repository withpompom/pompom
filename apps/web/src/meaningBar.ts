// Close in meaning, the bar's quiet section under the text results (docs/search-by-meaning-plan.md,
// section 3, and card 7): asked once the words have settled, only when text search found nothing or
// at most two notes, at most three notes, each with the passage that matched. Text results never
// wait for it. What it shows is said here; where it goes, and that nothing moves under the pointer
// or the keys, is the bar's.

import { useEffect, useRef, useState } from "react";
import { shownWords } from "../../../packages/core/src/tasks/shown-words.ts";
import { call, type SearchResult } from "./api.ts";
import { usePiece } from "./usePiece.ts";

/** What `meaning status` says, as the bar uses it. */
interface Status {
  model: "here" | "missing" | "getting" | "damaged";
  got: number;
  size: number;
  failed?: string;
  read: number;
  total: number;
  complete: boolean;
  paused?: "writing" | "battery";
  /** The file is offered: not here, not wanted, and no no in the last week. */
  offer: boolean;
}

interface Found {
  path: string;
  title: string;
  private: boolean;
  line: number;
  words: string;
}

interface Answer {
  state: "ready" | "skipped" | "no model" | "unread" | "other model" | "stale" | "unavailable";
  results: Found[];
  complete: boolean;
  read: number;
  total: number;
}

/** The section as it is to be drawn for one text of the box. */
export interface MeaningShown {
  q: string;
  rows: SearchResult[];
  /** The one line under the section, or alone: looking, reading, or paused. */
  line?: string;
  /** The file is not here: the row that offers it. */
  offer?: { size: number; damaged: boolean; failed?: string };
  /** The file is coming: how far. */
  getting?: { got: number; size: number };
}

/** Text search found this many notes or fewer: Close in meaning is asked (card 7). */
export const FEW = 2;
/** At most this many notes close in meaning. */
const LIMIT = 3;
/** The words have settled: this long after the last key. */
export const SETTLE_MS = 150;
/** The model warming up: text results are there, so nothing is said for this long. */
export const WARM_MS = 2000;
/** How often a download's progress, or reading's, is looked at while the bar shows it. */
const LOOK_MS = 1000;

/**
 * Whether a search is asked by meaning (as `askableByMeaning` in core): at least 2 Chinese
 * characters or 3 letters otherwise, and none of the operators that keep their exact meaning.
 */
export function askable(query: string): boolean {
  const q = query.trim();
  if (/"|(^|\s)-\S|(^|\s)(path|type):|(^|\s)#[^\s#]/i.test(q)) return false;
  const han = (q.match(/\p{Script=Han}/gu) ?? []).length;
  const letters = (q.match(/\p{L}/gu) ?? []).length - han;
  return han >= 2 || letters >= 3;
}

// As the terminal says it (`recordMB`): 585 MB.
const MB = (n: number) => Math.floor(n / 1_000_000);
const count = (n: number) => n.toLocaleString("en-GB");

/** The line under the section while the first reading goes on. */
export function readingLine(s: Pick<Status, "read" | "total" | "paused">): string {
  if (s.paused === "writing") return "Reading paused while you write";
  if (s.paused === "battery") return "Reading paused on battery";
  return `Reading your notes: ${count(s.read)} of ${count(s.total)}`;
}

/** The offer's words, as section 3 has them. */
export function offerLine(o: NonNullable<MeaningShown["offer"]>): string {
  if (o.damaged) return "The file for finding notes in other languages is damaged: get it again";
  return `Search by meaning (suggested): one-time download of a ${MB(o.size)} MB model file; it runs on this computer`;
}

export const gettingLine = (g: NonNullable<MeaningShown["getting"]>) =>
  `Getting the file… ${MB(g.got)} of ${MB(g.size)} MB`;

const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** A note close in meaning, as a row of the bar's results. */
function asRow(f: Found): SearchResult {
  return {
    kind: "note",
    path: f.path,
    title: f.title,
    folder: folderOf(f.path),
    private: f.private,
    passage: {
      text: f.words,
      highlights: [],
      shown: { text: shownWords(f.words), highlights: [] },
      headingPath: [],
      line: f.line,
    },
    matches: 1,
    why: "meaning",
  };
}

/** One tab of the server's for this page: a newer search from it replaces a waiting one. */
const TAB = `bar-${Math.random().toString(36).slice(2, 10)}`;

/**
 * The section for the words in the box. `found` is what text search found for exactly these words,
 * undefined until it has answered; nothing is asked before.
 */
export function useMeaning(
  q: string,
  found: string[] | undefined,
  /** The vault's changes, counted: the same words are asked again on each (Codex review). */
  version: number,
): {
  shown: MeaningShown | undefined;
  get: () => void;
  stop: () => void;
  notNow: () => void;
} {
  const on = usePiece("search-meaning");
  const [shown, setShown] = useState<MeaningShown>();
  const shownNow = useRef<MeaningShown | undefined>(undefined);
  shownNow.current = shown;
  // Each Get it, Stop or Not now asks again for the same words.
  const [again, setAgain] = useState(0);
  const key = found === undefined ? undefined : found.join("\n");
  // Asked again after Get it, Stop or Not now: what shows stays until the new answer replaces it,
  // so the rows below never move up under the pointer that pressed the button.
  const asked = useRef<string | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked for each text and its answer
  useEffect(() => {
    // New words clear it at once; the same words asked again (a vault change, Get it, Stop or Not
    // now) keep what shows until the new answer replaces it, so a row chosen there stays.
    const words = `${on}\n${q}`;
    if (asked.current !== words) setShown(undefined);
    asked.current = words;
    if (!on || key === undefined || !found || found.length > FEW || !askable(q)) {
      if (key !== undefined) setShown(undefined);
      return;
    }
    const stop = new AbortController();
    const timers: ReturnType<typeof setTimeout>[] = [];
    const later = (ms: number) =>
      new Promise<void>((done) => {
        timers.push(setTimeout(done, ms));
      });
    const live = () => !stop.signal.aborted;
    const put = (s: Omit<MeaningShown, "q">) => {
      if (live()) setShown({ q, ...s });
    };
    const status = () => call<Status>("meaning status", {}, stop.signal);
    // Answered, or failed: either way "Looking by meaning…" is no longer to come (Codex review).
    let answered = false;
    void (async () => {
      await later(SETTLE_MS);
      if (!live()) return;
      let s = await status();
      // The file coming: its progress, looked at until it is here or has stopped.
      while (live() && s.model === "getting") {
        put({ rows: [], getting: { got: s.got, size: s.size } });
        await later(LOOK_MS);
        if (!live()) return;
        s = await status();
      }
      if (!live()) return;
      if (s.model !== "here") {
        // Not offered while a no, at the install or with Not now, is under a week old (kept on
        // this computer, so every browser and the install agree).
        if (!s.offer) put({ rows: [] });
        else
          put({
            rows: [],
            offer: {
              size: s.size,
              damaged: s.model === "damaged",
              ...(s.failed ? { failed: s.failed } : {}),
            },
          });
        return;
      }
      // A model that has to warm up: after two quiet seconds, the bar says it is looking.
      void later(WARM_MS).then(() => {
        // Rows kept from the same words asked again stay instead.
        if (!answered && !shownNow.current?.rows.length)
          put({ rows: [], line: "Looking by meaning…" });
      });
      const a = await call<Answer>(
        "search-meaning",
        { query: q, found, limit: LIMIT, close: true, tab: TAB },
        stop.signal,
      );
      answered = true;
      if (!live()) return;
      if (a.state !== "ready" && a.state !== "unread") {
        put({ rows: [] });
        return;
      }
      const rows = a.results.map(asRow);
      if (a.complete || a.total === 0) {
        put({ rows });
        return;
      }
      // The first reading goes on: how far, and why it waits, kept current while it shows.
      s = await status();
      while (live()) {
        // Read through, or the model gone meanwhile: the rows alone.
        const done = s.complete || s.model !== "here" || s.total === 0;
        put({ rows, ...(done ? {} : { line: readingLine(s) }) });
        if (done) return;
        await later(LOOK_MS);
        if (!live()) return;
        // A look that fails ends the looking, never the rows found (Claude's review).
        const next = await status().catch(() => undefined);
        if (!next) return;
        s = next;
      }
    })().catch(() => {
      // A failed ask shows nothing: the text results are the answer.
      answered = true;
      if (live()) setShown(undefined);
    });
    return () => {
      stop.abort();
      for (const t of timers) clearTimeout(t);
    };
  }, [on, q, key, again, version]);
  return {
    shown: shown?.q === q ? shown : undefined,
    get: () => {
      void call("meaning get", {})
        .catch(() => undefined)
        .then(() => setAgain((n) => n + 1));
    },
    stop: () => {
      void call("meaning stop", {})
        .catch(() => undefined)
        .then(() => setAgain((n) => n + 1));
    },
    notNow: () => {
      void call("meaning offer", { answer: "no" })
        .catch(() => undefined)
        .then(() => setAgain((n) => n + 1));
    },
  };
}
