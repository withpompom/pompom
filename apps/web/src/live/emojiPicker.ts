// The full emoji picker (docs/emoji-plan.md, section 4; its look: design/mockups/emoji-picker.png).
// A card at the caret: search, the skin tone, nine categories as Apple orders them, a grid drawn
// only where it shows, and a footer that teaches each emoji's short name. Choosing puts the emoji
// in as one change of its own, undone by one Cmd-Z; Escape gives the note back as it was.

import { isolateHistory } from "@codemirror/commands";
import { StateEffect, type TransactionSpec } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import type { Emoji, EmojiData } from "@pompom/emoji";
import { drawableUpTo, emojiTable } from "./emoji.ts";
import {
  emojiUseAsked,
  frequentlyUsed,
  loadEmojiUse,
  setTone,
  toneNow,
  useOf,
} from "./emojiStore.ts";
import { showEmojiUnfetched } from "./emojiUnfetched.ts";
import { imeEvent } from "./ime.ts";
import { control, focusOwner, isResting } from "./resting.ts";

/** How long a press on a cell is held before its tones show, as on the Mac. */
const LONG_PRESS_MS = 500;

/** The categories in Apple's order (section 4): Smileys and People joined, Activity before Travel. */
const CATEGORIES: { key: string; name: string; groups: string[]; icon: string }[] = [
  { key: "frequent", name: "Frequently used", groups: [], icon: "clock" },
  {
    key: "smileys",
    name: "Smileys and people",
    groups: ["smileys-emotion", "people-body"],
    icon: "smile",
  },
  { key: "animals", name: "Animals and nature", groups: ["animals-nature"], icon: "leaf" },
  { key: "food", name: "Food and drink", groups: ["food-drink"], icon: "cup" },
  { key: "activity", name: "Activity", groups: ["activities"], icon: "ball" },
  { key: "travel", name: "Travel and places", groups: ["travel-places"], icon: "car" },
  { key: "objects", name: "Objects", groups: ["objects"], icon: "bulb" },
  { key: "symbols", name: "Symbols", groups: ["symbols"], icon: "heart" },
  { key: "flags", name: "Flags", groups: ["flags"], icon: "flag" },
];

/** Quiet outline drawings in the interface's ink, 18 px on a 24 px box. */
const ICONS: Record<string, string> = {
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  smile:
    '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 14.2c.9 1.3 2.1 2 3.5 2s2.6-.7 3.5-2"/><circle cx="9.3" cy="10" r=".6" fill="currentColor"/><circle cx="14.7" cy="10" r=".6" fill="currentColor"/>',
  leaf: '<path d="M5 19c0-8 5-13 14-14-1 9-6 14-14 14Z"/><path d="M5 19 13 11"/>',
  cup: '<path d="M5 9h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5V9Z"/><path d="M16 10.5h1.5a2.5 2.5 0 0 1 0 5H16"/><path d="M9 4.5c0 1 1 1 1 2M12.5 4.5c0 1 1 1 1 2"/>',
  ball: '<circle cx="12" cy="12" r="8.5"/><path d="M3.8 9.5c5 1.5 11.4 1.5 16.4 0M3.8 14.5c5-1.5 11.4-1.5 16.4 0"/>',
  car: '<path d="M5 15.5V12l1.8-4.2A2 2 0 0 1 8.6 6.5h6.8a2 2 0 0 1 1.8 1.3L19 12v3.5"/><path d="M4 12h16v3.5H4z"/><path d="M7 15.5V18M17 15.5V18"/>',
  bulb: '<path d="M9 17.5h6M10 20h4"/><path d="M8.5 14.5a5.5 5.5 0 1 1 7 0c-.8.7-1 1.4-1 2.5h-5c0-1.1-.2-1.8-1-2.5Z"/>',
  heart:
    '<path d="M12 19s-7-4.3-7-9.2A3.8 3.8 0 0 1 12 8a3.8 3.8 0 0 1 7 1.8C19 14.7 12 19 12 19Z"/>',
  flag: '<path d="M6 20V4.5"/><path d="M6 5h10l-2 3.5 2 3.5H6"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m15.5 15.5 4 4"/>',
};
const svg = (name: string, size = 18) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] ?? ""}</svg>`;

const COLUMNS = 9;
const ROW = 40;
const HEAD = 30;
/** Rows drawn above and below the visible ones, so a fast scroll never shows a gap. */
const SPARE = 4;

interface Section {
  key: string;
  name: string;
  items: Emoji[];
  /** For your own emoji: each as written in your notes, its tone kept. */
  written?: string[];
}
/** A drawn row: a section's name, or up to nine emoji. */
type Row =
  | { kind: "head"; section: number; top: number }
  | { kind: "cells"; section: number; top: number; items: number[] };

export interface PickerOptions {
  /**
   * The note it puts emoji in. Left out for a choice made outside any note (a folder's icon in the
   * Files panel, docs/icons-plan.md, section 6): then `choose` and `anchor` are given, and the focus
   * goes back to `back` when the card closes.
   */
  view?: EditorView;
  /** Where the card is anchored: a position in the note, usually the caret. */
  at?: number;
  /** Where the focus goes when the card closes, for a card opened outside a note. */
  back?: HTMLElement;
  /**
   * Text the picker stands in for while open (the `/emo` of the `/` menu): replaced by the emoji, or
   * removed by Escape, each as one change; left alone if the note no longer holds it there.
   */
  replace?: { from: number; to: number; text: string };
  /** Written after the emoji, such as a space at a block's start. */
  after?: string;
  /**
   * The rest of each change that puts an emoji in, given where the emoji starts and where it and
   * what follows end: the block menu's, at rest, keeps the block cursor (blocks.ts). Without it the
   * caret goes after what was put in.
   */
  put?: (from: number, end: number) => Omit<TransactionSpec, "changes">;
  /**
   * What a choice does instead of putting the emoji in the note: a note's icon (noteIcon.ts). The
   * card then closes on every choice, Shift or not.
   */
  choose?: (emoji: string) => void;
  /** A row at the card's top that takes something away, such as Remove icon. */
  remove?: { label: string; run: () => void };
  /** The card is placed under this element instead of under a place in the note. */
  anchor?: HTMLElement;
  /** Told when the card closes, for tests and the menus that opened it. */
  onClose?: () => void;
}

/** The open card, one at a time. */
let current: Picker | undefined;
/** Views that already map an open card's range through their changes. */
const mapped = new WeakSet<EditorView>();

/** Open the picker; any card already open closes first, with nothing changed. */
/** The latest open asked for: an earlier one still loading opens nothing (two quick presses). */
let asked = 0;

export async function openEmojiPicker(o: PickerOptions): Promise<Picker | undefined> {
  current?.close(false);
  const mine = ++asked;
  if (o.view && !mapped.has(o.view)) {
    mapped.add(o.view);
    o.view.dispatch({
      effects: StateEffect.appendConfig.of(
        EditorView.updateListener.of((u) => {
          if (u.docChanged && current?.view === u.view) current.map(u.changes);
        }),
      ),
    });
  }
  // Your emoji asked for again each time, but waited for only the first time: after that the card
  // opens at once with the lists it has, and the next open shows what changed (Claude's review).
  const before = emojiUseAsked();
  const use = loadEmojiUse(true);
  // The table not fetched (a blip, a server restarted, or an update under the page, which Vite's
  // preloadError has already asked about): no card, never an error left for the page, and a quiet
  // line that says to reload (emojiUnfetched.ts: the browser keeps the failed fetch). Your own use failing is not the table failing: the card opens without it
  // (review N5).
  const data = await Promise.all([
    emojiTable(),
    before ? undefined : use.catch(() => undefined),
  ]).then(
    ([d]) => d,
    () => undefined,
  );
  if (mine !== asked) return undefined;
  if (!data) {
    showEmojiUnfetched({
      ...(o.view ? { view: o.view } : {}),
      ...(o.at !== undefined ? { at: o.at } : {}),
      ...(o.anchor ? { anchor: o.anchor } : {}),
      ...(o.back ? { back: o.back } : {}),
      ...(o.onClose ? { onClose: o.onClose } : {}),
    });
    return undefined;
  }
  const p = new Picker(o, data);
  current = p;
  return p;
}

/** The card open now, if any (for tests). */
export const openPicker = () => current;

const capital = (s: string) => (s ? s[0]?.toUpperCase() + s.slice(1) : s);

let ids = 0;

export class Picker {
  readonly view: EditorView | undefined;
  readonly dom: HTMLElement;
  #o: PickerOptions;
  #data: EmojiData;
  #range: { from: number; to: number; text: string } | undefined;
  /** Where the next emoji goes after one put in with Shift: after it, before any `after`. */
  #next: number | undefined;
  #search: HTMLInputElement;
  #toneButton: HTMLButtonElement;
  #tones: HTMLElement;
  #cats: HTMLElement;
  #scroller: HTMLElement;
  #grid: HTMLElement;
  #footer: HTMLElement;
  #sections: Section[] = [];
  #rows: Row[] = [];
  /** Every emoji in order, with the section and row each is in. */
  #flat: { e: Emoji; section: number; row: number; col: number; k: number }[] = [];
  #active = 0;
  #height = 0;
  #id = `pp-emoji-${++ids}`;
  #closed = false;
  /** The footer shows one emoji's tones (Alt-Enter or a long press): the pointer leaves it be. */
  #oneTone = false;
  /** A press held on a cell: after LONG_PRESS_MS its tones show, and the click that ends it is not a pick. */
  #press: { timer: ReturnType<typeof setTimeout>; i: number; held: boolean } | undefined;
  #outside = (ev: PointerEvent) => {
    if (!this.dom.contains(ev.target as Node)) this.close(false);
  };

  constructor(o: PickerOptions, data: EmojiData) {
    this.view = o.view;
    this.#o = o;
    this.#data = data;
    this.#range = o.replace ? { ...o.replace } : undefined;
    const card = document.createElement("div");
    card.className = "pp-emoji-picker";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", "Emoji");
    this.dom = card;

    const top = document.createElement("div");
    top.className = "pp-ep-top";
    const field = document.createElement("label");
    field.className = "pp-ep-search";
    field.innerHTML = svg("search", 16);
    this.#search = document.createElement("input");
    this.#search.type = "text";
    this.#search.placeholder = "Search emoji";
    this.#search.setAttribute("aria-label", "Search emoji");
    this.#search.setAttribute("aria-controls", `${this.#id}-grid`);
    this.#search.spellcheck = false;
    this.#search.autocomplete = "off";
    field.append(this.#search);
    this.#toneButton = document.createElement("button");
    this.#toneButton.type = "button";
    this.#toneButton.className = "pp-ep-tone pp-emoji";
    this.#toneButton.setAttribute("aria-haspopup", "true");
    this.#toneButton.setAttribute("aria-expanded", "false");
    top.append(field, this.#toneButton);

    this.#tones = document.createElement("div");
    this.#tones.className = "pp-ep-tones";
    this.#tones.setAttribute("role", "radiogroup");
    this.#tones.setAttribute("aria-label", "Skin tone for new emoji");
    this.#tones.hidden = true;

    this.#cats = document.createElement("div");
    this.#cats.className = "pp-ep-cats";
    this.#cats.setAttribute("role", "toolbar");
    this.#cats.setAttribute("aria-label", "Categories");
    for (const c of CATEGORIES) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "pp-ep-cat";
      b.dataset.key = c.key;
      b.title = c.name;
      b.setAttribute("aria-label", c.name);
      b.innerHTML = svg(c.icon);
      b.addEventListener("click", () => this.#jump(c.key));
      this.#cats.append(b);
    }

    this.#scroller = document.createElement("div");
    this.#scroller.className = "pp-ep-scroll";
    this.#grid = document.createElement("div");
    this.#grid.className = "pp-ep-grid";
    this.#grid.id = `${this.#id}-grid`;
    this.#grid.setAttribute("role", "grid");
    this.#grid.setAttribute("aria-label", "Emoji");
    this.#grid.tabIndex = 0;
    this.#scroller.append(this.#grid);

    this.#footer = document.createElement("div");
    this.#footer.className = "pp-ep-foot";
    this.#footer.setAttribute("aria-hidden", "true");

    const remove = o.remove;
    if (remove) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "pp-ep-remove";
      b.textContent = remove.label;
      b.addEventListener("click", () => {
        this.close(false);
        remove.run();
      });
      card.append(b);
    }
    card.append(top, this.#tones, this.#cats, this.#scroller, this.#footer);
    document.body.append(card);

    this.#search.addEventListener("input", () => this.#build());
    this.#search.addEventListener("keydown", (e) => this.#searchKey(e));
    this.#grid.addEventListener("keydown", (e) => this.#gridKey(e));
    this.#scroller.addEventListener("scroll", () => this.#draw());
    const cellOf = (e: Event) =>
      Number((e.target as HTMLElement).closest<HTMLElement>("[data-i]")?.dataset.i);
    this.#grid.addEventListener("pointermove", (e) => {
      const i = cellOf(e);
      if (this.#press && i !== this.#press.i && !this.#press.held) this.#endPress();
      if (this.#oneTone) return;
      if (Number.isInteger(i) && i !== this.#active) this.#setActive(i, false);
    });
    // A long press on a cell shows its tones for a one-off pick, as on the Mac.
    this.#grid.addEventListener("pointerdown", (e) => {
      const i = cellOf(e);
      this.#endPress();
      if (e.button !== 0 || !Number.isInteger(i) || !this.#flat[i]?.e.tones) return;
      const press = {
        i,
        held: false,
        timer: setTimeout(() => {
          press.held = true;
          this.#setActive(i, false);
          this.#paintFooter(true);
        }, LONG_PRESS_MS),
      };
      this.#press = press;
    });
    this.#grid.addEventListener("pointercancel", () => this.#endPress());
    this.#grid.addEventListener("pointerleave", () => {
      if (!this.#press?.held) this.#endPress();
    });
    this.#grid.addEventListener("click", (e) => {
      const held = this.#press?.held;
      this.#endPress();
      if (held) return;
      const i = cellOf(e);
      if (Number.isInteger(i)) this.#choose(i, e.shiftKey);
    });
    this.#toneButton.addEventListener("click", () => this.#showTones(this.#tones.hidden === true));
    card.addEventListener("keydown", (e) => {
      // An input method's own keys (its Escape, its confirming Enter) are never the card's.
      if (imeEvent(e)) return;
      // Cmd-S saves the note, as in the note itself, instead of the browser's own Save Page.
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (this.view) runScopeHandlers(this.view, e, "editor");
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!this.#tones.hidden) {
          this.#showTones(false);
          this.#toneButton.focus();
        } else this.close(true);
      }
    });
    document.addEventListener("pointerdown", this.#outside, true);

    this.#paintTone();
    this.#build();
    this.#place();
    this.#search.focus();
  }

  /** Follow a change made to the note while the card is open (a sync, another window). */
  map(changes: { mapPos(pos: number, assoc?: number): number }) {
    if (this.#next !== undefined) this.#next = changes.mapPos(this.#next, 1);
    if (!this.#range) return;
    this.#range = {
      ...this.#range,
      from: changes.mapPos(this.#range.from, 1),
      to: changes.mapPos(this.#range.to, -1),
    };
  }

  /** Whether the note still holds the text the card stands in for, where it was. */
  #holds(): boolean {
    const r = this.#range;
    return (
      !!r &&
      !!this.view &&
      r.to - r.from === r.text.length &&
      this.view.state.sliceDoc(r.from, r.to) === r.text
    );
  }

  // -------------------------------------------------------------------------------------------
  // What the grid holds.

  #build() {
    const q = this.#search.value.trim();
    const upTo = drawableUpTo();
    const shown = (e: Emoji) => upTo === undefined || e.version <= upTo;
    if (q) {
      const found = this.#data.search(q, {
        limit: 400,
        use: useOf,
        ...(upTo !== undefined ? { upTo } : {}),
      });
      this.#sections = [{ key: "found", name: "", items: found }];
    } else {
      const mine = frequentlyUsed()
        .map((w) => ({ w, e: this.#data.byChar(w) }))
        .filter((x): x is { w: string; e: Emoji } => !!x.e && shown(x.e));
      this.#sections = CATEGORIES.map((c) =>
        c.key === "frequent"
          ? { key: c.key, name: c.name, items: mine.map((x) => x.e), written: mine.map((x) => x.w) }
          : {
              key: c.key,
              name: c.name,
              items: this.#data.all.filter((e) => c.groups.includes(e.group) && shown(e)),
            },
      );
    }
    this.#cats.hidden = q !== "";
    this.#layout();
    this.#active = 0;
    this.#scroller.scrollTop = 0;
    this.#draw();
    this.#paintFooter();
  }

  #layout() {
    this.#rows = [];
    this.#flat = [];
    let top = 0;
    this.#sections.forEach((s, si) => {
      if (s.name) {
        this.#rows.push({ kind: "head", section: si, top });
        top += HEAD;
      }
      if (s.items.length === 0 && s.key === "frequent") {
        // A new vault: the row says what will come.
        this.#rows.push({ kind: "cells", section: si, top, items: [] });
        top += ROW;
      }
      for (let i = 0; i < s.items.length; i += COLUMNS) {
        const items: number[] = [];
        s.items.slice(i, i + COLUMNS).forEach((e, col) => {
          items.push(this.#flat.length);
          this.#flat.push({ e, section: si, row: this.#rows.length, col, k: i + col });
        });
        this.#rows.push({ kind: "cells", section: si, top, items });
        top += ROW;
      }
    });
    this.#height = top;
    this.#grid.style.height = `${top}px`;
    this.#grid.setAttribute("aria-rowcount", String(this.#rows.length));
  }

  /** Draw the rows in view, and a few either side; nothing else is in the page. */
  #draw() {
    const from = this.#scroller.scrollTop - SPARE * ROW;
    const to = this.#scroller.scrollTop + this.#scroller.clientHeight + SPARE * ROW;
    const frag = document.createDocumentFragment();
    const tone = toneNow();
    const q = this.#search.value.trim();
    if (this.#flat.length === 0 && q) {
      const none = document.createElement("div");
      none.className = "pp-ep-none";
      none.textContent = `No emoji called “${q}”`;
      frag.append(none);
    }
    this.#rows.forEach((r, ri) => {
      if (r.top + ROW < from || r.top > to) return;
      const row = document.createElement("div");
      row.setAttribute("role", "row");
      row.setAttribute("aria-rowindex", String(ri + 1));
      row.style.top = `${r.top}px`;
      if (r.kind === "head") {
        row.className = "pp-ep-head";
        const h = document.createElement("div");
        h.setAttribute("role", "rowheader");
        h.textContent = this.#sections[r.section]?.name ?? "";
        row.append(h);
      } else if (r.items.length === 0) {
        row.className = "pp-ep-row pp-ep-empty";
        const c = document.createElement("div");
        c.setAttribute("role", "gridcell");
        c.textContent = "Emoji you use will show here";
        row.append(c);
      } else {
        row.className = "pp-ep-row";
        for (const i of r.items) {
          const f = this.#flat[i];
          if (!f) continue;
          const c = document.createElement("div");
          c.className = `pp-ep-cell${i === this.#active ? " pp-ep-on" : ""}`;
          c.setAttribute("role", "gridcell");
          c.id = `${this.#id}-${i}`;
          c.dataset.i = String(i);
          c.setAttribute("aria-label", f.e.name);
          c.setAttribute("aria-selected", String(i === this.#active));
          const s = document.createElement("span");
          s.className = "pp-emoji";
          s.textContent = this.#textOf(i, tone);
          c.append(s);
          row.append(c);
        }
      }
      frag.append(row);
    });
    this.#grid.replaceChildren(frag);
    if (this.#flat.length)
      this.#grid.setAttribute("aria-activedescendant", `${this.#id}-${this.#active}`);
    else this.#grid.removeAttribute("aria-activedescendant");
    this.#followCategory();
  }

  /** The emoji at index `i` as it would be put in: your own as written, others in your tone. */
  #textOf(i: number, tone = toneNow()): string {
    const f = this.#flat[i];
    if (!f) return "";
    return this.#sections[f.section]?.written?.[f.k] ?? this.#data.withTone(f.e, tone);
  }

  #paintFooter(tones = false) {
    this.#oneTone = false;
    const f = this.#flat[this.#active];
    this.#footer.replaceChildren();
    if (!f) return;
    const big = document.createElement("span");
    big.className = "pp-emoji pp-ep-big";
    big.textContent = this.#textOf(this.#active);
    const words = document.createElement("div");
    words.className = "pp-ep-words";
    const name = document.createElement("div");
    name.className = "pp-ep-name";
    // The Chinese name only while the search holds Chinese (12 November 2026).
    const han = /\p{Script=Han}/u.test(this.#search.value);
    name.textContent = [capital(f.e.name), han ? f.e.zhName : ""].filter(Boolean).join(" · ");
    const how = document.createElement("div");
    how.className = "pp-ep-how";
    const short = f.e.shortNames[0];
    if (short) {
      how.append("Type ");
      const code = document.createElement("code");
      code.textContent = `:${short}:`;
      how.append(code, " to put it in as you write");
    }
    if (f.e.tones)
      how.append(short ? " · Alt-Enter for other skin tones" : "Alt-Enter for other skin tones");
    words.append(name, how);
    this.#footer.append(big, words);
    if (tones && f.e.tones) {
      this.#oneTone = true;
      const back = document.activeElement === this.#search ? this.#search : this.#grid;
      const strip = document.createElement("div");
      strip.className = "pp-ep-onetone";
      strip.setAttribute("role", "group");
      strip.setAttribute("aria-label", `${capital(f.e.name)} in other skin tones`);
      this.#footer.removeAttribute("aria-hidden");
      [f.e.emoji, ...f.e.tones].forEach((t, k) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "pp-emoji";
        b.textContent = t;
        b.setAttribute("aria-label", k === 0 ? "No skin tone" : `Skin tone ${k}`);
        b.addEventListener("click", () => this.#put(t, false, capital(f.e.name)));
        b.addEventListener("keydown", (e) => {
          // Escape closes the strip only, back to where Alt-Enter was pressed.
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            this.#paintFooter();
            back.focus();
          } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
            e.preventDefault();
            const all = [...strip.querySelectorAll("button")];
            const at = all.indexOf(b) + (e.key === "ArrowRight" ? 1 : -1);
            all[(at + all.length) % all.length]?.focus();
          }
        });
        strip.append(b);
      });
      this.#footer.append(strip);
      strip.querySelector("button")?.focus();
    } else this.#footer.setAttribute("aria-hidden", "true");
  }

  #paintTone() {
    const hand = this.#data.byChar("👍");
    this.#toneButton.textContent = hand ? this.#data.withTone(hand, toneNow()) : "👍";
    this.#toneButton.setAttribute("aria-label", "Skin tone for new emoji");
    // Pompom's own quick tooltip, shown when pointed at or focused, so the hand says what it is
    // for (12 November 2026, rule 12); no title, whose late browser tooltip would cover it.
    this.#toneButton.dataset.tip = "Skin tone";
  }

  #showTones(show: boolean) {
    this.#tones.hidden = !show;
    this.#toneButton.setAttribute("aria-expanded", String(show));
    if (!show) return;
    const hand = this.#data.byChar("👋") ?? this.#data.byChar("👍");
    this.#tones.replaceChildren();
    // What the six are for, in plain words beside them (12 November 2026).
    const say = document.createElement("span");
    say.className = "pp-ep-tones-say";
    say.id = `${this.#id}-tones-say`;
    say.textContent = "Used for new emoji with skin tones";
    this.#tones.setAttribute("aria-describedby", say.id);
    this.#tones.append(say);
    const names = ["No skin tone", "Light", "Medium-light", "Medium", "Medium-dark", "Dark"];
    names.forEach((n, k) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "pp-emoji";
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(k === toneNow()));
      b.setAttribute("aria-label", n);
      b.title = n;
      b.textContent = hand ? this.#data.withTone(hand, k) : "";
      b.addEventListener("click", () => {
        void setTone(k);
        this.#paintTone();
        this.#showTones(false);
        this.#draw();
        this.#paintFooter();
        this.#toneButton.focus();
      });
      b.addEventListener("keydown", (e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          const all = [...this.#tones.querySelectorAll("button")];
          const at = all.indexOf(b) + (e.key === "ArrowRight" ? 1 : -1);
          all[(at + all.length) % all.length]?.focus();
        }
      });
      this.#tones.append(b);
    });
    (this.#tones.querySelector('[aria-checked="true"]') as HTMLElement | null)?.focus();
  }

  // -------------------------------------------------------------------------------------------
  // Moving and choosing.

  #setActive(i: number, scroll = true) {
    if (!this.#flat.length) return;
    this.#active = Math.max(0, Math.min(this.#flat.length - 1, i));
    if (scroll) {
      const r = this.#rows[this.#flat[this.#active]?.row ?? 0];
      if (r) {
        const st = this.#scroller.scrollTop;
        const h = this.#scroller.clientHeight;
        // A section's first row shows its name too.
        const head =
          this.#rows[(this.#flat[this.#active]?.row ?? 0) - 1]?.kind === "head" ? HEAD : 0;
        if (r.top - head < st) this.#scroller.scrollTop = r.top - head;
        else if (r.top + ROW > st + h) this.#scroller.scrollTop = r.top + ROW - h;
      }
    }
    this.#draw();
    this.#paintFooter();
  }

  /** The emoji in the same column of the row `step` rows away, sections and all. */
  #vertical(step: number): number {
    const f = this.#flat[this.#active];
    if (!f) return 0;
    let ri = f.row;
    for (;;) {
      ri += step;
      const r = this.#rows[ri];
      if (!r) return this.#active;
      if (r.kind === "cells" && r.items.length)
        return r.items[Math.min(f.col, r.items.length - 1)] ?? this.#active;
    }
  }

  #searchKey(e: KeyboardEvent) {
    if (imeEvent(e)) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      this.#grid.focus();
    } else if (e.key === "Enter" && this.#flat.length) {
      e.preventDefault();
      if (e.altKey) this.#paintFooter(true);
      else this.#choose(this.#active, e.shiftKey);
    }
  }

  #endPress() {
    if (this.#press) clearTimeout(this.#press.timer);
    this.#press = undefined;
  }

  #gridKey(e: KeyboardEvent) {
    if (imeEvent(e)) return;
    const page = Math.max(1, Math.floor(this.#scroller.clientHeight / ROW) - 1);
    const move = (to: number) => {
      e.preventDefault();
      this.#setActive(to);
    };
    switch (e.key) {
      case "ArrowRight":
        return move(this.#active + 1);
      case "ArrowLeft":
        return move(this.#active - 1);
      case "ArrowDown":
        return move(this.#vertical(1));
      case "ArrowUp": {
        const f = this.#flat[this.#active];
        // From the first row, back to the search.
        if (f && this.#vertical(-1) === this.#active) {
          e.preventDefault();
          this.#search.focus();
          return;
        }
        return move(this.#vertical(-1));
      }
      case "PageDown":
        return move(this.#vertical(page));
      case "PageUp":
        return move(this.#vertical(-page));
      case "Home":
        return move(0);
      case "End":
        return move(this.#flat.length - 1);
      case "Enter":
        e.preventDefault();
        if (e.altKey) this.#paintFooter(true);
        else this.#choose(this.#active, e.shiftKey);
        return;
      default:
        // Typing goes to the search.
        if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
          this.#search.focus();
        }
    }
  }

  #jump(key: string) {
    const si = this.#sections.findIndex((s) => s.key === key);
    const r = this.#rows.find((x) => x.section === si);
    if (!r) return;
    this.#scroller.scrollTop = r.top;
    const first = this.#flat.findIndex((f) => f.section === si);
    if (first >= 0) this.#setActive(first, false);
    this.#draw();
  }

  /** The category button follows the scroll. */
  #followCategory() {
    const st = this.#scroller.scrollTop + 1;
    let si = 0;
    for (const r of this.#rows) if (r.top <= st) si = r.section;
    const key = this.#sections[si]?.key;
    for (const b of this.#cats.querySelectorAll<HTMLElement>(".pp-ep-cat"))
      b.classList.toggle("pp-ep-here", b.dataset.key === key);
  }

  #choose(i: number, keepOpen: boolean) {
    const f = this.#flat[i];
    if (!f) return;
    this.#put(this.#textOf(i), keepOpen, capital(f.e.name));
  }

  /**
   * Put an emoji in: in place of the text the card stands in for, if the note still holds it there,
   * or else at the caret; one change of its own each time, so one Cmd-Z takes back each.
   */
  #put(text: string, keepOpen: boolean, name: string) {
    const view = this.view;
    const choose = this.#o.choose;
    if (choose) {
      this.close(false);
      choose(text);
      announce(`${name} chosen`);
      return;
    }
    if (!view) return this.close(false);
    const insert = text + (this.#o.after ?? "");
    const r = this.#holds() ? this.#range : undefined;
    const at = view.state.selection.main;
    const next =
      this.#next !== undefined && this.#next <= view.state.doc.length ? this.#next : undefined;
    const from = r ? r.from : (next ?? at.from);
    const to = r ? r.to : (next ?? at.to);
    view.dispatch({
      changes: { from, to, insert },
      ...(this.#o.put
        ? this.#o.put(from, from + insert.length)
        : { selection: { anchor: from + insert.length }, scrollIntoView: true }),
      userEvent: "input.complete",
      // At rest, a control's change: the only kind of your own the note takes then (resting.ts).
      annotations: [
        isolateHistory.of("full"),
        ...(isResting(view.state) ? [control.of(true)] : []),
      ],
    });
    // Only the first stands in for `/emo`; more with Shift go after it, before any space after.
    this.#range = undefined;
    this.#next = from + text.length;
    announce(`${name} inserted`);
    if (keepOpen) {
      this.#place();
      return;
    }
    this.close(false);
  }

  /** Put the card under the caret, or above it when there is no room below. */
  #place() {
    const view = this.view;
    const at =
      this.#range && this.#holds() ? this.#range.from : (view?.state.selection.main.head ?? 0);
    const c = this.#o.anchor?.getBoundingClientRect() ??
      view?.coordsAtPos(Math.min(at, view.state.doc.length)) ?? {
        left: 40,
        bottom: 40,
        top: 40,
      };
    const w = this.dom.offsetWidth || 352;
    const h = this.dom.offsetHeight || 400;
    const left = Math.max(8, Math.min(c.left - 8, window.innerWidth - w - 8));
    const below = c.bottom + 6;
    const top = below + h > window.innerHeight - 8 && c.top - h - 6 > 8 ? c.top - h - 6 : below;
    this.dom.style.left = `${left}px`;
    this.dom.style.top = `${Math.max(8, top)}px`;
  }

  /**
   * Close the card. With `cancel` (Escape), the text it stood in for is removed, as one change of
   * its own, so the line is as before `/` and one Cmd-Z brings `/emo` back. The focus goes back to
   * the note with the caret where it was.
   */
  close(cancel: boolean) {
    if (this.#closed) return;
    this.#closed = true;
    this.#endPress();
    document.removeEventListener("pointerdown", this.#outside, true);
    this.dom.remove();
    if (current === this) current = undefined;
    const view = this.view;
    if (!view) {
      this.#o.back?.focus();
      this.#o.onClose?.();
      return;
    }
    if (cancel && this.#holds() && this.#range && this.#range.to > this.#range.from) {
      const r = this.#range;
      view.dispatch({
        changes: { from: r.from, to: r.to },
        selection: { anchor: r.from },
        userEvent: "delete",
        annotations: isolateHistory.of("full"),
      });
    }
    // At rest the note keeps its block cursor and the focus goes back to it, not to a caret.
    if (isResting(view.state)) focusOwner(view);
    else view.focus();
    this.#o.onClose?.();
  }

  /** For tests: the emoji drawn in the grid now, in order. */
  drawn(): string[] {
    return [...this.#grid.querySelectorAll(".pp-ep-cell .pp-emoji")].map(
      (s) => s.textContent ?? "",
    );
  }
  get height() {
    return this.#height;
  }
}

/** The polite region a screen reader hears "Rocket inserted" from. */
let region: HTMLElement | null = null;
function announce(text: string) {
  if (!region) {
    region = document.createElement("div");
    region.className = "assist-announce";
    region.setAttribute("role", "status");
    region.setAttribute("aria-live", "polite");
    document.body.append(region);
  }
  region.textContent = text;
}
