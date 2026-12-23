// A screen's load that Pompom did not answer, its first or a refresh of what is shown, is asked
// again by itself (a refresh every 30 s at most while the server is away), and says so meanwhile,
// never left on "Opening…" or a wrong answer (7 December 2026, through Desk, after an outside
// review found Today stuck on "Opening…" when its first ask failed; test/whiskers/screens/
// fail-walk.test.ts walks every screen). Asked again 1 s, 2 s, 4 s ... up to 30 s apart, counted
// for one thing on screen (a day, a folder): another starts again from the first wait. A vault
// change or the feed coming back asks at once, as it always did. Any other refusal (a folder that
// is not there) is the screen's to say, and is not asked again by itself.
import { useCallback, useEffect, useRef, useState } from "react";
import { CommandFailed } from "./api.ts";

export const NOT_ANSWERING = "Pompom is not answering just now. Trying again…";

export interface Again {
  /** Changes on each new try: put it in the load's dependencies. */
  attempt: number;
  /** Set while the thing on screen now failed: its words, for the screen's status line. */
  failed: string | undefined;
  /** Call from the load's failure. True: it is asked again by itself; false: another refusal. */
  missed: (e: unknown) => boolean;
  /** Call from the load's success. */
  answered: () => void;
  /** Try again now: the line's button. */
  now: () => void;
  /** Call as a load starts: a try still waiting is not made as well (no second request). */
  asking: () => void;
}

export function useAgain(key: string): Again {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState<{ key: string; words: string }>();
  const count = useRef({ key, n: 0 });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  // A try pending for the thing on screen before is not made for the one there now.
  // biome-ignore lint/correctness/useExhaustiveDependencies: cleared when the key changes
  useEffect(() => clearTimeout(timer.current), [key]);
  const missed = useCallback(
    (e: unknown) => {
      if (e instanceof DOMException && e.name === "AbortError") return false;
      clearTimeout(timer.current);
      if (e instanceof CommandFailed && e.code !== "unavailable") {
        // A real answer after a miss: the screen says it, not "not answering".
        count.current = { key, n: 0 };
        setFailed(undefined);
        return false;
      }
      const n = count.current.key === key ? count.current.n : 0;
      count.current = { key, n: n + 1 };
      setFailed({ key, words: NOT_ANSWERING });
      timer.current = setTimeout(() => setAttempt((a) => a + 1), Math.min(30_000, 1000 * 2 ** n));
      return true;
    },
    [key],
  );
  const answered = useCallback(() => {
    clearTimeout(timer.current);
    count.current = { key, n: 0 };
    setFailed(undefined);
  }, [key]);
  const now = useCallback(() => {
    clearTimeout(timer.current);
    setAttempt((a) => a + 1);
  }, []);
  const asking = useCallback(() => clearTimeout(timer.current), []);
  return {
    attempt,
    failed: failed?.key === key ? failed.words : undefined,
    missed,
    answered,
    now,
    asking,
  };
}

/** The line a screen shows in place of its content while it waits for Pompom to answer again. */
export function NotAnswering({ again }: { again: Again }) {
  return (
    <div className="status" role="status" data-testid="not-answering">
      <p>{again.failed}</p>
      <button type="button" className="text-button" onClick={again.now}>
        Try again now
      </button>
    </div>
  );
}
