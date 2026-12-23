// Settings' Needs you row for a missing AGENTS note (docs/agent-guidelines-plan.md, section 6):
// shown only while the note is missing, with one way back for each state.
import { useEffect, useState } from "react";
import { CommandFailed, call } from "./api.ts";
import { type Notice, restoreDeleted } from "./fileActions.ts";
import { GUIDELINES_FILE } from "./guidelines.ts";

/** Where `settings show` says the AGENTS note is. */
export type GuidelinesState = "here" | { spelled: string } | { trash: string } | "missing";

const MISSING =
  "Your Guidelines note (AGENTS.md) is missing, so AI agents cannot see your instructions.";
const THERE = "Your Guidelines note is back.";

export function GuidelinesNeed({
  state,
  onChanged,
}: {
  state: GuidelinesState | undefined;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | undefined>();
  // The Trash's own privacy question, when putting it back would make a private note public.
  const [ask, setAsk] = useState<Notice["question"]>();
  // What the row said belongs to the state it was said in.
  const seen = JSON.stringify(state ?? null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: cleared on a change of state
  useEffect(() => {
    setSaid(undefined);
    setAsk(undefined);
  }, [seen]);
  if (state === undefined || state === "here") return null;

  const act = async (run: () => Promise<Notice | undefined | unknown>) => {
    if (busy) return;
    setBusy(true);
    setSaid(undefined);
    setAsk(undefined);
    try {
      const n = await run();
      const q = (n as Notice | undefined)?.question;
      if (q) setAsk(q);
      else onChanged();
    } catch (e) {
      // It appeared meanwhile (Finder, a sync): nothing is overwritten or made beside it, the row
      // says so and goes at the next look (section 6; Claude review, 10 November 2026: a put-back
      // refused because the path is taken says `refused` with the path).
      const there =
        e instanceof CommandFailed &&
        (e.code === "conflict" || e.code === "refused") &&
        e.data.path === GUIDELINES_FILE;
      setSaid(there ? THERE : e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const spelled = typeof state === "object" && "spelled" in state ? state.spelled : undefined;
  const trash = typeof state === "object" && "trash" in state ? state.trash : undefined;
  return (
    <li className="settings-needs-guidelines">
      <span>
        {spelled !== undefined
          ? `Your Guidelines note is named ${spelled}, so AI tools cannot find it.`
          : MISSING}
      </span>{" "}
      {said === THERE ? null : ask ? (
        <span className="settings-needs-ask" role="alert">
          <span className="edit-notice">{ask.message}</span>{" "}
          <button
            type="button"
            className="settings-button"
            disabled={busy}
            onClick={() => void act(ask.run)}
          >
            {ask.answer}
          </button>{" "}
          <button
            type="button"
            className="settings-button"
            disabled={busy}
            onClick={() => setAsk(undefined)}
          >
            Keep it in the Trash
          </button>
        </span>
      ) : spelled !== undefined ? (
        <button
          type="button"
          className="settings-button"
          disabled={busy}
          onClick={() =>
            void act(() =>
              call("note rename", { note: spelled, name: GUIDELINES_FILE.replace(/\.md$/, "") }),
            )
          }
        >
          Rename it to {GUIDELINES_FILE}
        </button>
      ) : trash !== undefined ? (
        <button
          type="button"
          className="settings-button"
          disabled={busy}
          onClick={() => void act(() => restoreDeleted(trash, undefined, GUIDELINES_FILE))}
        >
          Put it back
        </button>
      ) : (
        <button
          type="button"
          className="settings-button"
          disabled={busy}
          onClick={() => void act(() => call("guidelines make", {}))}
        >
          Make it again
        </button>
      )}
      {said ? (
        // Its coming back is good news, said in ink; a problem keeps the problem's colour.
        <span className={said === THERE ? "edit-notice is-said" : "edit-notice"}> {said}</span>
      ) : null}
    </li>
  );
}
