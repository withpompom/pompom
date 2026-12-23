// The open note's day and this Mac's day, read by what draws tasks and by the editor's own tick.
import { Facet } from "@codemirror/state";

/** The day a daily note is for, so a task's time there can show late; none for other notes. */
export const noteDay = Facet.define<string, string | undefined>({ combine: (v) => v[0] });

/** Today on this Mac's clock, YYYY-MM-DD. */
export function todayIs(): string {
  const n = new Date();
  const p = (x: number) => String(x).padStart(2, "0");
  return `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}`;
}
