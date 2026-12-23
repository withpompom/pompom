import type { EditorView } from "@codemirror/view";

/**
 * A task just ticked fades from ink to the done grey over 200 ms, unless motion is reduced (21 November 2026). The line is drawn new when its box changes, so a CSS transition has nothing
 * to fade from: the fade runs on the new line once it is on the page.
 */
export function fadeDone(view: EditorView, at: number): void {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  requestAnimationFrame(() => {
    let line: HTMLElement | null = null;
    try {
      const { node } = view.domAtPos(at);
      line = (node instanceof HTMLElement ? node : node.parentElement)?.closest(".cm-line") ?? null;
    } catch {
      return;
    }
    if (!line?.classList.contains("cm-lp-task-done")) return;
    const from = getComputedStyle(view.contentDOM).color;
    const to = getComputedStyle(line).color;
    if (from !== to)
      line.animate([{ color: from }, { color: to }], { duration: 200, easing: "ease" });
  });
}
