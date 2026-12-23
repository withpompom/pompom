// A note an agent made, said under its title as one blue dashed line with Undo (30 November
// 2026): "Written by Claude · Undo", in the agent's colour and lines as the properties line beside
// it (the visual rule), shown while the note is as the agent left it (`note made-by`). Undo is the
// agent's change undone (rule 5: name attached, one-click undo). Ordinary text with a button, read
// in its place: never a live region, so it never interrupts.

import { useLayoutEffect, useState } from "react";
import { holdNextShift } from "./keepPlace.ts";

export function AgentNoteLine({
  by,
  held,
  undo,
}: {
  by: string;
  /** Whether the place is held as the line comes: written in or scrolled since the note opened. */
  held: () => boolean;
  /** Undoes the agent's change; a reason when it was not undone. */
  undo: () => Promise<string | undefined>;
}) {
  const [putting, setPutting] = useState(false);
  const [said, setSaid] = useState<string>();
  // Drawn after the note: the words below keep their place on screen when the page has moved.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the line comes
  useLayoutEffect(() => {
    if (held()) holdNextShift();
  }, []);
  const onUndo = async () => {
    if (putting) return;
    setPutting(true);
    setSaid(undefined);
    const reason = await undo();
    setPutting(false);
    if (reason) setSaid(reason);
  };
  return (
    <div className="agent-properties agent-note">
      <p className="agent-properties-line">
        <span className="agent-properties-words">Written by {by}</span>
        <span aria-hidden="true"> · </span>
        <button
          type="button"
          className={`agent-properties-undo${putting ? " is-putting" : ""}`}
          title={`Undo: take away the note ${by} wrote`}
          aria-disabled={putting || undefined}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void onUndo()}
        >
          {putting ? "Undoing…" : "Undo"}
        </button>
      </p>
      {said ? <p className="agent-properties-refused">{said}</p> : null}
    </div>
  );
}
