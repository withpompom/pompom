// Today's card for search by meaning's file (13 November 2026, docs/search-by-meaning-plan.md,
// "Today's card"): whoever updated was never asked at the install, and the bar offers the file only
// when a search finds two notes or fewer, so the file is offered once on Today, in the rail. It asks
// and never fetches by itself (rule 7). Not now only puts the card away in this browser: the bar's
// row and Settings' line stay as they are. Get it is the bar's and Settings' own `meaning get`.

import { useEffect, useState } from "react";
import { call } from "./api.ts";
import { gettingLine } from "./meaningBar.ts";
import { usePiece } from "./usePiece.ts";

const TOLD = "pompom.meaning-card.told";
/** While the file comes, how often its progress is looked at. */
const LOOK_MS = 1000;
/** Looks that fail in a row before the card stops looking (the server gone). */
const MOST_FAILED_LOOKS = 5;
const MB = (n: number) => Math.floor(n / 1_000_000);

interface Status {
  model: "here" | "missing" | "getting" | "damaged";
  got: number;
  size: number;
  failed?: string;
  wanted: boolean;
  /** Missing from a server of the version before: read as not offered. */
  offer?: boolean;
}

function told(): boolean {
  try {
    return localStorage.getItem(TOLD) === "1";
  } catch {
    return false;
  }
}
function tell() {
  try {
    localStorage.setItem(TOLD, "1");
  } catch {
    // Not kept: the card may show once more, which is all that is lost.
  }
}

/**
 * The card offers the file to someone never offered it here: not here, not asked for, offered (no no
 * in the last week). A damaged file is not this card's: the bar and Settings offer it again.
 */
export const offeredHere = (s: Status) => s.model === "missing" && !s.wanted && s.offer === true;

export function MeaningCard() {
  const on = usePiece("search-meaning");
  const [status, setStatus] = useState<Status>();
  /** Shown on this visit. */
  const [open, setOpen] = useState(false);
  /** Get it pressed here: progress is looked at until the file is here or the download stops. */
  const [asked, setAsked] = useState(false);
  const [problem, setProblem] = useState<string>();

  useEffect(() => {
    if (!on) return;
    const stop = new AbortController();
    void call<Status>("meaning status", {}, stop.signal).then(
      (s) => {
        setStatus(s);
        // Once told, the card comes back only to show a download it started still coming.
        if ((!told() && offeredHere(s)) || (told() && s.model === "getting")) setOpen(true);
        if (s.model === "getting") setAsked(true);
      },
      () => {},
    );
    return () => stop.abort();
  }, [on]);

  useEffect(() => {
    if (!asked) return;
    let failed = 0;
    // The first look may come before the server says it is getting: one "missing" is not an end.
    let seenGetting = false;
    const t = setInterval(() => {
      void call<Status>("meaning status", {}).then(
        (s) => {
          failed = 0;
          setStatus(s);
          if (s.model === "getting") seenGetting = true;
          else if (seenGetting || s.model === "here" || s.failed) setAsked(false);
        },
        () => {
          failed += 1;
          if (failed >= MOST_FAILED_LOOKS) setAsked(false);
        },
      );
    }, LOOK_MS);
    return () => clearInterval(t);
  }, [asked]);

  if (!on || !open || !status) return null;
  const get = () => {
    if (asked) return;
    setProblem(undefined);
    setAsked(true);
    void call("meaning get", {}).then(
      // Told only once the server has taken the yes, so a failed ask leaves the offer for next time.
      () => tell(),
      () => {
        setAsked(false);
        setProblem("Pompom couldn't start the download. Try again in a moment.");
      },
    );
  };
  const notNow = () => {
    tell();
    setOpen(false);
  };

  let body: React.ReactNode;
  // The offer itself says it is suggested (23 November 2026); the states after it do not.
  let offering = false;
  if (status.model === "getting" || (asked && status.model === "missing" && !status.failed))
    body = (
      <>
        <p className="meaning-card-text">
          {status.model === "getting"
            ? gettingLine({ got: status.got, size: status.size })
            : "Getting the file…"}
        </p>
        <div
          className="related-bar"
          role="progressbar"
          aria-valuenow={status.got}
          aria-valuemax={status.size}
        >
          <i style={{ width: `${(100 * status.got) / Math.max(1, status.size)}%` }} />
        </div>
        <div className="needs-card-actions">
          <span />
          <button
            type="button"
            className="needs-card-not-now"
            onClick={() =>
              void call("meaning stop", {})
                .catch(() => undefined)
                .then(() => {
                  setAsked(false);
                  return call<Status>("meaning status", {}).then(setStatus, () => {});
                })
            }
          >
            Stop
          </button>
        </div>
      </>
    );
  else if (status.model === "here")
    body = (
      <>
        <p className="meaning-card-text">
          Got it. Pompom is reading your notes; search finds notes in other languages as it goes.
        </p>
        <div className="needs-card-actions">
          <span />
          <button type="button" className="needs-card-not-now" onClick={() => setOpen(false)}>
            Close
          </button>
        </div>
      </>
    );
  else {
    const retry = status.model === "damaged" || (!!status.failed && status.wanted);
    offering = !retry && !problem && status.model !== "damaged";
    body = (
      <>
        <p className="meaning-card-text">
          {problem ??
            (status.model === "damaged"
              ? "The file for finding notes in other languages is damaged. Get it again."
              : retry
                ? `Couldn't get the file: ${status.failed}.`
                : `Let Pompom understand what your notes mean, not just their words, in any language: better search, Related notes and answers from Ask Pompom. One-time download of a ${MB(status.size)} MB model file; it runs on this computer.`)}
        </p>
        <div className="needs-card-actions">
          <button type="button" className="filing-button" onClick={get}>
            {retry || problem ? "Try again" : "Get it"}
          </button>
          <button type="button" className="needs-card-not-now" onClick={notNow}>
            Not now
          </button>
        </div>
      </>
    );
  }
  return (
    <section
      className={offering ? "filing-card meaning-card is-offer" : "filing-card meaning-card"}
      aria-labelledby="meaning-card-heading"
    >
      <h2 id="meaning-card-heading" className="rail-title">
        {offering ? "Search by meaning (suggested)" : "Search by meaning"}
      </h2>
      {body}
    </section>
  );
}
