// What the typing benches share (bench/typing.ts and bench/heavy-work.ts): the budget, the probe
// installed in the page that times each edit, its statistics, and the long note typed in.
import type { Page } from "playwright";

export const BUDGET = { p95: 16.7, max: 100 };

/** A long note, as a person writes them: prose in English and Chinese, headings, lists, tasks, quotes, code. */
export function longNote(bytes: number, dense = false): string {
  const en =
    "World models let a robot plan inside a learned simulator, so its mistakes compound over long horizons unless the model is corrected by what it sees.";
  const zh = "世界模型让机器人在学到的模拟器里规划，所以长时间的误差会累积，除非用看到的东西去修正它。";
  const parts = ["---", "tags: [bench, writing]", "---", "", "# A long note", ""];
  for (let i = 0; Buffer.byteLength(parts.join("\n")) < bytes; i++) {
    parts.push(`## Section ${i + 1}`, "");
    parts.push(`${en} ${zh} See [[World models]] and #research/robots.`, "");
    if (dense) continue;
    parts.push(`${zh}${zh} **Bold words** and *italic ones*, \`inline code\`, ==a highlight==.`, "");
    parts.push(`- An item about ${i}`, `- Another with a [link](https://example.com/${i})`, "");
    parts.push(`- [ ] 14:30 A task for section ${i}`, `- [x] A task that is done`, "");
    parts.push(`> A quote from the field notes, number ${i}.`, "");
    if (i % 3 === 0) parts.push("```python", `print("section ${i}")`, "x = 1 + 2", "```", "");
    parts.push(`${en}`, "");
  }
  return `${parts.join("\n")}\n`;
}

export const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const p = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0;
  return {
    n: s.length,
    p50: p(0.5),
    p95: p(0.95),
    max: s[s.length - 1] ?? 0,
    over: s.filter((x) => x > BUDGET.p95).length,
  };
};

/**
 * Installed in the page: the work each edit costs the page, and how long it took to reach the
 * screen. The work is the main thread's: from the edit's first event until the editor has taken it
 * in (it reads a typed character in a microtask after the input event, and a key it handles itself,
 * such as Backspace, in the key's own event) and the page is laid out; then the frame that shows it,
 * from its first callback (asked for at the event, so before the editor's own measuring) to its end,
 * when a task posted from that callback runs. Under 16.7 ms, the edit fits in the frame after it.
 * The time to the screen also counts the wait for that frame, which depends on when in the 60 Hz
 * cycle the key came, not on the editor; the benchmark sends each key just after a frame, so it is
 * close to one frame whatever the work. `take()` gives the work, the times to the screen, and each
 * edit's window on the clock (from its event to its frame's end, as Date.now() reads it), in order.
 */
export const PROBE = `(() => {
  const work = [];
  const shown = [];
  const when = [];
  let cur = null;
  let waiters = [];
  const begin = (t) => {
    if (cur) return;
    const edit = { t0: performance.now(), stamp: t, handled: null };
    cur = edit;
    requestAnimationFrame(() => {
      const frame = performance.now();
      const ch = new MessageChannel();
      ch.port1.onmessage = () => {
        const end = performance.now();
        const handled = edit.handled === null ? frame : Math.min(edit.handled, frame);
        work.push(handled - edit.t0 + (end - frame));
        shown.push(end - edit.stamp);
        when.push([performance.timeOrigin + edit.stamp, performance.timeOrigin + end]);
        cur = null;
        const w = waiters; waiters = [];
        for (const r of w) r();
      };
      ch.port2.postMessage(0);
    });
  };
  // Taken in: after every listener of the event, the editor's included, and the microtasks they
  // queued; then the page laid out.
  const done = () => queueMicrotask(() => {
    if (!cur) return;
    document.body.getBoundingClientRect();
    cur.handled = performance.now();
  });
  window.addEventListener("keydown", (e) => begin(e.timeStamp), true);
  window.addEventListener("beforeinput", (e) => begin(e.timeStamp), true);
  window.addEventListener("compositionupdate", (e) => begin(e.timeStamp), true);
  window.addEventListener("keydown", done);
  window.addEventListener("input", done);
  window.addEventListener("compositionupdate", done);
  window.__typing = {
    idle: () => cur === null ? Promise.resolve() : new Promise((r) => waiters.push(r)),
    take: () => [work.splice(0, work.length), shown.splice(0, shown.length), when.splice(0, when.length)],
  };
})()`;

export const idle = (page: Page) => page.evaluate("window.__typing.idle()");
