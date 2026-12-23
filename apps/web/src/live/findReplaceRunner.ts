// The page's side of the replace worker (findReplace.worker.ts): one worker, made when the bar's
// Replace line first shows, asked in order. If it cannot be made, fails, or does not answer in time,
// it is ended and the same planner runs here on the page instead, so Replace always works.
import type { PlanAnswer, PlanAsk } from "./findReplacePlan.ts";

/** Longer than any plan takes (a half-refused 100 KB note plans in about a quarter second). */
const ANSWER_MS = 15_000;

/** The worker is gone: plan on the page. Unlike an error the planner itself reported. */
class WorkerGone extends Error {}

let worker: Worker | null = null;
let failed = false;
let nextId = 0;
const waiting = new Map<
  number,
  { done: (a: PlanAnswer) => void; fail: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
>();
let here: ((ask: PlanAsk) => PlanAnswer) | null = null;

/** Ends the worker for good, every ask still waiting planned on the page instead. */
function end(w: Worker) {
  w.terminate();
  if (worker === w) worker = null;
  failed = true;
  const asks = [...waiting.values()];
  waiting.clear();
  for (const p of asks) {
    clearTimeout(p.timer);
    p.fail(new WorkerGone());
  }
}

function made(): Worker | null {
  if (worker || failed) return worker;
  try {
    const w = new Worker(new URL("./findReplace.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent) => {
      const { id, answer, error } = e.data as { id: number; answer?: PlanAnswer; error?: string };
      const p = waiting.get(id);
      if (!p) return;
      waiting.delete(id);
      clearTimeout(p.timer);
      if (answer) p.done(answer);
      else p.fail(new Error(error ?? "The replace could not be planned"));
    };
    w.onerror = () => end(w);
    w.onmessageerror = () => end(w);
    worker = w;
  } catch {
    failed = true;
  }
  return worker;
}

async function onPage(ask: PlanAsk): Promise<PlanAnswer> {
  if (!here) {
    const { planner } = await import("./findReplacePlan.ts");
    here = planner();
  }
  return here(ask);
}

/** Reads the note ahead, while the bar waits for a press: the plan then starts from it. */
export function readAhead(text: string) {
  made()?.postMessage({ ask: { kind: "segments", text } });
}

/** Plans in the worker, or on the page when there is none. */
export function plan(ask: PlanAsk): Promise<PlanAnswer> {
  const w = made();
  if (!w) return onPage(ask);
  const id = ++nextId;
  return new Promise<PlanAnswer>((done, fail) => {
    // A worker that never answers (stopped by the browser without an error) is ended.
    const timer = setTimeout(() => end(w), ANSWER_MS);
    waiting.set(id, { done, fail, timer });
    w.postMessage({ id, ask });
  }).catch((e: Error) => {
    if (e instanceof WorkerGone) return onPage(ask);
    throw e;
  });
}
