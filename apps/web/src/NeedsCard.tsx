// Today's Needs you card (docs/needs-you-plan.md, "What the user will see" 2): in the rail, once per new
// thing in Settings' strip, in the strip's own words, with one link to it and Not now. It only
// tells and links; every action stays in the strip. The safe address has its own card here.

import { useEffect, useState, useSyncExternalStore } from "react";
import { needsShown, onNeeds, type WaitingThing } from "./needsStore.ts";

const SEEN = "pompom.needs.seen";
const MOST_SEEN = 50;
const MOST_LINES = 3;

function readSeen(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(SEEN) ?? "[]");
    return Array.isArray(v) ? v.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
}
function writeSeen(keys: string[]) {
  try {
    localStorage.setItem(SEEN, JSON.stringify(keys.slice(-MOST_SEEN)));
  } catch {
    // No storage here: the card tells each thing again next time, which is all that is lost.
  }
}

/** The things this browser has not yet told, the safe address apart; keys gone are forgotten. */
export function newThings(things: WaitingThing[], seen: string[]): [WaitingThing[], string[]] {
  const here = new Set(things.map((t) => t.key));
  const kept = seen.filter((k) => here.has(k));
  const told = new Set(kept);
  return [things.filter((t) => t.kind !== "safe-address" && !told.has(t.key)), kept];
}

export function NeedsCard() {
  const things = useSyncExternalStore(onNeeds, needsShown);
  const [seen, setSeen] = useState(readSeen);
  const [fresh, kept] = things ? newThings(things, seen) : [[], seen];
  // A thing that left the list is forgotten as told, so if it comes back it is new again.
  useEffect(() => {
    if (things && kept.length !== seen.length) {
      writeSeen(kept);
      setSeen(kept);
    }
  }, [things, kept, seen]);
  if (!fresh.length) return null;
  const told = () => {
    const keys = [...kept, ...fresh.map((t) => t.key)];
    writeSeen(keys);
    setSeen(keys);
  };
  const more = fresh.length - MOST_LINES;
  return (
    <section className="filing-card needs-card" aria-labelledby="needs-card-heading">
      <h2 id="needs-card-heading" className="rail-title">
        Needs you
      </h2>
      <ul className="needs-card-lines">
        {fresh.slice(0, MOST_LINES).map((t) => (
          <li key={t.key}>{t.words}</li>
        ))}
        {more > 0 ? <li className="needs-card-more">and {more} more</li> : null}
      </ul>
      <div className="needs-card-actions">
        {/* biome-ignore lint/a11y/useValidAnchor: a real link to the strip; following it counts as told */}
        <a href="#/settings/needs" onClick={told}>
          Open in Settings
        </a>
        <button type="button" className="needs-card-not-now" onClick={told}>
          Not now
        </button>
      </div>
    </section>
  );
}
