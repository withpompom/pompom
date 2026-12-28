/** The parts of a key press that decide it, as KeyboardEvent has them. */
interface Press {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
}

/**
 * Whether Enter in the command bar belongs to the button or link holding the focus (`on`), so the
 * bar leaves it alone. Not in a box, where Enter is the bar's; not with Cmd or Ctrl, the bar's named
 * keys (new note, Ask Pompom) wherever the focus is; and not once the arrows, pressed on that same
 * control (`arrowsFrom`), have chosen a row: Enter is then that row's. The x that takes the quoted
 * words away keeps its Enter whatever the arrows did: the row lit may be Ask, which would send them.
 */
export function enterIsControls(
  e: Press,
  on: { readonly tagName: string; readonly className?: string },
  arrowsFrom: unknown,
): boolean {
  return (
    e.key === "Enter" &&
    !e.metaKey &&
    !e.ctrlKey &&
    (on.tagName === "BUTTON" || on.tagName === "A") &&
    (on !== arrowsFrom || on.className === "bar-about-x")
  );
}
