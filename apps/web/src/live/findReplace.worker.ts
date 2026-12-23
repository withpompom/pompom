// The find bar's replace worker (docs/find-replace-plan.md, step 7): reads the note and plans
// Replace off the page's own thread, keeping the last note read, so neither the press nor the keys
// wait for the parse. Never runs a pattern: its hits come from the pattern worker (findPattern.ts).
import { type PlanAsk, planner } from "./findReplacePlan.ts";

const scope = self as unknown as {
  postMessage(m: unknown): void;
  onmessage: ((e: MessageEvent) => void) | null;
};
const plan = planner();
scope.onmessage = (e) => {
  const { id, ask } = e.data as { id?: number; ask: PlanAsk };
  try {
    const answer = plan(ask);
    // Read ahead (no id): nothing to answer.
    if (id !== undefined) scope.postMessage({ id, answer });
  } catch (error) {
    if (id !== undefined) scope.postMessage({ id, error: String(error) });
  }
};
