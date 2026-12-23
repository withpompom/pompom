// Rule 17: pictures never glare in dark mode. Every picture in a note is drawn slightly dimmed in
// dark mode (styles.css, "Beautiful with many pictures"), but one that is mostly light (a page on
// white, a screenshot of a light app, a diagram) is still a bright block on the dark card. Each
// picture's brightness is read once as it loads, from a few pixels, and a light one is marked
// `data-tone="light"`, which the dark styles dim further; it is still full brightness when looked
// at (hover, selected, opened large). A picture from another site, which the page may not read, is
// left as every picture is drawn.
//
// Kept cheap for a note full of pictures (Stream E's review): each address is measured once and
// remembered, so a picture drawn again (an editor widget made again as it scrolls back into view)
// is marked at once from its first load, with no fade; the measuring is a 16 by 16 picture the
// browser scales off the main thread (createImageBitmap), started only when the page is idle.

/** Mean lightness (0 to 1) above which a picture is drawn dimmer in dark mode. */
export const LIGHT_TONE = 0.72;
/** The picture is read at this size: enough for its overall lightness, nothing more. */
const SIDE = 16;
/** Addresses measured, and what was found; the oldest forgotten past this many. A picture's address
 * is its vault path and a key (api.ts, fileHref), with no version in it, so a picture replaced at the
 * same path (a recapture, an edited screenshot) keeps its first tone until the page reloads: only how
 * dim it is in dark mode (decided 5 December 2026). */
const REMEMBERED = 2000;
const tones = new Map<string, "light" | "">();

let canvas: HTMLCanvasElement | undefined;

/** The mean lightness of a small picture's pixels, transparent parts counted as the dark card
 * behind them; undefined when it cannot be read. */
function lightness(source: CanvasImageSource): number | undefined {
  canvas ??= document.createElement("canvas");
  canvas.width = SIDE;
  canvas.height = SIDE;
  const c = canvas.getContext("2d", { willReadFrequently: true });
  if (!c) return undefined;
  c.clearRect(0, 0, SIDE, SIDE);
  c.drawImage(source, 0, 0, SIDE, SIDE);
  const d = c.getImageData(0, 0, SIDE, SIDE).data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) {
    // Relative lightness from sRGB, weighted by how opaque the pixel is.
    const [r = 0, g = 0, b = 0, a = 0] = d.subarray(i, i + 4);
    sum += (((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255) * a) / 255;
  }
  return sum / (SIDE * SIDE);
}

/** Whether reading failed because the page may not read the picture (another site's). */
const refused = (e: unknown) => e instanceof DOMException && e.name === "SecurityError";

/** The picture's lightness: "unread" when the page may not read it (another site's picture),
 * undefined when it could not be read this time (not decoded yet, say). */
export async function toneOf(img: HTMLImageElement): Promise<number | "unread" | undefined> {
  if (!img.naturalWidth || !img.naturalHeight) return undefined;
  if (typeof createImageBitmap === "function") {
    try {
      const small = await createImageBitmap(img, {
        resizeWidth: SIDE,
        resizeHeight: SIDE,
        resizeQuality: "low",
      });
      try {
        return lightness(small);
      } finally {
        small.close();
      }
    } catch (e) {
      // Another site's picture: the page may not read it, and never will. Drawn, it marked the
      // shared canvas as unreadable for good, so a new one is made for the next picture (Gemini's
      // review of Q2, 10 December 2026: one such picture ended dimming for the rest of the session).
      if (refused(e)) {
        canvas = undefined;
        return "unread";
      }
      // Any other failure (an SVG with no size of its own, resize options a browser lacks): the
      // canvas below may still read it.
    }
  }
  try {
    return lightness(img);
  } catch (e) {
    if (!refused(e)) return undefined;
    canvas = undefined;
    return "unread";
  }
}

function apply(img: HTMLImageElement, tone: "light" | ""): void {
  if (tone) img.dataset.tone = tone;
  else delete img.dataset.tone;
}

function remember(src: string, tone: "light" | ""): void {
  tones.delete(src);
  tones.set(src, tone);
  if (tones.size > REMEMBERED) tones.delete(tones.keys().next().value as string);
}

/** Pictures waiting for their address to be measured: each is marked once it is. */
const waiting = new Map<string, Set<HTMLImageElement>>();

async function measure(src: string): Promise<void> {
  const imgs = waiting.get(src) ?? new Set<HTMLImageElement>();
  // One still showing this address: a picture whose address changed while it waited is not
  // measured, so its new picture's tone is never remembered under the old address.
  const img = [...imgs].find((one) => (one.currentSrc || one.src) === src);
  const tone = img ? await toneOf(img) : undefined;
  waiting.delete(src);
  // Not read this time: left unmarked, so the next load tries again.
  if (tone === undefined) return;
  const t = tone !== "unread" && tone > LIGHT_TONE ? "light" : "";
  remember(src, t);
  // Each still showing the picture measured (an address may have changed meanwhile).
  for (const one of imgs) if ((one.currentSrc || one.src) === src) apply(one, t);
}

const whenIdle: (f: () => void) => void =
  typeof requestIdleCallback === "function"
    ? (f) => requestIdleCallback(f)
    : (f) => setTimeout(f, 200);

function loaded(img: HTMLImageElement): void {
  const src = img.currentSrc || img.src;
  if (!src) return;
  const known = tones.get(src);
  if (known !== undefined) {
    apply(img, known);
    return;
  }
  const already = waiting.get(src);
  if (already) {
    already.add(img);
    return;
  }
  waiting.set(src, new Set([img]));
  whenIdle(() => void measure(src));
}

/** Marks each note picture as it loads, for as long as the page is open. */
export function watchPictureTone(): void {
  document.addEventListener(
    "load",
    (e) => {
      const t = e.target;
      if (t instanceof HTMLImageElement && t.classList.contains("pic")) loaded(t);
    },
    true,
  );
}
