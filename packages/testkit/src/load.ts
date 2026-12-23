// Speed checks inside unit tests guard against a change that makes something many times slower;
// the real budgets are timed by the benches on a quiet Mac. When other work keeps every core busy,
// a check's limit is stretched by how far the machine is past its cores, up to four times, so a
// busy Mac does not read as a slow Pompom.
import { availableParallelism, loadavg } from "node:os";

/** How many times to stretch a speed check's limit now: 1 on a quiet machine, at most 4. */
export function busyAllowance(): number {
  const perCore = (loadavg()[0] ?? 0) / availableParallelism();
  return Math.min(4, Math.max(1, perCore));
}
