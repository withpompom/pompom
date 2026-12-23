// The note's headings for a screen reader (docs/one-page-plan.md, 2.5, and the spike): the editor
// keeps only the lines near the window in the page, so VoiceOver's heading list would hold two of a
// long note's hundred headings. A list of every heading, from the render map, out of sight but read
// aloud, lets a listener see the whole note and go to any part of it.
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { renderMap, setMap } from "./drawn.ts";

export const headingsForReaders = ViewPlugin.fromClass(
  class {
    nav: HTMLElement;
    shown = "";
    constructor(readonly view: EditorView) {
      this.nav = document.createElement("nav");
      this.nav.className = "sr-only note-outline";
      this.nav.setAttribute("aria-label", "Headings in this note");
      view.dom.append(this.nav);
      this.draw();
    }
    update(u: ViewUpdate) {
      // When a render comes, not on every key: the list is for finding one's way, not for typing.
      if (u.transactions.some((t) => t.effects.some((e) => e.is(setMap)))) this.draw();
    }
    draw() {
      const heads = (this.view.state.field(renderMap, false) ?? []).filter(
        (b) => b.kind === "heading" && b.fresh && b.text,
      );
      const key = heads.map((h) => `${h.depth}:${h.text}`).join("\n");
      if (key === this.shown) return;
      this.shown = key;
      const list = document.createElement("ol");
      heads.forEach((h, i) => {
        const li = document.createElement("li");
        const a = document.createElement("a");
        a.href = "#";
        // Read by a screen reader's own keys; out of Tab's way, which steps through the note's links.
        a.tabIndex = -1;
        a.textContent = `${"  ".repeat(Math.max(0, (h.depth ?? 1) - 1))}${h.text}`;
        a.setAttribute("aria-label", `Heading level ${h.depth ?? 1}: ${h.text}`);
        a.addEventListener("click", (e) => {
          e.preventDefault();
          // The same heading where it is now, by its place among the headings.
          const block = (this.view.state.field(renderMap, false) ?? []).filter(
            (b) => b.kind === "heading" && b.text,
          )[i];
          if (!block) return;
          this.view.dispatch({
            selection: { anchor: block.from },
            effects: EditorView.scrollIntoView(block.from, { y: "start", yMargin: 120 }),
          });
        });
        li.append(a);
        list.append(li);
      });
      this.nav.replaceChildren(list);
    }
    destroy() {
      this.nav.remove();
    }
  },
);
