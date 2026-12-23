// Pompom's own tooltip for buttons drawn as an icon alone (20 November 2026, through Desk: the
// picture toolbar's icons need their words): the button's words under it after a short rest of the
// pointer, or at once when the keyboard brings the focus there; gone as the pointer leaves, on a
// press, Escape, a scroll or the focus moving on. The browser's own `title` comes after a second
// and is not drawn at all for some buttons inside the editor, so a button opts in with
// `data-tooltip="<its words>"` and keeps its aria-label as its name; the tooltip only shows it.
//
// One element in the page's body, placed fixed beside the button, so no frame or clipped line
// (a picture's line clips what runs past it) can cut it. Its look is the Files panel's quick tip:
// ink on card, small and quick, in light and dark alike.

/** How long the pointer rests on a button before its words show. */
export const TOOLTIP_DELAY_MS = 400;
/** Space between the button and its words, and kept from the window's edges. */
const GAP = 6;
const EDGE = 8;

let installed = false;

export function installTooltips(doc: Document = document): void {
  if (installed) return;
  installed = true;
  const win = doc.defaultView ?? window;
  let tip: HTMLDivElement | undefined;
  let on: HTMLElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The button just pressed: its words do not come back until the pointer has left it. */
  let pressed: HTMLElement | undefined;
  /** A frame that hides the words if their button leaves the page while they show. */
  let watching = 0;

  const hide = () => {
    clearTimeout(timer);
    timer = undefined;
    on = undefined;
    cancelAnimationFrame(watching);
    if (tip) tip.hidden = true;
  };
  const show = (el: HTMLElement) => {
    const words = el.dataset.tooltip;
    if (!words || !el.isConnected) return hide();
    if (!tip) {
      tip = doc.createElement("div");
      tip.className = "pompom-tooltip";
      tip.setAttribute("role", "tooltip");
      tip.setAttribute("aria-hidden", "true");
      doc.body.append(tip);
    }
    tip.textContent = words;
    tip.hidden = false;
    // Under the button, centred on it; above it where the window has no room below.
    const b = el.getBoundingClientRect();
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const left = Math.max(EDGE, Math.min(b.left + b.width / 2 - w / 2, win.innerWidth - EDGE - w));
    const below = b.bottom + GAP;
    const top = below + h <= win.innerHeight - EDGE ? below : Math.max(EDGE, b.top - GAP - h);
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
    // A button redrawn or taken away while its words show (a focused one fires no focusout).
    cancelAnimationFrame(watching);
    const watch = () => {
      if (!on || !on.isConnected) return hide();
      watching = requestAnimationFrame(watch);
    };
    watching = requestAnimationFrame(watch);
  };
  const target = (e: Event) =>
    e.target instanceof Element ? (e.target.closest("[data-tooltip]") as HTMLElement | null) : null;

  doc.addEventListener(
    "pointerover",
    (e) => {
      if ((e as PointerEvent).pointerType === "touch") return;
      const el = target(e);
      if (el === on) return;
      hide();
      if (!el || el === pressed) return;
      on = el;
      timer = setTimeout(() => show(el), TOOLTIP_DELAY_MS);
    },
    true,
  );
  doc.addEventListener(
    "pointerout",
    (e) => {
      const to = (e as PointerEvent).relatedTarget;
      if (pressed && !(to instanceof Node && pressed.contains(to))) pressed = undefined;
      if (!on) return;
      if (to instanceof Node && on.contains(to)) return;
      hide();
    },
    true,
  );
  // The keyboard's focus shows the words at once; a click's focus does not.
  doc.addEventListener(
    "focusin",
    (e) => {
      const el = target(e);
      if (el !== on) hide();
      if (!el || !el.matches(":focus-visible")) return;
      on = el;
      show(el);
    },
    true,
  );
  doc.addEventListener("focusout", (e) => {
    if (on && e.target === on) hide();
  });
  doc.addEventListener(
    "pointerdown",
    (e) => {
      pressed = target(e) ?? undefined;
      hide();
    },
    true,
  );
  doc.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape" && tip && !tip.hidden) hide();
    },
    true,
  );
  win.addEventListener("scroll", hide, true);
  win.addEventListener("blur", hide);
  win.addEventListener("resize", hide);
}
