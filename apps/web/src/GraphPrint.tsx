// Print this view (docs/graph-print-plan.md, section 4): a button beside Rearrange the graph, and a
// small card over the map saying what will print before anything does. The printout is asked for
// only while the card is open, and again when one of its choices changes or the vault does, never
// while you move round the map. It sits in a frame with no script allowed (rule 9), and Print
// prints that frame, which keeps its sheets whole; it is bound to the view and the vault's state it
// was made from, and a printout made from anything else never prints. File > Print on the Graph
// prints only a line saying where to print from: it never prints the screen.
import { useCallback, useEffect, useRef, useState } from "react";
import { CommandFailed, call, FEED_EVENT, feedDropsNow, feedUnbroken } from "./api.ts";
import { printInWindow } from "./windowPrint.ts";

/**
 * The view as the screen shows it, as core's `graphView` describes it
 * (packages/core/src/graph/print/view.ts); core checks it again on arrival.
 */
export interface GraphView {
  topic?: number;
  page?: number;
  filter: string;
  asWords: string[];
  way?: string;
  hidden: number[];
  colourBy: string;
  lines: boolean;
  past?: string;
  around?: string;
}

/** What the button says, greyed, while the map shows a past day or Around this note (core's words). */
export const NOT_PRINTABLE = "Back to today's graph to print it";
/** The bar's "Print the graph" opens the card through this. */
export const GRAPH_PRINT = "pompom-graph-print";

interface Printout {
  html?: string;
  sheets: number;
  overview: boolean;
  list_sheets: number;
  key_sheets: number;
  notes: number;
  numbers: number;
  shortened: number;
  private_notes: number;
  refused?: string;
  state: number;
  layout: number;
}

const fmt = (n: number) => n.toLocaleString("en-GB");
const plural = (n: number, one: string, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;

/**
 * The names that print as numbers, and where to find which is which (wording, 13 November
 * 2026, through Desk): the key at the overview's foot, else the list of names, else the key's own
 * sheet after the map.
 */
function numbersSay(p: { numbers: number; overview: boolean; list_sheets: number }): string {
  const one = p.numbers === 1;
  const where = p.overview
    ? "the first sheet lists"
    : p.list_sheets
      ? "the list of names gives"
      : "the last sheet lists";
  return one
    ? `1 name has no room beside its dot, so it prints as a number; ${where} it.`
    : `${fmt(p.numbers)} names have no room beside their dots, so they print as numbers; ${where} which is which.`;
}

/** What will print, in words: "420 notes on 4 numbered sheets and an overview, with ...". */
export function sayWhat(p: Printout, list: boolean): string {
  const map = p.overview
    ? `${plural(p.notes, "note")} on ${fmt(p.sheets)} numbered sheets and an overview`
    : `${plural(p.notes, "note")} on one sheet`;
  const all = p.sheets + (p.overview ? 1 : 0) + p.list_sheets + (p.key_sheets ?? 0);
  if (p.refused) return p.list_sheets ? `The list alone (${plural(p.list_sheets, "sheet")})` : "";
  return list
    ? `${map}, with a list of names and links (${plural(all, "sheet")})`
    : `${map} (${plural(all, "sheet")})`;
}

const FILE_PRINT_CLOSED = "To print the graph, use Print this view in the View tab.";
const FILE_PRINT_OPEN = "To print this view, use Print on its card.";

/** What File > Print gives on the Graph screen: a line, never the screen. */
function useFilePrintLine(open: boolean) {
  const line = useRef<HTMLParagraphElement | null>(null);
  useEffect(() => {
    const box = document.createElement("div");
    box.className = "print-copy graph-print-line";
    box.setAttribute("aria-hidden", "true");
    const p = document.createElement("p");
    p.className = "print-waiting";
    box.append(p);
    document.body.append(box);
    line.current = p;
    return () => {
      box.remove();
      line.current = null;
    };
  }, []);
  useEffect(() => {
    if (line.current) line.current.textContent = open ? FILE_PRINT_OPEN : FILE_PRINT_CLOSED;
  }, [open]);
}

/** Whether Print this view can open now (the bar offers "Print the graph" only then). */
let printableNow = false;
export const graphPrintable = () => printableNow;

export function PrintButton({
  view,
  version,
  arranged,
  ready,
}: {
  view: GraphView;
  /** The vault's change count as the page knows it: a save, or a note made private or public. */
  version: number;
  /** The map's arrangement as the page knows it: Rearrange moves it on. */
  arranged: number;
  ready: boolean;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useFilePrintLine(open);
  const printable = !view.past && !view.around;
  useEffect(() => {
    printableNow = printable && ready;
    const ask = () => {
      if (printable && ready) setOpen(true);
    };
    window.addEventListener(GRAPH_PRINT, ask);
    return () => {
      printableNow = false;
      window.removeEventListener(GRAPH_PRINT, ask);
    };
  }, [printable, ready]);
  // A past day or Around this note has its own picture: the card goes with the view it was for.
  useEffect(() => {
    if (!printable) setOpen(false);
  }, [printable]);
  const close = useCallback(() => {
    setOpen(false);
    button.current?.focus();
  }, []);
  return (
    <>
      <button
        ref={button}
        type="button"
        className="graph-print"
        disabled={!printable || !ready}
        title={printable ? "Print the graph as it is now, every name on the page" : NOT_PRINTABLE}
        onClick={() => setOpen(true)}
      >
        Print this view
      </button>
      {open ? (
        <PrintCard view={view} version={version} arranged={arranged} onClose={close} />
      ) : null}
    </>
  );
}

/** A run of saves asks for one printout, this long after the last. */
const SETTLE_MS = 400;

const readFeed = () => {
  const drops = feedDropsNow();
  return { drops, live: feedUnbroken(drops) };
};

/** The change feed's drops so far, and whether it is open now: read again whenever it opens or drops. */
function useFeed(): { drops: number; live: boolean } {
  const [feed, setFeed] = useState(readFeed);
  useEffect(() => {
    const seen = () =>
      setFeed((was) => {
        const now = readFeed();
        return now.drops === was.drops && now.live === was.live ? was : now;
      });
    // It may have opened between the first reading and this listener.
    seen();
    window.addEventListener(FEED_EVENT, seen);
    return () => window.removeEventListener(FEED_EVENT, seen);
  }, []);
  return feed;
}

function PrintCard({
  view,
  version,
  arranged,
  onClose,
}: {
  view: GraphView;
  version: number;
  arranged: number;
  onClose: () => void;
}) {
  // Off unless ticked (12 November 2026): the map and its short key are enough to read it.
  const [list, setList] = useState(false);
  const [includePrivate, setIncludePrivate] = useState(false);
  const [got, setGot] = useState<{ key: string; p: Printout } | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  /** The printout whose page has loaded in the frame, by what it was made from. */
  const [loaded, setLoaded] = useState<string | undefined>();
  const [settled, setSettled] = useState(version);
  const frame = useRef<HTMLIFrameElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const { drops, live } = useFeed();
  // What the printout is bound to: the view, the card's choices, the vault's state and the map's
  // arrangement as this page knows them, and the change feed that keeps them current. A save, a
  // Rearrange or the feed dropping unbinds the printout at once (while the feed is down, a change
  // could not be heard of); the new one is asked for once saves settle.
  const key = JSON.stringify({ view, list, includePrivate, version, arranged, drops });
  const askKey = JSON.stringify({ view, list, includePrivate, version: settled, arranged, drops });
  const current = got?.key === key ? got.p : undefined;
  // What the card says while a new printout is made: the last one's words, marked as changing.
  const shown = current ?? got?.p;

  useEffect(() => {
    if (version === settled) return;
    const t = setTimeout(() => setSettled(version), SETTLE_MS);
    return () => clearTimeout(t);
  }, [version, settled]);

  useEffect(() => {
    const stop = new AbortController();
    setProblem(undefined);
    const asked = JSON.parse(askKey) as {
      view: GraphView;
      list: boolean;
      includePrivate: boolean;
    };
    void call<Printout>(
      "graph print",
      { ...asked.view, list: asked.list, includePrivate: asked.includePrivate },
      stop.signal,
    ).then(
      (p) => {
        if (!stop.signal.aborted) setGot({ key: askKey, p });
      },
      (e) => {
        if (stop.signal.aborted) return;
        setProblem(
          e instanceof CommandFailed ? e.message : "The printout could not be made. Try again.",
        );
      },
    );
    // A newer request, or the card closing, drops this one: a late answer is never shown.
    return () => stop.abort();
  }, [askKey]);

  // Into the card once, as it opens.
  useEffect(() => {
    card.current?.focus();
  }, []);

  const print = () => {
    // Bound to its view and the vault's state, and loaded in the frame: only a printout of what
    // is asked now prints.
    if (!current?.html || loaded !== key || !live || !feedUnbroken(drops)) return;
    // In the Dock app's window, the window prints the same printout in a page of its own (3.6).
    if (printInWindow(current.html)) return;
    frame.current?.contentWindow?.print();
  };

  const what = shown ? sayWhat(shown, list) : "";
  return (
    <div
      className="graph-print-card"
      role="dialog"
      aria-label="Print this view"
      tabIndex={-1}
      ref={card}
      onKeyDown={(e) => {
        // Only the card closes: the bar and the map's selection keep their own Escape.
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <h2>Print this view</h2>
      {problem ? (
        <p className="graph-print-says">{problem}</p>
      ) : !shown ? (
        <p className="graph-print-says">Placing every name…</p>
      ) : (
        <>
          {shown.refused ? <p className="graph-print-says">{shown.refused}</p> : null}
          {what ? <p className="graph-print-says">{what}</p> : null}
          {shown.numbers ? <p className="graph-print-more">{numbersSay(shown)}</p> : null}
          {!current ? (
            <p className="graph-print-more">Placing every name again for the change…</p>
          ) : current.html ? (
            <p className="graph-print-more">Print in landscape.</p>
          ) : null}
        </>
      )}
      {(shown?.private_notes ?? 0) > 0 || includePrivate ? (
        <label className="graph-check">
          <input
            type="checkbox"
            checked={includePrivate}
            onChange={(e) => setIncludePrivate(e.currentTarget.checked)}
          />
          Include {shown ? plural(shown.private_notes, "private note") : "private notes"}, with
          their ring
        </label>
      ) : null}
      <label className="graph-check">
        <input type="checkbox" checked={list} onChange={(e) => setList(e.currentTarget.checked)} />
        Include the list of names and links
      </label>
      <div className="graph-print-buttons">
        <button type="button" className="text-button" onClick={onClose}>
          Close
        </button>
        <button
          type="button"
          className="graph-print-go"
          disabled={!current?.html || loaded !== key || !live}
          onClick={print}
        >
          Print
        </button>
      </div>
      {/* The printout, kept while the card is open: no script, no forms, no address of its own. A
          new frame for each printout, so an older page never lingers while a newer one loads. */}
      {current?.html ? (
        <iframe
          key={key}
          ref={frame}
          className="graph-print-frame"
          title="The printout"
          sandbox="allow-same-origin allow-modals"
          aria-hidden="true"
          tabIndex={-1}
          srcDoc={current.html}
          onLoad={() => setLoaded(key)}
        />
      ) : null}
    </div>
  );
}
