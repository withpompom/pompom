// The pictures of a note, large: zoom, move about, step from one to the next, rotate, copy, open
// the original. An overlay on the note, not a screen of its own. Only the vault's own pictures:
// one from the web is never loaded, here as anywhere.

import {
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { countOpen } from "./atHand.ts";
import { copyPicture } from "./copyPicture.ts";
import {
  ActualSize,
  ChevronLeft,
  ChevronRight,
  Close,
  Copy,
  External,
  Fit,
  Rotate,
  ZoomIn,
  ZoomOut,
} from "./icons.tsx";
import { type Box, fade, outlineLayer, SHOWN_MS } from "./live/pictureOutline.ts";
import { parseRoute } from "./route.ts";

export interface ViewerPicture {
  /** The picture's address, from the server. */
  src: string;
  /** Its file name, shown under it. */
  name: string;
  alt?: string;
  /** Mermaid's cleaned SVG, kept in the page rather than loaded as an image. */
  diagram?: SVGSVGElement;
  /**
   * The lines a search found its words in, as fractions of the picture, outlined over it for a few
   * seconds (docs/capture-step5-plan.md, part B item 3); empty to ring the whole picture.
   */
  outline?: Box[];
}

/** A search's outline over the picture in the viewer: drawn once, then faded. */
function ViewerOutline({ boxes, style }: { boxes: Box[]; style: CSSProperties }) {
  const ref = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: drawn once for the picture shown
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const layer = outlineLayer(boxes);
    el.replaceChildren(layer);
    const t = setTimeout(() => fade(layer), SHOWN_MS);
    return () => clearTimeout(t);
  }, []);
  return <div ref={ref} className="viewer-outline" aria-hidden="true" style={style} />;
}

/**
 * More pictures after the last one given, for a folder's grid that has not loaded them all
 * (docs/note-files-plan.md, section 13.1): each call gives the next ones, [] at the true end. The
 * viewer asks at its last picture and stops asking once closed (`signal`).
 */
export type MorePictures = (signal: AbortSignal) => Promise<ViewerPicture[]>;

let shown: { pictures: ViewerPicture[]; index: number; more?: MorePictures } | null = null;
const listeners = new Set<() => void>();
const set = (v: typeof shown) => {
  shown = v;
  for (const f of listeners) f();
};

/** Open the viewer on these pictures, at one of them; `more` gives those after the last. */
export function showPictures(pictures: ViewerPicture[], index: number, more?: MorePictures) {
  if (pictures.length)
    set({
      pictures,
      index: Math.max(0, Math.min(index, pictures.length - 1)),
      ...(more ? { more } : {}),
    });
}

/** Open a diagram already cleaned by Mermaid's drawing path. */
export function showDiagram(svg: SVGSVGElement) {
  showPictures([{ src: "", name: "Diagram", diagram: svg.cloneNode(true) as SVGSVGElement }], 0);
}

/** A picture's file name, from its address on the server (/file/<path>?k=...). */
export function nameFromSrc(src: string): string {
  try {
    const path = new URL(src, location.href).pathname;
    return decodeURIComponent(path.slice(path.lastIndexOf("/") + 1));
  } catch {
    return src;
  }
}

/** The vault path a picture's address on the server names (/file/<path>?k=...), if it is one. */
export function vaultPathOf(src: string): string | undefined {
  if (!src) return undefined;
  try {
    const url = new URL(src, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith("/file/")) return undefined;
    return url.pathname.slice("/file/".length).split("/").map(decodeURIComponent).join("/");
  } catch {
    return undefined;
  }
}

/** How long the edge arrows and the count stay after the pointer stops (20 November 2026). */
export const CHROME_MS = 1500;
/** How far two fingers move sideways on a trackpad before the picture steps, in wheel pixels. */
const SWIPE_PX = 80;
/** The quiet that ends one swipe, so a flick's momentum steps once. */
const SWIPE_END_MS = 220;

const MIN = 0.05;
const MAX = 16;
const clamp = (s: number) => Math.min(MAX, Math.max(MIN, s));

export function ImageViewer() {
  const state = useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => shown,
  );
  return state ? (
    <Viewer key="viewer" given={state.pictures} start={state.index} more={state.more} />
  ) : null;
}

function Viewer({
  given,
  start,
  more,
}: {
  given: ViewerPicture[];
  start: number;
  more?: MorePictures | undefined;
}) {
  const [index, setIndex] = useState(start);
  // The pictures so far, with those `more` has given since; `ended` once it has none left.
  const [pictures, setPictures] = useState(given);
  const [ended, setEnded] = useState(!more);
  const [asking, setAsking] = useState(false);
  const asked = useRef<Promise<number> | undefined>(undefined);
  const stop = useRef(new AbortController());
  useEffect(() => () => stop.current.abort(), []);
  /** Ask for the next pictures; resolves to how many came. One question at a time. */
  const askMore = useCallback((): Promise<number> => {
    if (ended || !more) return Promise.resolve(0);
    asked.current ??= (async () => {
      setAsking(true);
      try {
        const got = await more(stop.current.signal);
        if (stop.current.signal.aborted) return 0;
        if (got.length === 0) setEnded(true);
        else setPictures((p) => [...p, ...got]);
        return got.length;
      } catch {
        // Not reached this time: Next stays, to ask again.
        return 0;
      } finally {
        asked.current = undefined;
        if (!stop.current.signal.aborted) setAsking(false);
      }
    })();
    return asked.current;
  }, [ended, more]);
  const atLast = index === pictures.length - 1;
  // At the last picture loaded, the next ones are asked for at once, so Next rarely waits.
  useEffect(() => {
    if (atLast) void askMore();
  }, [atLast, askMore]);
  const [natural, setNatural] = useState<{ w: number; h: number } | undefined>();
  const [view, setView] = useState({ scale: 1, x: 0, y: 0, turn: 0, fitted: true });
  const [notice, setNotice] = useState<string>();
  const stage = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const before = useRef<Element | null>(document.activeElement);
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | undefined>(undefined);
  /**
   * Whether the last press began on the picture. The stage holds the pointer from then on, so the
   * click that ends it, a drag's end or a click on the picture, comes as the stage's own.
   */
  const pressedPicture = useRef(false);
  const picture = pictures[index] as ViewerPicture;

  // A picture of the vault opened large counts as an open of it after 5 seconds in front, like a
  // note (docs/at-hand-plan.md, section 3); a diagram or a picture from elsewhere does not.
  const vaultPath = vaultPathOf(picture.src);
  useEffect(() => {
    if (!vaultPath) return;
    // The note the viewer is over keeps its own At hand answer.
    const c = countOpen("file", vaultPath, () => {
      const r = parseRoute(location.hash);
      return r.screen === "note" ? r.path : undefined;
    });
    return c.stop;
  }, [vaultPath]);

  const close = useCallback(() => {
    set(null);
    (before.current as HTMLElement | null)?.focus?.();
  }, []);

  /** The scale that fits the picture in the window, turned as it is; never larger than its size. */
  const fitScale = useCallback(
    (turn = view.turn) => {
      const el = stage.current;
      if (!el || !natural) return 1;
      const sideways = turn % 180 !== 0;
      const w = sideways ? natural.h : natural.w;
      const h = sideways ? natural.w : natural.h;
      return Math.min(1, (el.clientWidth - 48) / w, (el.clientHeight - 48) / h);
    },
    [natural, view.turn],
  );

  const fit = useCallback(
    (turn = view.turn) => setView({ scale: fitScale(turn), x: 0, y: 0, turn, fitted: true }),
    [fitScale, view.turn],
  );

  /**
   * Zoom to a scale, or by a factor of the current one, keeping the point under the pointer (or
   * the middle) where it is. Worked from the latest scale, so quick wheel turns add up.
   */
  const zoomTo = useCallback(
    (next: number | ((scale: number) => number), at?: { x: number; y: number }) => {
      const el = stage.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const px = at ? at.x - (r.left + r.width / 2) : 0;
      const py = at ? at.y - (r.top + r.height / 2) : 0;
      setView((v) => {
        const s = clamp(typeof next === "function" ? next(v.scale) : next);
        const k = s / v.scale;
        return { ...v, scale: s, x: px - (px - v.x) * k, y: py - (py - v.y) * k, fitted: false };
      });
    },
    [],
  );

  // A new picture: fitted once its size is known. Before the browser can paint or run anything
  // else: a step from a swipe (a wheel event, not a click or key) commits with its effects left
  // for later, and a picture already loaded could tell its size first, then be hidden by this.
  // biome-ignore lint/correctness/useExhaustiveDependencies: on the picture, not the fit function
  useLayoutEffect(() => {
    const size = picture.diagram?.viewBox.baseVal;
    setNatural(size ? { w: size.width || 800, h: size.height || 600 } : undefined);
    setNotice(undefined);
    // Each picture starts fitted and upright; a zoom or turn asked for before it has loaded is
    // kept when its size comes.
    setView({ scale: 1, x: 0, y: 0, turn: 0, fitted: true });
  }, [index]);
  // Fitted when the size is learnt, unless it was zoomed meanwhile (keys work at once, and a large
  // picture may take a moment to load): a zoom made before the load is never undone by it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: fit when the size is learnt
  useEffect(() => {
    if (natural && view.fitted) fit(view.turn);
  }, [natural]);

  // Fitted pictures stay fitted when the window changes size.
  useEffect(() => {
    const on = () => {
      if (view.fitted) fit();
    };
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, [view.fitted, fit]);

  // The next and previous pictures load ahead.
  useEffect(() => {
    for (const d of [-1, 1]) {
      const p = pictures[index + d];
      if (p && !p.diagram) new Image().src = p.src;
    }
  }, [index, pictures]);

  const step = useCallback(
    (by: number) => {
      if (by > 0 && index === pictures.length - 1) {
        // Past the last one loaded: on to the first that comes, once, however often Next was
        // pressed while it came.
        const from = index;
        void askMore().then((n) => n > 0 && setIndex((i) => (i === from ? i + 1 : i)));
        return;
      }
      setIndex((i) => Math.min(pictures.length - 1, Math.max(0, i + by)));
    },
    [pictures.length, index, askMore],
  );

  // The edge arrows and the count: shown on opening, when the pointer moves and after a step, gone
  // a moment after it stops, and kept while the pointer rests on an edge (20 November 2026).
  const [chrome, setChrome] = useState(true);
  const chromeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** The edge the pointer rests on, if any: its arrow stays while it does. */
  const onEdge = useRef<"prev" | "next" | null>(null);
  const wake = useCallback(() => {
    setChrome(true);
    clearTimeout(chromeTimer.current);
    chromeTimer.current = setTimeout(() => {
      if (onEdge.current === null) setChrome(false);
    }, CHROME_MS);
  }, []);
  useEffect(() => {
    wake();
    return () => clearTimeout(chromeTimer.current);
  }, [wake]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: on each new picture
  useEffect(() => {
    wake();
  }, [index]);

  const copy = async () => {
    try {
      if (picture.diagram) {
        await navigator.clipboard.writeText(new XMLSerializer().serializeToString(picture.diagram));
        setNotice("Copied");
        return;
      }
      await copyPicture(picture.src);
      setNotice("Copied");
    } catch {
      setNotice("Could not copy this picture");
    }
  };

  // Keys: Escape, arrows, + and -, 0 to fit, 1 for actual size, R to turn.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key;
      const act: Record<string, () => void> = {
        Escape: close,
        ArrowLeft: () => step(-1),
        ArrowRight: () => step(1),
        "+": () => zoomTo((s) => s * 1.25),
        "=": () => zoomTo((s) => s * 1.25),
        "-": () => zoomTo((s) => s / 1.25),
        "0": () => fit(),
        "1": () => zoomTo(1),
        r: () => fit((view.turn + 90) % 360),
        R: () => fit((view.turn + 270) % 360),
      };
      const run = act[k];
      if (!run) return;
      e.preventDefault();
      e.stopPropagation();
      run();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [close, step, zoomTo, fit, view.turn]);

  // Focus goes into the viewer, so keys and screen readers are there.
  useEffect(() => {
    box.current?.focus();
  }, []);

  // The wheel, or a pinch on the trackpad, zooms toward the pointer. Two fingers sideways step to
  // the next or previous picture while it is fitted, once a swipe, and move it about when zoomed.
  // A gesture keeps the way it began until it rests: a sideways swipe has events that lean
  // upright, its first and its momentum's tail often, which would otherwise zoom and unfit it.
  const fittedNow = useRef(view.fitted);
  fittedNow.current = view.fitted;
  const stepNow = useRef(step);
  stepNow.current = step;
  useEffect(() => {
    const el = main.current;
    if (!el) return;
    let swept = 0;
    let stepped = false;
    let sideways: boolean | undefined;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (!e.ctrlKey) {
        clearTimeout(quiet);
        quiet = setTimeout(() => {
          swept = 0;
          stepped = false;
          sideways = undefined;
        }, SWIPE_END_MS);
        sideways ??= Math.abs(e.deltaX) > Math.abs(e.deltaY);
      }
      if (!e.ctrlKey && sideways) {
        if (!fittedNow.current) {
          setView((v) => ({ ...v, x: v.x - e.deltaX, fitted: false }));
          return;
        }
        if (stepped) return;
        swept += e.deltaX;
        if (Math.abs(swept) >= SWIPE_PX) {
          stepped = true;
          stepNow.current(swept > 0 ? 1 : -1);
        }
        return;
      }
      const rate = e.ctrlKey ? 0.01 : 0.0015;
      zoomTo((s) => s * Math.exp(-e.deltaY * rate), { x: e.clientX, y: e.clientY });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", wheel);
      clearTimeout(quiet);
    };
  }, [zoomTo]);

  const percent = Math.round(view.scale * 100);
  const hasPrev = index > 0;
  const hasNext = !(atLast && ended) && (pictures.length > 1 || !ended);
  // An edge removed under the pointer (the first or last picture reached) sends no leave.
  useEffect(() => {
    if ((onEdge.current === "prev" && !hasPrev) || (onEdge.current === "next" && !hasNext))
      onEdge.current = null;
  }, [hasPrev, hasNext]);
  const edge = (side: "prev" | "next") => (
    // Hidden from screen readers and Tab: the bar's Previous and Next buttons and the arrow keys
    // do the same. Zoomed, only the arrow steps, so the picture can be dragged anywhere.
    <div
      className={`viewer-edge viewer-edge-${side}`}
      data-shown={chrome ? "" : undefined}
      data-zoomed={view.fitted ? undefined : ""}
      aria-hidden="true"
      title={side === "prev" ? "Previous (←)" : "Next (→)"}
      onClick={() => step(side === "prev" ? -1 : 1)}
      onPointerEnter={() => {
        onEdge.current = side;
        wake();
      }}
      onPointerLeave={() => {
        onEdge.current = null;
        wake();
      }}
    >
      <span
        className="viewer-edge-arrow"
        data-loading={side === "next" && asking && atLast ? "" : undefined}
      >
        {side === "prev" ? <ChevronLeft /> : <ChevronRight />}
      </span>
    </div>
  );
  return (
    <div
      className="viewer"
      role="dialog"
      aria-modal="true"
      aria-label={`Picture ${index + 1} of ${pictures.length}: ${picture.name}`}
      tabIndex={-1}
      ref={box}
      onPointerMove={wake}
    >
      <div className="viewer-main" ref={main}>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: dragging and zooming by mouse; every one has a key (arrows, + -, 0, 1, Esc) */}
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: a click on the dark closes, as Escape does */}
        <div
          className={`viewer-stage${drag.current ? " is-dragging" : ""}`}
          ref={stage}
          onPointerDown={(e) => {
            pressedPicture.current = e.target !== e.currentTarget;
            if (e.button !== 0 || e.target === e.currentTarget) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { x: e.clientX, y: e.clientY, ox: view.x, oy: view.y };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            setView((v) => ({
              ...v,
              x: d.ox + e.clientX - d.x,
              y: d.oy + e.clientY - d.y,
              fitted: false,
            }));
          }}
          onPointerUp={() => {
            drag.current = undefined;
          }}
          onPointerCancel={() => {
            drag.current = undefined;
            pressedPicture.current = false;
          }}
          onClick={(e) => {
            // A click on the dark around the picture closes; one on the picture does not, nor the
            // end of a drag of it.
            if (pressedPicture.current) {
              pressedPicture.current = false;
              return;
            }
            if (e.target === e.currentTarget) close();
          }}
          onDoubleClick={(e) => {
            if (e.target === e.currentTarget) return;
            if (view.scale < 1 || view.fitted) zoomTo(1, { x: e.clientX, y: e.clientY });
            else fit();
          }}
        >
          {picture.diagram ? (
            <div
              className="viewer-picture viewer-diagram"
              role="img"
              aria-label="Diagram"
              ref={(el) => {
                if (!el || !picture.diagram) return;
                const svg = picture.diagram.cloneNode(true) as SVGSVGElement;
                svg.setAttribute("width", "100%");
                svg.setAttribute("height", "100%");
                svg.style.maxWidth = "none";
                el.replaceChildren(svg);
              }}
              style={{
                width: natural?.w,
                height: natural?.h,
                transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale}) rotate(${view.turn}deg)`,
              }}
            />
          ) : (
            <img
              // By place as well: the same picture twice in a row is loaded (and sized) again.
              key={`${index}:${picture.src}`}
              className="viewer-picture"
              src={picture.src}
              alt={picture.alt || picture.name}
              draggable={false}
              onLoad={(e) =>
                setNatural({
                  w: e.currentTarget.naturalWidth || 800,
                  h: e.currentTarget.naturalHeight || 600,
                })
              }
              style={{
                width: natural ? `${natural.w}px` : undefined,
                height: natural ? `${natural.h}px` : undefined,
                visibility: natural ? "visible" : "hidden",
                transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale}) rotate(${view.turn}deg)`,
              }}
            />
          )}
          {picture.outline && natural && !picture.diagram ? (
            <ViewerOutline
              key={`outline:${picture.src}`}
              boxes={picture.outline}
              style={
                {
                  width: `${natural.w}px`,
                  height: `${natural.h}px`,
                  marginLeft: `${-natural.w / 2}px`,
                  marginTop: `${-natural.h / 2}px`,
                  transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale}) rotate(${view.turn}deg)`,
                  "--scale": String(view.scale),
                } as CSSProperties
              }
            />
          ) : null}
        </div>
        {hasPrev ? edge("prev") : null}
        {hasNext ? edge("next") : null}
      </div>
      <div className="viewer-caption">
        <span className="viewer-name">
          {picture.alt && picture.alt !== picture.name ? `${picture.alt} · ` : ""}
          {picture.name}
        </span>
        {pictures.length > 1 || !ended ? (
          <span className="viewer-count" data-shown={chrome ? "" : undefined}>
            {index + 1} of {pictures.length}
            {ended ? "" : "+"}
          </span>
        ) : null}
        {notice ? (
          <span className="viewer-notice" role="status">
            {notice}
          </span>
        ) : null}
      </div>
      <div className="viewer-bar" role="toolbar" aria-label="Picture">
        {pictures.length > 1 || !ended ? (
          <>
            <button
              type="button"
              className="viewer-button"
              aria-label="Previous picture"
              title="Previous (←)"
              disabled={index === 0}
              onClick={() => step(-1)}
            >
              <ChevronLeft />
            </button>
            <button
              type="button"
              className="viewer-button"
              aria-label="Next picture"
              title={asking && atLast ? "Loading the next pictures…" : "Next (→)"}
              aria-busy={asking && atLast}
              data-loading={asking && atLast ? "" : undefined}
              disabled={atLast && ended}
              onClick={() => step(1)}
            >
              <ChevronRight />
            </button>
            <span className="viewer-gap" />
          </>
        ) : null}
        <button
          type="button"
          className="viewer-button"
          aria-label="Zoom out"
          title="Zoom out (-)"
          onClick={() => zoomTo((s) => s / 1.25)}
        >
          <ZoomOut />
        </button>
        <span className="viewer-percent" aria-live="polite">
          {percent}%
        </span>
        <button
          type="button"
          className="viewer-button"
          aria-label="Zoom in"
          title="Zoom in (+)"
          onClick={() => zoomTo((s) => s * 1.25)}
        >
          <ZoomIn />
        </button>
        <button
          type="button"
          className="viewer-button"
          aria-label="Fit to the window"
          title="Fit (0)"
          aria-pressed={view.fitted}
          onClick={() => fit()}
        >
          <Fit />
        </button>
        <button
          type="button"
          className="viewer-button"
          aria-label="Actual size"
          title="Actual size (1)"
          onClick={() => zoomTo(1)}
        >
          <ActualSize />
        </button>
        <button
          type="button"
          className="viewer-button"
          aria-label="Turn"
          title="Turn a quarter (R); the file is not changed"
          onClick={() => fit((view.turn + 90) % 360)}
        >
          <Rotate />
        </button>
        <span className="viewer-gap" />
        <button
          type="button"
          className="viewer-button"
          aria-label="Copy the picture"
          title="Copy the picture"
          onClick={() => void copy()}
        >
          <Copy />
        </button>
        {!picture.diagram ? (
          <a
            className="viewer-button"
            href={picture.src}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Open the original"
            title="Open the original in a new tab"
          >
            <External />
          </a>
        ) : null}
        <span className="viewer-gap" />
        <button
          type="button"
          className="viewer-button"
          aria-label="Close"
          title="Close (Esc)"
          onClick={close}
        >
          <Close />
        </button>
      </div>
    </div>
  );
}
