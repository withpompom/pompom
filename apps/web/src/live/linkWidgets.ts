// The pieces a drawn link is made of besides its words: a day's words, a web link's mark, a note's
// folder and a heading's step. Shared by the note's drawing (livePreview.ts) and a table cell's
// (cellLinks.ts), so a link reads the same in both.

import { WidgetType } from "@codemirror/view";
import { typeset } from "./mathsPreview.ts";

/** A link's words drawn in place of what is written: a daily note's day. */
export class LinkWords extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(other: LinkWords) {
    return other.text === this.text;
  }
  /** Part of the link, as the ›: a click on the words is a click on the link. */
  ignoreEvent() {
    return false;
  }
  toDOM() {
    const s = document.createElement("span");
    s.textContent = this.text;
    return s;
  }
}

/**
 * A web link's ↗ or its site's icon, one per link, in front of its words, where nothing typed after
 * the link moves it (16 November 2026: "A, icon in front of every link"). Not the words' own
 * pseudo-element:
 * another mark inside the words (a word the spell check marks, an emoji) splits them into several
 * pieces, and each piece drew one (16 November 2026). Part of the link, as the words are: a
 * click on it opens what they open.
 */
export class SiteMark extends WidgetType {
  constructor(
    readonly url: string,
    readonly icon: string | undefined,
  ) {
    super();
  }
  eq(other: SiteMark) {
    return other.url === this.url && other.icon === this.icon;
  }
  ignoreEvent() {
    return false;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-lp-site";
    s.dataset.lpUrl = this.url;
    s.setAttribute("aria-hidden", "true");
    if (this.icon) s.setAttribute("style", this.icon);
    return s;
  }
}

/** After a link, its note's folder, quietly, when another note has the same name. */
export class LinkFolder extends WidgetType {
  constructor(readonly folder: string) {
    super();
  }
  eq(other: LinkFolder) {
    return other.folder === this.folder;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-lp-link-folder";
    s.textContent = `\u00a0·\u00a0${this.folder}`;
    return s;
  }
}

/** Between a link's note and its heading, as Reading words it. */
export class HeadingStep extends WidgetType {
  eq() {
    return true;
  }
  /** Part of the link: a click on it is a click on the link (Cmd-click opens it). In WebKit the
   *  middle of "Part two › Details" falls on the ›, and the link did not open (the Dock app's gate). */
  ignoreEvent() {
    return false;
  }
  toDOM() {
    const s = document.createElement("span");
    s.textContent = " › ";
    return s;
  }
}
export const headingStep = new HeadingStep();

/** Maths in a line, drawn as its formula. */
export class Maths extends WidgetType {
  constructor(readonly tex: string) {
    super();
  }
  eq(other: Maths) {
    return other.tex === this.tex;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-lp-math";
    try {
      typeset(s, this.tex, false, false);
    } catch {
      s.textContent = this.tex;
    }
    return s;
  }
}
