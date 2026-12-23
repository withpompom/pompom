// A search hit in a picture (docs/capture-step5-plan.md, part B item 3): once the note that shows
// the picture opens, the picture is brought into view and the lines that hold the search's words
// are outlined over it in the search highlight's colour for a few seconds, then fade. With no line
// known (an older reading, words found only in the callout), the picture itself is outlined.
import { call } from "../api.ts";

export type Box = [number, number, number, number];

/** How long the outline stays before it fades. */
export const SHOWN_MS = 4_000;
/** How long the picture is waited for: drawn by the editor, then loaded. */
const WAIT_MS = 5_000;

/** The boxes of the picture's lines that hold the words, as fractions of the picture. */
export async function outlineBoxes(path: string, words: string[]): Promise<Box[]> {
  try {
    const r = await call<{ boxes: Box[] }>("picture outline", { path, words });
    return r.boxes;
  } catch {
    return [];
  }
}

/** The outline's marks over a drawn picture, positioned on the picture inside `over`. */
export function drawOutline(over: HTMLElement, img: HTMLElement, boxes: Box[]): HTMLElement {
  const layer = outlineLayer(boxes);
  const place = () => {
    layer.style.left = `${img.offsetLeft}px`;
    layer.style.top = `${img.offsetTop}px`;
    layer.style.width = `${img.offsetWidth}px`;
    layer.style.height = `${img.offsetHeight}px`;
    // On a picture drawn small its lines are close: the ring keeps out of the next line.
    for (const mark of layer.querySelectorAll<HTMLElement>(".pic-outline-line")) {
      const line = Number(mark.dataset.h) * img.offsetHeight;
      mark.style.outlineOffset = `${Math.max(1, Math.min(3, line * 0.2))}px`;
      mark.style.outlineWidth = line < 14 ? "1.5px" : "";
    }
  };
  place();
  // Kept on the picture as it is drawn at another size (the window, the column) (Codex review).
  if (typeof ResizeObserver === "function") {
    const watch = new ResizeObserver(place);
    watch.observe(img);
    new MutationObserver((_, self) => {
      if (layer.isConnected) return;
      watch.disconnect();
      self.disconnect();
    }).observe(over, { childList: true });
  }
  over.append(layer);
  return layer;
}

/** The outline's marks, each line's box as a share of the layer, to lay over a picture. */
export function outlineLayer(boxes: Box[]): HTMLElement {
  const layer = document.createElement("span");
  layer.className = "pic-outline";
  layer.setAttribute("aria-hidden", "true");
  if (boxes.length === 0) layer.classList.add("is-whole");
  // Each mark on its line's box; the ring is drawn a few pixels outside it (styles.css), so it
  // sits around the words at any size rather than on them.
  for (const [x, y, w, h] of boxes) {
    const mark = document.createElement("span");
    mark.className = "pic-outline-line";
    mark.style.left = `${x * 100}%`;
    mark.style.top = `${y * 100}%`;
    mark.style.width = `${w * 100}%`;
    mark.style.height = `${h * 100}%`;
    mark.dataset.h = String(h);
    layer.append(mark);
  }
  return layer;
}

/** Take the outline away: faded, then removed. */
export function fade(layer: HTMLElement) {
  layer.classList.add("is-fading");
  setTimeout(() => layer.remove(), 600);
}

const selector = (path: string) => `.cm-lp-picture[data-path="${CSS.escape(path)}"]`;

/**
 * In the editor under `root`, wait for the picture at `path`, bring it into view and outline the
 * lines holding `words`. Returns a stop, for the note closing or another search opening it.
 */
export function outlinePicture(root: HTMLElement, path: string, words: string[]): () => void {
  let stopped = false;
  let layer: HTMLElement | undefined;
  const timers: ReturnType<typeof setTimeout>[] = [];
  const boxes = outlineBoxes(path, words);
  const started = Date.now();
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let shown = false;
  // A key, a click, a wheel or a touch since the note opened: the page is the user's now, and is
  // never moved again (rule 15); the ring still shows (Claude review).
  let acted = false;
  const act = () => {
    acted = true;
  };
  const events = ["keydown", "pointerdown", "wheel", "touchstart"] as const;
  for (const e of events) addEventListener(e, act, { capture: true, passive: true });
  /** Into the middle of the window, unless it is already wholly in view. */
  const show = (el: HTMLElement) => {
    if (acted) return;
    const r = el.getBoundingClientRect();
    if (r.top >= 0 && r.bottom <= innerHeight) return;
    el.scrollIntoView({
      block: r.height > innerHeight ? "start" : "center",
      behavior: still ? "auto" : "smooth",
    });
  };
  const look = () => {
    if (stopped) return;
    // Of the copies drawn, the one nearest the middle of the window, where the note opened.
    let box: HTMLElement | undefined;
    let best = Number.POSITIVE_INFINITY;
    for (const el of root.querySelectorAll<HTMLElement>(selector(path))) {
      const r = el.getBoundingClientRect();
      const d = Math.abs((r.top + r.bottom) / 2 - innerHeight / 2);
      if (d < best) {
        best = d;
        box = el;
      }
    }
    const img = box?.querySelector<HTMLImageElement>("img");
    // Brought into view at once, so a picture fetched only as it comes into view loads.
    if (box && !shown) {
      shown = true;
      show(box);
    }
    if (!box || !img || !img.complete || img.naturalWidth === 0) {
      if (Date.now() - started < WAIT_MS) timers.push(setTimeout(look, 80));
      return;
    }
    show(img);
    void boxes.then((b) => {
      if (stopped || !box?.isConnected) return;
      layer = drawOutline(box, img, b);
      timers.push(
        setTimeout(() => {
          if (layer) fade(layer);
        }, SHOWN_MS),
      );
    });
  };
  look();
  return () => {
    stopped = true;
    for (const e of events) removeEventListener(e, act, { capture: true });
    for (const t of timers) clearTimeout(t);
    layer?.remove();
  };
}
