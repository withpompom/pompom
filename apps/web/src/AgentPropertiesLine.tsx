// A change an agent made to the note's properties, shown under the title as one blue dashed line
// with Undo, since the raw properties are hidden (docs/props-agent-line-plan.md, "What the user sees").
// Ordinary text with a button, read in its place: never a live region, so it never interrupts.

import { useLayoutEffect, useRef, useState } from "react";
import { holdNextShift, roomToHold } from "./keepPlace.ts";
import { fieldsOf, fullWords, lineWords } from "./live/agentProperties.ts";
import type { AgentProperties, PropertiesAnswer, PropertiesAsk } from "./live/LiveEditor.tsx";

export function AgentPropertiesLine({
  shown,
  hold,
  heldNow,
  undo,
}: {
  shown: AgentProperties;
  /**
   * Drawn at rest, not as the note opens: the words below keep their place on screen as the line
   * comes and goes, and where the page cannot scroll to keep it, the line waits for a later
   * reading or the next opening (docs/props-agent-line-plan.md, section 3).
   */
  hold: boolean;
  /**
   * Whether the place is held now, as the line goes: written in or scrolled since its reading came
   * (Codex recheck), when no later reading has said so yet. The reading's own `hold` otherwise.
   */
  heldNow?: () => boolean;
  undo: (ask: PropertiesAsk) => Promise<PropertiesAnswer> | undefined;
}) {
  const box = useRef<HTMLDivElement>(null);
  /** The reading whose line had no room to be drawn with the place held. */
  const [waits, setWaits] = useState<AgentProperties>();
  /** The room a line that went keeps, where holding the words by scrolling was not possible. */
  const [room, setRoom] = useState<number>();
  const [state, setState] = useState<{
    for: AgentProperties;
    putting: boolean;
    said?: string;
    gone?: boolean;
  }>({
    for: shown,
    putting: false,
  });
  // A new reading starts afresh.
  const now = state.for === shown ? state : { for: shown, putting: false };
  const drawn = Boolean(shown.changes.length && shown.since && !now.gone && waits !== shown);
  /** Whether the line was on the page at the last layout: only its coming and going is held. */
  const wasDrawn = useRef(false);
  // Before the frame is painted: the text below is held where it was, or the line waits. Never as
  // the page leaves (an unmount), and not for a new reading of a line already there.
  useLayoutEffect(() => {
    const was = wasDrawn.current;
    wasDrawn.current = drawn;
    if (drawn === was || !(drawn ? hold : (heldNow?.() ?? hold))) return;
    if (drawn) {
      const el = box.current;
      if (!el) return;
      const by = el.offsetHeight + Number.parseFloat(getComputedStyle(el).marginBottom || "0");
      if (!roomToHold(by)) {
        wasDrawn.current = false;
        setWaits(shown);
        return;
      }
    }
    holdNextShift();
  }, [drawn, hold, heldNow, shown]);
  // Gone, but its room kept until the note is next opened: the page could not scroll up to hold
  // the words (Codex review). A new change by an agent draws the line in its place.
  if (!drawn && room)
    return <div className="agent-properties-room" style={{ height: room }} aria-hidden="true" />;
  if (!drawn || !shown.since) return null;
  const since = shown.since;
  const full = fullWords(shown.changes);
  const said = now.said ?? shown.refused;
  const onUndo = async () => {
    if (now.putting) return;
    setState({ for: shown, putting: true });
    const answer = await (undo({
      fields: fieldsOf(shown.changes),
      changes: shown.changes,
      base: shown.base,
      since,
    }) ?? { ok: false, message: "The note is not ready yet. Try again in a moment." });
    // Done: the line goes at once. Redrawn: the next reading says what shows. A reason stays
    // under the line.
    // Gone at once, held in place by scrolling; where the page is too near its top to scroll up
    // that far, its room stays until the note is next opened (Codex review), so nothing jumps.
    const el = box.current;
    const by = el
      ? el.offsetHeight + Number.parseFloat(getComputedStyle(el).marginBottom || "0")
      : 0;
    if (answer?.ok && (heldNow?.() ?? hold) && window.scrollY < by) setRoom(by);
    setState(
      answer?.ok
        ? { for: shown, putting: false, gone: true }
        : answer?.message
          ? { for: shown, putting: false, said: answer.message }
          : { for: shown, putting: false },
    );
  };
  return (
    <div className="agent-properties" ref={box}>
      <p className="agent-properties-line">
        <span className="agent-properties-words" title={full}>
          {lineWords(shown.changes)}
        </span>
        <span aria-hidden="true"> · </span>
        {/* The same button while it puts back, so a keyboard's focus stays on it. */}
        <button
          type="button"
          className={`agent-properties-undo${now.putting ? " is-putting" : ""}`}
          title={full}
          disabled={Boolean(shown.refused)}
          aria-disabled={now.putting || undefined}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void onUndo()}
        >
          {now.putting ? "Putting back…" : "Undo"}
        </button>
      </p>
      {said ? <p className="agent-properties-refused">{said}</p> : null}
    </div>
  );
}
