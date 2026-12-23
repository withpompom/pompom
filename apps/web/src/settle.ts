/**
 * When the page has settled: the signal Whiskers' checks wait on instead of a fixed wait
 * (docs/hand-checks-plan.md, section 3). Work that will change what is drawn after a pause (the
 * editor's render after typing stops, the note page's measuring) holds the page while it is
 * pending, and lets go when done. `window.pompomSettled()` resolves once nothing is held, no save
 * is in flight, the fonts are ready and every picture in view has loaded, over two quiet frames;
 * past its deadline it fails, naming what was still pending, so a check never passes by waiting.
 */

const held = new Map<string, number>();

/** A piece of pending work, held once however often it is asked for, and let go once. */
export class Hold {
  private on = false;
  constructor(readonly name: string) {}
  /** Holds the page, if not already held by this. */
  hold(): void {
    if (this.on) return;
    this.on = true;
    held.set(this.name, (held.get(this.name) ?? 0) + 1);
  }
  /** Lets go, if held by this. */
  release(): void {
    if (!this.on) return;
    this.on = false;
    const n = (held.get(this.name) ?? 1) - 1;
    if (n > 0) held.set(this.name, n);
    else held.delete(this.name);
  }
}

/** The names of the work holding the page now, for a failure's message. */
export function pending(): string[] {
  return [...held.keys()].sort();
}

/**
 * What else keeps the page unsettled: a save in flight, fonts loading, a picture in view loading;
 * with `saved`, also a save still waiting its turn after typing (about a second), for checks of
 * the file on disk. Without it, a save may land during a later step, which must move nothing.
 */
function busy(doc: Document, saved: boolean): string[] {
  const out: string[] = [];
  if (doc.querySelector(".live-saving")) out.push("saving");
  if (saved && doc.querySelector(".live-editing")) out.push("save waiting");
  if (doc.fonts && doc.fonts.status !== "loaded") out.push("fonts");
  const h = doc.defaultView?.innerHeight ?? 0;
  for (const img of doc.querySelectorAll("img")) {
    if (img.complete) continue;
    const r = img.getBoundingClientRect();
    if (r.bottom >= 0 && r.top <= h) {
      out.push("pictures");
      break;
    }
  }
  return out;
}

/** Resolves when the page has settled (above); rejects past `deadlineMs`, naming what was pending. */
export function settled(deadlineMs = 10_000, win: Window = window, saved = false): Promise<void> {
  const start = performance.now();
  return new Promise((resolve, reject) => {
    let quiet = 0;
    const frame = () => {
      const now = [...pending(), ...busy(win.document, saved)];
      quiet = now.length ? 0 : quiet + 1;
      // Two quiet frames in a row: a measure pass asked for in the first has run by the second.
      if (quiet >= 2) return resolve();
      if (performance.now() - start > deadlineMs)
        return reject(new Error(`Not settled after ${deadlineMs} ms: ${now.join(", ")}`));
      win.requestAnimationFrame(frame);
    };
    win.requestAnimationFrame(frame);
  });
}

/** Installs `window.pompomSettled`, as `pompomShowRender` is: cheap, and used only by checks. */
export function installSettled(win: Window = window): void {
  (
    win as unknown as {
      pompomSettled?: (ms?: number, opts?: { saved?: boolean }) => Promise<void>;
    }
  ).pompomSettled = (ms, opts) => settled(ms, win, !!opts?.saved);
}
