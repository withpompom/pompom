// Where the key is used (13 November 2026, through Desk: a friend saved a Claude key and could
// not find where to use it). Once a key is set, Today says once, in this browser, what it is for and
// how to reach it, with Try Ask, which opens the bar ready for a question. Got it or Try Ask puts it
// away here for good; Settings' key row says the same for as long as a key is set.

import { useEffect, useState } from "react";
import { call } from "./api.ts";
import { keysHere } from "./keysHere.ts";

const TOLD = "pompom.key-card.told";

/** The bar's own keys on this computer: Cmd K on a Mac, Ctrl K elsewhere (Claude review). */
const barKeys = () => keysHere("Cmd K");

/** Where Ask is, in the same words on Today and in Settings. */
export const askWhere = () =>
  `Ask Pompom answers your questions from your notes, using Claude: type a question in the bar at the top (${barKeys()}) and choose Ask Pompom.`;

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

/** Opens the bar ready for a question, as "Ask about this" does without a quotation. */
export const tryAsk = () =>
  window.dispatchEvent(new CustomEvent("pompom-ask", { detail: { about: "" } }));

export function KeyCard() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (told()) return;
    const stop = new AbortController();
    void call<{ keySet: boolean }>("provider status", {}, stop.signal).then(
      (s) => {
        if (s.keySet && !told()) setOpen(true);
      },
      () => {},
    );
    return () => stop.abort();
  }, []);
  if (!open) return null;
  const done = () => {
    tell();
    setOpen(false);
  };
  return (
    <section className="filing-card key-card" aria-labelledby="key-card-heading">
      <h2 id="key-card-heading" className="rail-title">
        Your Claude key is set
      </h2>
      <p className="key-card-text">{askWhere()}</p>
      <div className="needs-card-actions">
        <button
          type="button"
          className="filing-button"
          onClick={() => {
            done();
            tryAsk();
          }}
        >
          Try Ask Pompom
        </button>
        <button type="button" className="needs-card-not-now" onClick={done}>
          Got it
        </button>
      </div>
    </section>
  );
}
