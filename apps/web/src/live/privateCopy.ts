// What a copy made on the page may carry: never a private note's words out of a public one that
// embeds it. On its own, without the editor's code, since every page starts with it.

/**
 * What a private embed goes as: the label its own link reads as, as the public note shows it, or a
 * day's date. Never a label further in, which is the private note's words, nor the note's file name,
 * which the public note may call something else (Codex, 13 December 2026).
 */
export function privateName(m: Element): string {
  const own = [...m.children].find((c) => c.matches(".embed-source"))?.textContent;
  if (own) return own;
  if (!m.matches(".embed-day")) return "Private note";
  const path = m.getAttribute("data-path") ?? "";
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
}

/** The outermost private embed a place is in, itself included. */
function outermost(at: Element): Element | null {
  let found: Element | null = null;
  for (
    let e = at.closest("[data-private]");
    e;
    e = e.parentElement?.closest("[data-private]") ?? null
  )
    found = e;
  return found;
}

/**
 * A copy of the page's own selection (Reading, a preview, or the words of a block drawn in the note) that
 * reaches a private note embedded in a public one, as core marked it: that note goes as its name.
 * True when it handled the copy; a selection that reaches no such note is left to the browser.
 */
export function copyWithoutPrivate(e: ClipboardEvent, root: Element): boolean {
  const sel = root.ownerDocument.getSelection();
  if (!sel || sel.isCollapsed || !e.clipboardData) return false;
  const marked = [...root.querySelectorAll("[data-private]")];
  if (!marked.some((m) => sel.containsNode(m, true))) return false;
  const around = (at: Node) => outermost((at instanceof Element ? at : at.parentElement) ?? root);
  const named = (m: Element) => {
    const p = root.ownerDocument.createElement("p");
    p.textContent = privateName(m);
    return p;
  };
  const box = root.ownerDocument.createElement("div");
  for (let i = 0; i < sel.rangeCount; i++) {
    const range = sel.getRangeAt(i);
    // Wholly inside the private note: its name alone.
    const within = around(range.commonAncestorContainer);
    if (within) {
      box.append(named(within));
      continue;
    }
    const part = range.cloneContents();
    // One inside another goes with it, its name too: only the outermost is named in a public note.
    const marks = [...part.querySelectorAll("[data-private]")].filter((m) => outermost(m) === m);
    // One the selection begins or ends in is copied in part, perhaps without its label: the page's
    // own has it whole. The copy is in the page's order, so they are the first and the last.
    const first = around(range.startContainer);
    const last = around(range.endContainer);
    marks.forEach((m, n) => {
      const whole = n === 0 && first ? first : n === marks.length - 1 && last ? last : m;
      m.replaceWith(named(whole));
    });
    box.append(part);
  }
  e.preventDefault();
  e.clipboardData.setData("text/plain", box.textContent ?? "");
  e.clipboardData.setData("text/html", box.innerHTML);
  return true;
}

/**
 * For every place a note is drawn outside the editor (Reading, the preview beside a note, the card
 * over a link, the Graph's): the browser's own copy carried a private embed's words from all of
 * them (Codex, 13 December 2026). The editor and a table answer their own copies first; a field's
 * is its own.
 */
export function keepPrivateOutOfCopies(win: Window): void {
  win.addEventListener("copy", (e) => {
    const at = e.target;
    if (e.defaultPrevented || (at instanceof Element && at.matches("input, textarea"))) return;
    copyWithoutPrivate(e, win.document.body);
  });
}
