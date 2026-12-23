// A long table's header stays in sight (docs/table-editor-plan.md, "Long", step 10; smart tables
// step 10), and a wide table's first column stays while it scrolls sideways (S3).
//
// The table scrolls sideways in its own box, so `position: sticky` on its header would follow that
// box, not the page, and the note's card (overflow hidden, paint contained) stops a sticky or fixed
// box inside it from holding to the window. The header shown at the top is a copy instead: a table of
// the header row alone, in a box fixed under the top bar at the page's own level (so the page's
// scrolling, momentum included, never shakes it), hidden from screen readers, with no ids, links,
// buttons or Pompom's own attributes, set in the real header's type. Its columns take the real
// header's widths and words, and it scrolls sideways with the table. It shows only while the real
// header has gone above the top and the table's rows are still passing under it, and slides up and
// away with the table's end. A press on it is its own: it brings the real header back into sight,
// and never reaches the rows under it. Its words are taken away whenever it is not shown, and the box
// itself once the table's box is gone (a redraw, the note opened as source, another mode).
//
// The first column is frozen by CSS alone (`.is-wide`), in the table and in the copy, once the table
// is wider than its box.

/** What each box's copy needs, kept while the box is drawn. */
interface Sticky {
  box: HTMLElement;
  table: HTMLTableElement;
  /** The fixed box at the page's level holding the copy. */
  view: HTMLElement;
  copy: HTMLTableElement | null;
  /** The real header's widths and words the copy was made with, to make it again when they change. */
  widths: string;
}

const boxes = new Map<HTMLElement, Sticky>();
let frame = 0;
let listening = false;
/** A table's size changing (words typed in a cell while the copy shows, a column added) remakes the
 * copy's widths; a box taken away is also seen here, and forgotten at the next update. */
let sizes: ResizeObserver | null = null;

/** The top of the room the page scrolls in: under the top bar while it is in sight. */
function topOf(): number {
  const r = document.querySelector<HTMLElement>(".topbar")?.getBoundingClientRect();
  return r && r.bottom > 0 ? r.bottom : 0;
}

/** A copied header row stripped of what makes it do or say anything, keeping what it shows. */
function inert(real: HTMLTableRowElement, tr: HTMLTableRowElement) {
  // A header cell open for typing: its words as typed, not an empty editor.
  Array.from(tr.cells).forEach((c, i) => {
    const open = real.cells[i]?.querySelector(".cm-table-cell .cm-content");
    if (open) c.textContent = open.textContent;
  });
  for (const b of Array.from(
    tr.querySelectorAll("button, input, select, textarea, [contenteditable]"),
  ))
    b.remove();
  for (const n of [tr, ...Array.from(tr.querySelectorAll("*"))]) {
    for (const a of Array.from(n.attributes))
      if (
        a.name === "id" ||
        (a.name.startsWith("data-") && a.name !== "data-count") ||
        a.name.startsWith("aria-") ||
        a.name === "tabindex" ||
        a.name === "role" ||
        a.name === "href" ||
        a.name.startsWith("on")
      )
        n.removeAttribute(a.name);
    n.classList.remove("is-selected", "is-editing", "cm-table-dragged");
  }
}

/** The copy of the header row, its columns the real header's widths. */
function makeCopy(s: Sticky, head: HTMLTableRowElement): HTMLTableElement {
  const copy = document.createElement("table");
  copy.className = "cm-table-sticky-table";
  const thead = document.createElement("thead");
  const tr = head.cloneNode(true) as HTMLTableRowElement;
  inert(head, tr);
  const real = Array.from(head.cells);
  Array.from(tr.cells).forEach((c, i) => {
    const r = real[i];
    // The real header's type and room, since the copy stands outside the note's styles (its colours
    // from the theme's own, so a change of theme reaches it).
    if (r) {
      const cs = getComputedStyle(r);
      for (const k of [
        "font-family",
        "font-size",
        "font-weight",
        "font-style",
        "line-height",
        "letter-spacing",
        "text-align",
        "vertical-align",
        "padding-top",
        "padding-right",
        "padding-bottom",
        "padding-left",
        "border-bottom-width",
        "border-bottom-style",
      ] as const)
        c.style.setProperty(k, cs.getPropertyValue(k));
    }
    const w = `${real[i]?.getBoundingClientRect().width ?? 0}px`;
    c.style.width = w;
    c.style.minWidth = w;
    c.style.maxWidth = w;
    // Which column the table is sorted by while you look, as its arrow says in the header.
    const sort = real[i]?.getAttribute("aria-sort");
    if (sort) c.dataset.sort = sort;
  });
  thead.append(tr);
  copy.append(thead);
  // The header row's own width: the drawn table is a block as wide as its box, its rows often narrower.
  copy.style.width = `${head.getBoundingClientRect().width}px`;
  copy.classList.toggle("is-wide", s.table.classList.contains("is-wide"));
  return copy;
}

function widthsOf(head: HTMLTableRowElement): string {
  return Array.from(head.cells)
    .map(
      (c) =>
        `${Math.round(c.getBoundingClientRect().width)}:${c.textContent}:${c.getAttribute("aria-sort") ?? ""}`,
    )
    .join("\u0000");
}

const headOf = (t: HTMLTableElement) => t.tHead?.rows[0] ?? t.rows[0];

/** What one box needs, read before anything is written, so the page is laid out once a frame. */
interface Seen {
  s: Sticky;
  wide: boolean;
  shown: boolean;
  head?: HTMLTableRowElement;
  /** The header row's height. */
  tall?: number;
  /** Where the copy stands: its top (pushed up as the table's end passes), left and width. */
  top?: number;
  left?: number;
  width?: number;
  scroll?: number;
  widths?: string;
}

/** Each box's copy shown or hidden, placed and scrolled with its table. */
function update() {
  frame = 0;
  const top = topOf();
  const seen: Seen[] = [];
  for (const s of boxes.values()) {
    if (!s.box.isConnected) {
      s.view.remove();
      sizes?.unobserve(s.table);
      const head = headOf(s.table);
      if (head) sizes?.unobserve(head);
      boxes.delete(s.box);
      continue;
    }
    // Rows drawn as cards on a narrow screen (tableCards.ts): no header to keep, no column to freeze.
    const cards = s.box.classList.contains("is-cards");
    const wide = !cards && s.table.scrollWidth > s.table.clientWidth + 1;
    const head = headOf(s.table);
    if (!head || cards) {
      seen.push({ s, wide, shown: false });
      continue;
    }
    const t = s.table.getBoundingClientRect();
    const h = head.getBoundingClientRect();
    // Gone above the top, with rows still passing under where the copy stands.
    const shown = h.top < top - 0.5 && t.bottom > top + h.height;
    if (!shown) {
      seen.push({ s, wide, shown });
      continue;
    }
    seen.push({
      s,
      wide,
      shown,
      head,
      tall: h.height,
      top: top + Math.min(0, t.bottom - top - 2 * h.height),
      left: t.left,
      width: Math.min(s.table.clientWidth, h.width),
      scroll: s.table.scrollLeft,
      widths: widthsOf(head),
    });
  }
  for (const x of seen) {
    const { s } = x;
    if (s.table.classList.contains("is-wide") !== x.wide)
      s.table.classList.toggle("is-wide", x.wide);
    // Where a cell brought into sight stops: under the copy while it shows, else under the top bar.
    s.box.style.setProperty("--table-top", `${x.shown ? (x.top ?? 0) + (x.tall ?? 0) : top}px`);
    if (!x.shown || !x.head) {
      // Not shown: the copy goes too, so nothing reading the box's words (copying, the consistency
      // check, a screen reader, find) ever meets the header twice.
      if (s.view.classList.contains("is-stuck")) {
        s.view.classList.remove("is-stuck");
        s.view.replaceChildren();
        s.copy = null;
      }
      continue;
    }
    if (!s.copy || x.widths !== s.widths) {
      s.copy = makeCopy(s, x.head);
      s.widths = x.widths ?? "";
      s.view.replaceChildren(s.copy);
    } else s.copy.classList.toggle("is-wide", x.wide);
    s.view.style.top = `${x.top}px`;
    s.view.style.left = `${x.left}px`;
    s.view.style.width = `${x.width}px`;
    s.view.scrollLeft = x.scroll ?? 0;
    s.view.classList.add("is-stuck");
  }
  if (!boxes.size && listening) {
    document.removeEventListener("scroll", schedule, true);
    window.removeEventListener("resize", schedule);
    sizes?.disconnect();
    sizes = null;
    listening = false;
  }
}

function schedule() {
  if (!frame) frame = requestAnimationFrame(update);
}

/** A press on the copy: the real header brought back into sight, nothing under it touched. */
function headerBack(s: Sticky) {
  const head = headOf(s.table);
  if (!head) return;
  window.scrollBy({ top: head.getBoundingClientRect().top - topOf() });
}

/** A drawn table's box: its header kept in sight while it is long, its first column while wide. */
export function attachSticky(box: HTMLElement) {
  const table = box.querySelector<HTMLTableElement>(":scope > table");
  if (!table || boxes.has(box)) return;
  const view = document.createElement("div");
  view.className = "cm-table-sticky-view";
  view.setAttribute("aria-hidden", "true");
  view.title = "Back to the header";
  // At the page's level, outside the note, so nothing finding the box's table, its line or its
  // words ever meets the copy, and the card's containment cannot hold it.
  document.body.append(view);
  const s: Sticky = { box, table, view, copy: null, widths: "" };
  boxes.set(box, s);
  // The copy's presses are its own: never a cell under it, never the note's cursor.
  for (const type of ["pointerdown", "mousedown"] as const)
    view.addEventListener(type, (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
  view.addEventListener("click", (e) => {
    e.stopPropagation();
    headerBack(s);
  });
  // Sideways scrolling of the table itself moves the copy with it (scroll events of an element
  // reach the document's capturing listener).
  if (!listening) {
    document.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule, { passive: true });
    listening = true;
  }
  sizes ??= new ResizeObserver(schedule);
  sizes.observe(table);
  // The drawn table is a block as wide as its box, so its columns can change with its size the same.
  const head = headOf(table);
  if (head) sizes.observe(head);
  schedule();
}
