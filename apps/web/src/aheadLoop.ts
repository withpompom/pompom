// Drawings nobody waits for (diagrams drawn ahead, the print copy's), one at a time, each begun only
// in an idle moment once writing has been quiet, asked again at the last moment (rule 15). Kept apart
// from the page so its order can be checked with a stub drawer (aheadLoop.test.ts).

/** What became of one drawing asked for. */
export type Drawn = "drawn" | "put-off" | "stop";

export interface AheadLoop<S> {
  /** The next source wanted now, or undefined when none is. Asked once per drawing made. */
  next: () => string | undefined;
  /** How long until writing has been quiet long enough: 0 when it has. */
  wait: () => number;
  /** Run in an idle moment; returns how to cancel. */
  idle: (run: () => void) => () => void;
  /** The theme to draw in, read as each drawing is begun (a switch mid-way follows the screen). */
  shade: () => S;
  /**
   * Draw one source in one theme. "put-off": a key came at the last moment, so it was not drawn and
   * is asked for again, the same one, next time; "stop": nothing more can be drawn (no drawer).
   */
  draw: (source: string, shade: S) => Promise<Drawn>;
  /** None is wanted now (next() gave undefined): the run has ended. */
  done?: () => void;
  /** A timer, for the tests. */
  later?: (run: () => void, ms: number) => () => void;
}

/** Start a run; returns how to stop it. */
export function aheadLoop<S>(o: AheadLoop<S>): () => void {
  const later =
    o.later ??
    ((run: () => void, ms: number) => {
      const id = setTimeout(run, ms);
      return () => clearTimeout(id);
    });
  let stopped = false;
  let cancel: (() => void) | null = null;
  /** A source picked and put off at the last moment: drawn before any other, never picked again. */
  let held: string | undefined;
  const step = () => {
    cancel = null;
    if (stopped) return;
    const quiet = o.wait();
    if (quiet > 0) {
      cancel = later(step, quiet);
      return;
    }
    cancel = o.idle(() => {
      cancel = null;
      if (stopped) return;
      if (o.wait() > 0) return step();
      const source = held ?? o.next();
      held = undefined;
      if (source === undefined) {
        o.done?.();
        return;
      }
      void o.draw(source, o.shade()).then(
        (r) => {
          if (r === "put-off") held = source;
          if (r === "stop") stopped = true;
          step();
        },
        () => step(),
      );
    });
  };
  step();
  return () => {
    stopped = true;
    cancel?.();
  };
}

/**
 * A list walked once, in order: each source given at most once, those already drawn passed by, and
 * no more than `most` given in all.
 */
export function walkOnce(
  sources: readonly string[],
  drawnAlready: (s: string) => boolean,
  most = Number.POSITIVE_INFINITY,
): () => string | undefined {
  let i = 0;
  let given = 0;
  return () => {
    while (i < sources.length && drawnAlready(sources[i] as string)) i++;
    if (given >= most || i >= sources.length) return undefined;
    given++;
    return sources[i++];
  };
}
