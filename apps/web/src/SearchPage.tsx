import { useEffect, useRef, useState } from "react";
import { NotAnswering, useAgain } from "./again.tsx";
import { CommandFailed, call, openPdfAt, type SearchResult } from "./api.ts";
import { Breakable } from "./breakable.tsx";
import { FileDrawing } from "./icons.tsx";
import { Passage } from "./Passage.tsx";
import { inPicture, openPictureAlone, pictureHitHref } from "./pictureHit.ts";
import { RowIcon } from "./RowIcon.tsx";
import { dayName, hitWords, noteHref } from "./route.ts";
import { useStillReading } from "./stillReading.ts";

/** "12 notes", or "12 notes, 3 PDFs and 2 pictures" when PDFs' pages or pictures match too. */
export function counted(results: SearchResult[]): string {
  const pdfs = results.filter((r) => r.kind === "pdf").length;
  const pictures = results.filter((r) => r.kind === "picture").length;
  const notes = results.length - pdfs - pictures;
  const parts = [
    `${notes} note${notes === 1 ? "" : "s"}`,
    ...(pdfs ? [`${pdfs} PDF${pdfs === 1 ? "" : "s"}`] : []),
    ...(pictures ? [`${pictures} picture${pictures === 1 ? "" : "s"}`] : []),
  ];
  return parts.length > 1
    ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`
    : (parts[0] as string);
}

/** All results for a query, reached from a tag or a link to a search. */
export function SearchPage({ q, changes }: { q: string; changes: { version: number } }) {
  const [results, setResults] = useState<SearchResult[] | undefined>();
  // What a search that could not be made said: never shown as a search that found nothing.
  const [refused, setRefused] = useState<{ q: string; words: string } | undefined>();
  const refusal = refused?.q === q ? refused.words : undefined;
  const again = useAgain(q);
  const latest = useRef(0);
  const stillReading = useStillReading(changes.version);
  useEffect(() => {
    document.title = `Search for ${q} · Pompom`;
  }, [q]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refetch when the vault changes, and when an unanswered search is tried again
  useEffect(() => {
    setResults(undefined);
    setRefused(undefined);
    again.asking();
    // Only the answer to the latest query is shown.
    const ticket = ++latest.current;
    // A query replaced is cancelled, so the server does not search it (docs/ask-followups-plan.md,
    // section 6).
    const stop = new AbortController();
    call<{ results: SearchResult[] }>(
      "search",
      { query: q, limit: 100, pdfs: true, pictures: true },
      stop.signal,
    ).then(
      (r) => {
        if (ticket !== latest.current) return;
        again.answered();
        setResults(r.results);
      },
      (e: unknown) => {
        // A query replaced is cancelled, and its failure is nobody's.
        if (stop.signal.aborted || ticket !== latest.current || again.missed(e)) return;
        setRefused({
          q,
          words: e instanceof CommandFailed ? e.message : "That did not work just now. Try again.",
        });
      },
    );
    return () => stop.abort();
  }, [q, changes.version, again.attempt]);
  return (
    <div className="search-page">
      <h1>{q}</h1>
      {again.failed ? (
        <NotAnswering again={again} />
      ) : refusal ? (
        <div className="status" role="alert">
          <p>{refusal}</p>
          <button type="button" className="text-button" onClick={again.now}>
            Try again
          </button>
        </div>
      ) : !results ? (
        <p className="status">Searching…</p>
      ) : (
        // On the count's own line, so the results under it stay where they are.
        <p className="meta">
          {counted(results)}
          {stillReading ? <span className="still-reading"> · {stillReading}</span> : null}
        </p>
      )}
      {results?.map((r) =>
        r.kind === "pdf" ? (
          // A PDF or a picture alone is never a daily note: its own title and folder (the rows below
          // that open a note name a daily note by its day).
          <button
            type="button"
            key={`pdf:${r.path}`}
            className="backlink search-pdf"
            onClick={() => void openPdfAt(r.path, r.page)}
          >
            <span className="backlink-title">
              <FileDrawing kind="pdf" className="row-kind" />
              <Breakable text={r.title} />
            </span>
            <span className="backlink-where">
              {[r.folder, `In the PDF, page ${r.page}`].filter(Boolean).join(" · ")}
              {r.matches > 1 ? ` · ${r.matches} pages` : ""}
            </span>
            <span className="backlink-text">
              <Passage {...(r.passage.shown ?? r.passage)} />
            </span>
          </button>
        ) : r.kind === "picture" && !r.shownIn ? (
          // A picture no note shows: opened large, its matching lines outlined.
          <button
            type="button"
            key={`picture:${r.path}`}
            className="backlink search-pdf"
            onClick={() => void openPictureAlone(r.path, hitWords(r.passage))}
          >
            <span className="backlink-title">
              <FileDrawing kind="picture" className="row-kind" />
              <Breakable text={r.title} />
            </span>
            <span className="backlink-where">
              {[r.folder, "In the picture"].filter(Boolean).join(" · ")}
            </span>
            <span className="backlink-text">
              <Passage {...(r.passage.shown ?? r.passage)} />
            </span>
          </button>
        ) : inPicture(r) ? (
          <a
            key={`picture:${r.path}`}
            className="backlink"
            href={pictureHitHref(r, hitWords(r.passage))}
          >
            <span className="backlink-title">
              {r.kind === "picture" ? (
                <FileDrawing kind="picture" className="row-kind" />
              ) : (
                <RowIcon icon={r.icon} />
              )}
              <Breakable text={dayName(r.path) ?? r.title} />
            </span>
            <span className="backlink-where">
              {[
                dayName(r.path) ? undefined : r.folder,
                r.kind === "picture" && r.shownIn
                  ? `In the picture · shown in ${dayName(r.shownIn.path) ?? r.shownIn.title}`
                  : "In the picture",
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
            <span className="backlink-text">
              <Passage {...(r.passage.shown ?? r.passage)} />
            </span>
          </a>
        ) : (
          <a
            key={r.path}
            className="backlink"
            href={noteHref(r.path, `L${r.passage.line}`, hitWords(r.passage))}
          >
            <span className="backlink-title">
              {r.kind === "picture" ? (
                <FileDrawing kind="picture" className="row-kind" />
              ) : (
                <RowIcon icon={r.icon} />
              )}
              <Breakable text={dayName(r.path) ?? r.title} />
            </span>
            {/* A daily note by its day, as the bar names it, never its file name in "Daily". */}
            {r.folder && !dayName(r.path) ? (
              <span className="backlink-where">{r.folder}</span>
            ) : null}
            <span className="backlink-text">
              <Passage {...(r.passage.shown ?? r.passage)} />
            </span>
          </a>
        ),
      )}
    </div>
  );
}
