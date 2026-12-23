// Ask in the command bar (step 16), as the Ask mockup shows: the answer as plain text with its
// checked citations, the sources it cites, Save as a note and Copy, and what went to Claude. The
// model's words are never rendered as markup: only the citations, made in core, become links.
import { Fragment, useEffect, useState } from "react";
import { askFeed, CommandFailed, call } from "./api.ts";
import { citesNothing, paragraphsOf, type Segment, shownNumbers } from "./askThread.ts";
import { type CitedCell, lineHash, rowParam } from "./citedRow.ts";
import { askable } from "./meaningBar.ts";
import { noteHref } from "./route.ts";
import { usePiece } from "./usePiece.ts";

export type { Segment };
export interface AskSource {
  n: number;
  path: string;
  title: string;
  headingPath: string[];
  /** The paragraph's first line in its note now. */
  line?: number;
  status: "verified" | "moved";
  now?: string;
  kind: "yours" | "clip" | "answer" | "agent" | "pdf";
  /** An agent's note: who made it, and whether you have written in it since (23 November 2026). */
  madeBy?: string;
  editedByYou?: true;
  /** A PDF's page, for a source of kind "pdf". */
  page?: number;
  modified?: number;
  /**
   * A table's row: its line, its table's header line, and its line as written when answered
   * (docs/ask-tables-plan.md, step 3); a kept answer from before may not have it.
   */
  row?: { line: number; tableLine: number; text?: string };
}
export interface AskAnswer {
  found: boolean;
  id?: string;
  /** The conversation it belongs to, for a follow-up (the ask-followups piece). */
  thread?: string;
  turn?: number;
  /** Asked with "Also what the model knows": paragraphs citing no note are the model's. */
  withModelKnowledge?: boolean;
  question: string;
  phrases: string[];
  segments: Segment[];
  sources: AskSource[];
  removed: number;
  notesSent: number;
  /** Words from screenshots were left out, the screenshots setting being off. */
  screenshotsLeftOut?: true;
  costMicro?: number;
}

/** What Ask has done so far (part L): the notes found, then the answer as it is written. */
export type AskProgress =
  | { kind: "found"; notes: number; titles: string[] }
  | { kind: "draft"; segments: Segment[] };

export type AskState =
  | {
      status: "working";
      question: string;
      /** The notes found, once the search is done. */
      found?: { notes: number; titles: string[] };
      /** The answer as it is written, up to its last complete sentence, its citations checked. */
      draft?: Segment[];
    }
  | { status: "done"; answer: AskAnswer }
  | {
      status: "failed";
      question: string;
      message: string;
      /** The model service was not reached or did not answer: Try again is offered. */
      retry?: boolean;
      /** A follow-up refused because the thread may not go on: why, to offer a public thread. */
      closed?: "private" | "changed" | "copied";
      /** Notes kept changing while it was prepared: Ask again is offered. */
      held?: true;
      /** The words sent with "Ask about this", so a resend is the same question. */
      quoted?: { text: string; from: string | undefined };
    };

/**
 * The provider's own failures that say only that it was not reached, in plain words. Anthropic is
 * the one provider in 0.1; a local model (Ollama, later) names itself here when it comes.
 */
const NOT_REACHED: Record<string, string> = {
  unreachable: "Anthropic could not be reached just now. Search still works.",
  timeout: "Anthropic took too long to answer. Search still works.",
  unavailable: "Anthropic is unavailable just now. Search still works.",
};

const KIND: Record<AskSource["kind"], string> = {
  yours: "Your note",
  clip: "Clip",
  answer: "An earlier answer you saved",
  agent: "An agent's note",
  pdf: "PDF",
};

/**
 * Whose a source is, in words: an agent's note you have written in since says who made it and that
 * you edited it (23 November 2026, "a").
 */
export const kindLabel = (s: Pick<AskSource, "kind" | "madeBy" | "editedByYou">): string =>
  s.kind === "agent" && s.editedByYou
    ? `Made by ${s.madeBy ?? "an agent"}, edited by you`
    : KIND[s.kind];

const dateOf = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "long" });

const dollars = (micro: number) =>
  micro === 0 ? "$0" : micro < 10_000 ? "under $0.01" : `about $${(micro / 1_000_000).toFixed(2)}`;

/**
 * Answers saved as notes in this page, by answer id: an answer drawn again (moved up its thread, or
 * put back after a follow-up failed) still says where it was saved, and is not saved twice.
 */
const savedAnswers = new Map<string, string>();

/** Ask the server; the answer, or why there is none. */
export async function askFor(
  question: string,
  provider: Promise<{ keySet: boolean; asks?: { name: string } }>,
  current: () => boolean = () => true,
  /** Words quoted by "Ask about this", and the note they came from. */
  quoted?: { text: string; from: string | undefined },
  /** A follow-up in this thread, and whether it may also use what the model knows. */
  more: {
    follow?: string;
    withModelKnowledge?: boolean;
    signal?: AbortSignal;
    /** Told what is found and the answer as it is written (part L). */
    onProgress?: (p: AskProgress) => void;
  } = {},
): Promise<AskState | undefined> {
  // The answer as it is written comes on this page's own feed, under a name only this Ask knows.
  const stream = more.onProgress ? streamName() : undefined;
  const feed = stream
    ? askFeed(stream, (c) => {
        const e = c as { type?: string; stream?: string } & AskProgress;
        if (e.type !== "ask-progress" || e.stream !== stream || !current()) return;
        if (e.kind === "found")
          more.onProgress?.({ kind: "found", notes: e.notes, titles: e.titles });
        else if (e.kind === "draft") more.onProgress?.({ kind: "draft", segments: e.segments });
      })
    : undefined;
  const stopListening = feed?.close;
  try {
    // When the key cannot be checked just now, Ask goes ahead and the server says what it needs.
    const status: { keySet: boolean; asks?: { name: string } } = await provider.catch(() => ({
      keySet: true,
    }));
    if (!current()) return;
    if (!status.keySet)
      return {
        status: "failed",
        question,
        message: NO_KEY,
      };
    // Asked for on its own connection before the question goes, so nothing it says is missed.
    await feed?.ready;
    if (!current()) return;
    const answer = await call<AskAnswer>(
      "ask",
      {
        question,
        ...(quoted ? { about: quoted.text, ...(quoted.from ? { from: quoted.from } : {}) } : {}),
        ...(more.follow ? { follow: more.follow } : {}),
        ...(more.withModelKnowledge ? { withModelKnowledge: true } : {}),
        ...(stream ? { stream } : {}),
      },
      more.signal,
    );
    return { status: "done", answer };
  } catch (e) {
    // The user left: nothing to say.
    if ((e as Error).name === "AbortError") return;
    const why = e instanceof CommandFailed ? e.data.thread : undefined;
    if (why === "private" || why === "changed" || why === "copied")
      return { status: "failed", question, message: (e as Error).message, closed: why };
    const again = quoted ? { quoted } : {};
    // A follow-up in a thread gone (forgotten, or past its 7 days): only a new thread can go on.
    if (more.follow && e instanceof CommandFailed && e.code === "not_found")
      return { status: "failed", question, message: e.message, closed: "changed" };
    // Notes kept changing while the request was made: Ask again for the same question.
    if (e instanceof CommandFailed && e.data.check === "held")
      return { status: "failed", question, message: e.message, held: true, ...again };
    const offline = e instanceof CommandFailed ? NOT_REACHED[e.data.provider ?? ""] : undefined;
    if (offline) return { status: "failed", question, message: offline, retry: true };
    return {
      status: "failed",
      question,
      message: e instanceof CommandFailed ? e.message : "That did not work just now. Try again.",
      // Pompom's own server not answering is not the model's failure; trying again may do.
      ...(e instanceof CommandFailed ? {} : { retry: true }),
    };
  } finally {
    stopListening?.();
  }
}

/** A name for one Ask's progress, unguessable by another page. */
function streamName(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Where a source opens: its note as it is now, at the cited paragraph; at the paragraph's heading
 * when its line is not known.
 */
export const sourceAt = (s: AskSource, cells?: CitedCell[]) => {
  // A table's row: at the row's line, with the row and the cells cited, to find and light once the
  // table is drawn (docs/ask-tables-plan.md, step 3).
  if (s.row && s.row.line > s.row.tableLine + 1) {
    const row = rowParam({
      table: s.row.tableLine,
      line: s.row.line,
      cells: cells ?? [],
      ...(s.row.text !== undefined ? { hash: lineHash(s.row.text) } : {}),
    });
    return { path: s.now ?? s.path, at: `L${s.row.line}`, row };
  }
  if (s.line !== undefined && s.line > 0) return { path: s.now ?? s.path, at: `L${s.line}` };
  const last = s.headingPath[s.headingPath.length - 1];
  return { path: s.now ?? s.path, at: last && last !== s.title ? last : undefined };
};

/** A row's address in Settings: a page of Pompom's own, reached by its hash. */
const settingsHref = (row: string) => `#/settings/${row}`;

/**
 * What Ask says with no key, wherever it says it, naming the row as Settings titles it (Desk's
 * consistency sweep, 22 November 2026).
 */
export const NO_KEY = "Add your Anthropic API key in Settings to ask.";
/** Ask's own no-key words, or the server's ("No model key is set..."). */
export const isNoKey = (message: string) =>
  message === NO_KEY || /no model key|needs an Anthropic API key/i.test(message);

/** A plain click: no modifier, the main button. Any other click on a link is the browser's own. */
const plainClick = (e: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; button: number }) =>
  !(e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0);

/** The words the first citation of source `n` rests on, to light in its peek. */
export const citedWordsOf = (segments: Segment[], n: number) => {
  for (const g of segments) if ("cite" in g && g.cite === n && g.words) return g.words;
  return undefined;
};

/** The cells of a table's row that the citation of source `n` with words rests on, to light. */
export const citedCellsOf = (segments: Segment[], n: number) => {
  for (const g of segments) if ("cite" in g && g.cite === n && g.words) return g.cells;
  return undefined;
};

/**
 * When nothing answers, the notes nearest the question in meaning, as links (part B): asked here,
 * on this Mac, only with search by meaning on and its file here, and only public notes, as Ask
 * answers from those alone (the private-notes line says when a private one matches). Nothing more
 * is sent anywhere: the meaning model runs on this Mac.
 */
function CloseInMeaning({
  question,
  onOpenNote,
}: {
  question: string;
  onOpenNote: (path: string) => void;
}) {
  const on = usePiece("search-meaning");
  const [notes, setNotes] = useState<{ path: string; title: string }[]>([]);
  useEffect(() => {
    setNotes([]);
    if (!on || !askable(question)) return;
    const stop = new AbortController();
    call<{ state: string; results: { path: string; title: string; private: boolean }[] }>(
      "search-meaning",
      // Public notes only, left out in core before the limit.
      { query: question, limit: 3, close: true, public: true },
      stop.signal,
    ).then(
      (r) => {
        if (stop.signal.aborted || r.state !== "ready") return;
        setNotes(r.results.filter((n) => !n.private).map(({ path, title }) => ({ path, title })));
      },
      () => {},
    );
    return () => stop.abort();
  }, [on, question]);
  if (notes.length === 0) return null;
  return (
    <p className="ask-hint ask-nearest">
      Close in meaning:{" "}
      {notes.map((n, i) => (
        <Fragment key={n.path}>
          {i > 0 ? " · " : null}
          <a
            href={noteHref(n.path)}
            onClick={(e) => {
              if (!plainClick(e)) return;
              e.preventDefault();
              onOpenNote(n.path);
            }}
          >
            {n.title}
          </a>
        </Fragment>
      ))}
    </p>
  );
}

export function AskView({
  state,
  active,
  onOpen,
  onPeek,
  onOpenNote,
  onRetry,
  privateMatch = false,
  onNotes,
  onLeave,
  answeredBy: by,
}: {
  state: AskState;
  /**
   * Who answered, said quietly under the answer: for a thread's earlier answers, which have no
   * footer of their own (the latest answer's footer says it).
   */
  answeredBy?: string;
  /** Ask the same question again, after the model was not reached. */
  onRetry?: () => void;
  /**
   * The bar's own results for these words include a private note: the answer says so, since it
   * never comes from one (docs/ask-plan.md, "When the answer may lie in private notes").
   */
  privateMatch?: boolean;
  /** Show the bar's results, the Notes tab. */
  onNotes?: () => void;
  /** Close the bar for a link to another page (Settings), so the page is not left under it. */
  onLeave?: () => void;
  /** The source picked with the arrow keys, by its place in the list. */
  active: number;
  /** Opens a source; a table's row with the `cells` cited lit. */
  onOpen: (s: AskSource, cells?: CitedCell[]) => void;
  /** Read a source beside the open note, with the words a citation rests on lit there. */
  onPeek: (s: AskSource, words?: string, cells?: CitedCell[]) => void;
  /** Open a note, closing the bar: the answer once saved. */
  onOpenNote: (path: string) => void;
}) {
  const answerId = state.status === "done" ? state.answer.id : undefined;
  const [saved, setSaved] = useState<string | undefined>(() =>
    answerId ? savedAnswers.get(answerId) : undefined,
  );
  const [note, setNote] = useState<string | undefined>();
  if (state.status === "working") return <AskWorking state={state} />;
  if (state.status === "failed")
    return (
      <div className="ask-body">
        {isNoKey(state.message) ? (
          // One line, its words the link to the key's row (Desk's consistency sweep).
          <p className="edit-notice">
            <a
              href={settingsHref("api-key")}
              onClick={(e) => {
                // Closes the bar first, so the page is not left under it.
                if (!onLeave || !plainClick(e)) return;
                e.preventDefault();
                onLeave();
                location.hash = settingsHref("api-key");
              }}
            >
              Add your Anthropic API key in Settings
            </a>{" "}
            to ask.
          </p>
        ) : (
          <p className="edit-notice">{state.message}</p>
        )}
        {(state.retry || state.held) && onRetry ? (
          <div className="bar-actions">
            <button
              type="button"
              // The search box keeps the focus, so typing carries on.
              onMouseDown={(e) => e.preventDefault()}
              onClick={onRetry}
            >
              {state.held ? "Ask again" : "Try again"}
            </button>
          </div>
        ) : null}
      </div>
    );

  const privateLine =
    privateMatch && onNotes ? (
      <p className="ask-hint ask-private">
        <button
          type="button"
          className="ask-private-link"
          // The search box keeps the focus, so typing carries on.
          onMouseDown={(e) => e.preventDefault()}
          onClick={onNotes}
        >
          Private notes match these words; they are never sent.
        </button>
      </p>
    ) : null;
  const a = state.answer;
  if (!a.found)
    return (
      <div className="ask-body">
        {/* Pompom's own words, not the model's: unframed. */}
        <p className="ask-answer">Nothing in your notes to answer that from.</p>
        <CloseInMeaning question={a.question} onOpenNote={onOpenNote} />
        {privateLine}
        {a.phrases.length ? (
          <p className="ask-hint">Searched for: {a.phrases.join(" · ")}</p>
        ) : null}
        <p className="ask-hint">Ask does not read PDFs or pictures yet. Search does.</p>
      </div>
    );

  const byN = new Map(a.sources.map((s) => [s.n, s]));
  const shown = shownNumbers(a.sources);
  const text = a.segments
    .map((s) => ("cite" in s ? `[${shown(s.cite)}]` : s.text))
    .join("")
    .trim();
  const save = async () => {
    if (!a.id) return;
    setNote(undefined);
    try {
      const r = await call<{ path: string }>("ask save", { id: a.id });
      savedAnswers.set(a.id, r.path);
      setSaved(r.path);
    } catch (e) {
      setNote(e instanceof CommandFailed ? e.message : "It could not be saved just now.");
    }
  };
  const copy = async () => {
    const lines = [text, "", ...a.sources.map((s) => `[${shown(s.n)}] ${s.title}`)];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setNote("Copied.");
    } catch {
      setNote("It could not be copied here.");
    }
  };

  return (
    <div className="ask-body">
      {/* The model's words: ink, in a dashed blue frame, as agent output (card 5 (b)). */}
      <div className="ask-frame">
        {paragraphsOf(a.segments).map((para, pi) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the answer's paragraphs are known by their place
          <p key={pi} className="ask-answer">
            {a.withModelKnowledge && citesNothing(para) ? (
              <span className="ask-model-label">From the model, not your notes </span>
            ) : null}
            {para.map((s, i) => {
              if ("text" in s) {
                // A sentence with no source cited is drawn muted and says so (part B), unless the
                // whole paragraph is already labelled the model's own.
                const own = a.withModelKnowledge && citesNothing(para);
                const muted = s.noSource && !own;
                // What your notes do not hold, said by the model: in the agent's blue (part B).
                const cls = s.gap ? "ask-gap" : muted ? "ask-no-source" : undefined;
                if (!cls)
                  // biome-ignore lint/suspicious/noArrayIndexKey: the answer's parts are known by their place
                  return <span key={i}>{s.text}</span>;
                const body = s.text.replace(/\s+$/, "");
                if (!muted)
                  return (
                    // biome-ignore lint/suspicious/noArrayIndexKey: the answer's parts are known by their place
                    <span key={i} className={cls}>
                      {s.text}
                    </span>
                  );
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the answer's parts are known by their place
                  <span key={i} className={cls}>
                    {body}
                    <span className="ask-no-source-label"> No source cited</span>
                    {s.text.slice(body.length)}
                  </span>
                );
              }
              const src = byN.get(s.cite);
              // What it rests on, in the note's own words: "From Water for tea: 'about 180 ppm'".
              const from = src
                ? s.words
                  ? `From ${src.title}: ‘${s.words}’`
                  : `From ${src.title}`
                : "";
              return src ? (
                <button
                  // biome-ignore lint/suspicious/noArrayIndexKey: the answer's parts are known by their place
                  key={i}
                  type="button"
                  className="ask-cite"
                  title={from}
                  aria-label={`[${shown(s.cite)}] ${from}`}
                  // Shift with Enter or a click reads it beside your note, its words lit (part B).
                  onClick={(e) =>
                    e.shiftKey ? onPeek(src, s.words, s.cells) : onOpen(src, s.cells)
                  }
                  onKeyDown={(e) => {
                    if (e.key !== "Enter" || !e.shiftKey) return;
                    e.preventDefault();
                    e.stopPropagation();
                    onPeek(src, s.words, s.cells);
                  }}
                >
                  [{shown(s.cite)}]
                </button>
              ) : (
                // biome-ignore lint/suspicious/noArrayIndexKey: the answer's parts are known by their place
                <span key={i}>[{shown(s.cite)}]</span>
              );
            })}
          </p>
        ))}
      </div>
      {privateLine}
      {a.phrases.length ? <p className="ask-hint">Searched for: {a.phrases.join(" · ")}</p> : null}
      {a.screenshotsLeftOut ? (
        <p className="ask-hint">
          Words from screenshots were left out: the screenshots setting is off.{" "}
          <a
            href={settingsHref("screenshots-to-cloud")}
            onClick={(e) => {
              // Closes the bar first, so the page is not left under it.
              if (!onLeave || !plainClick(e)) return;
              e.preventDefault();
              onLeave();
              location.hash = settingsHref("screenshots-to-cloud");
            }}
          >
            Change it in Settings
          </a>
        </p>
      ) : null}
      {a.removed ? (
        <p className="ask-hint">
          {a.removed === 1
            ? "A citation to a passage that was not sent was taken out."
            : `${a.removed} citations to passages that were not sent were taken out.`}
        </p>
      ) : null}
      {a.sources.length ? (
        <>
          {/* The bar's key line above says Enter and Shift-Enter already; said once (7 December 2026). */}
          <ol className="ask-sources">
            {a.sources.map((s, i) => (
              <li key={s.n} className={i === active ? "ask-source active" : "ask-source"}>
                <span className="ask-source-n">[{shown(s.n)}]</span>
                <button
                  type="button"
                  className="ask-source-title"
                  onClick={(e) =>
                    e.shiftKey
                      ? onPeek(s, citedWordsOf(a.segments, s.n), citedCellsOf(a.segments, s.n))
                      : onOpen(s, citedCellsOf(a.segments, s.n))
                  }
                >
                  {s.kind === "pdf" && s.page ? `${s.title}, page ${s.page}` : s.title}
                </button>
                <span className="ask-source-kind">
                  {kindLabel(s)}
                  {s.modified !== undefined && s.kind !== "pdf"
                    ? s.editedByYou
                      ? `, last changed ${dateOf(s.modified)}`
                      : `, edited ${dateOf(s.modified)}`
                    : ""}
                  {s.status === "moved" ? ", moved since" : ""}
                </span>
              </li>
            ))}
          </ol>
        </>
      ) : null}
      {by ? <p className="ask-hint ask-by">{answeredBy(by)}</p> : null}
      <div className="bar-actions">
        {saved ? (
          <a
            className="ask-saved"
            href={`#/note/${saved.split("/").map(encodeURIComponent).join("/")}`}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              onOpenNote(saved);
            }}
          >
            Saved as {saved.replace(/\.md$/i, "")}
          </a>
        ) : (
          <button type="button" className="primary" onClick={() => void save()}>
            Save as a note
          </button>
        )}
        <button type="button" onClick={() => void copy()}>
          Copy
        </button>
      </div>
      {note ? <p className="ask-hint">{note}</p> : null}
    </div>
  );
}

/** What the bar's status region says about an answer, for a screen reader. */
export function askAnnouncement(state: AskState | undefined, by: string): string {
  if (!state || state.status === "working") return "";
  if (state.status === "failed") return isNoKey(state.message) ? NO_KEY : state.message;
  const a = state.answer;
  if (!a.found) return "No answer: nothing in your notes to answer that from.";
  const n = a.sources.length;
  return `Answer from ${by} ready, ${n} ${n === 1 ? "source" : "sources"}.`;
}

/**
 * The bar's footer line while an answer is shown: who answered it, quietly, then what went to them
 * (29 November 2026: Ask Pompom, with who answers always visible). `by` is the provider's name.
 */
export function askFooter(state: AskState, by: string): string {
  if (state.status !== "done" || !state.answer.found) return "Private notes are never sent.";
  const a = state.answer;
  const cost = a.costMicro !== undefined ? ` · ${dollars(a.costMicro)}` : "";
  return `${answeredBy(by)}, from ${a.notesSent} ${a.notesSent === 1 ? "note" : "notes"} sent to it. Private notes left out${cost}.`;
}

/** The quiet line on each answer: who wrote it. Never part of the answer's own words. */
export const answeredBy = (by: string) => `Answered by ${by}`;

/**
 * While Ask works (part L): what it is doing in one line, the notes it found, then the answer as it
 * is written, sentence by sentence. Citations are drawn once checked; they open their notes when the
 * finished answer, checked again whole, takes its place.
 */
function AskWorking({ state }: { state: Extract<AskState, { status: "working" }> }) {
  const { found, draft } = state;
  const line = !found
    ? "Searching your notes…"
    : `Searching your notes… ${found.notes} ${found.notes === 1 ? "note" : "notes"} found`;
  return (
    <div className="ask-body" aria-busy="true">
      {draft?.length ? (
        <div className="ask-frame ask-draft">
          {paragraphsOf(draft).map((para, pi) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the answer's paragraphs are known by their place
            <p key={pi} className="ask-answer">
              {para.map((s, i) =>
                "text" in s ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the answer's parts are known by their place
                  <span key={i} className={s.gap ? "ask-gap" : undefined}>
                    {s.text}
                  </span>
                ) : (
                  // Unnumbered while written: the number a source is shown by depends on every source
                  // the finished answer cites, so a draft's [4] would turn into [1] (Codex, 7 December 2026).
                  // biome-ignore lint/suspicious/noArrayIndexKey: the answer's parts are known by their place
                  <span key={i} className="ask-cite ask-cite-pending">
                    [·]
                  </span>
                ),
              )}
            </p>
          ))}
        </div>
      ) : (
        <>
          <p className="ask-working">{found ? line : "Searching your notes…"}</p>
          {found?.titles.length ? (
            <ul className="ask-found">
              {found.titles.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          ) : null}
        </>
      )}
      {draft?.length ? <p className="ask-working ask-writing">Writing…</p> : null}
    </div>
  );
}
