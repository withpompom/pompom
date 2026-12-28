// The key for capturing the screen, read from the keys pressed in Settings (docs/capture-step5-plan.md,
// "The key alone"): written as `capture key` takes it ("Cmd-Shift-8"), from the key's place on the
// keyboard, so Shift and Option never turn a digit into a sign.

/** Sent on the window when the Captures tray changes the key, so an open Settings reads it again. */
export const CAPTURE_KEY_EVENT = "pompom-capture-key";

type Pressed = Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

/** The modifiers held, in the order a key is written. */
const held = (e: Pressed) =>
  [e.metaKey && "Cmd", e.ctrlKey && "Ctrl", e.altKey && "Option", e.shiftKey && "Shift"].filter(
    (m): m is string => Boolean(m),
  );

/** Only a modifier went down: the key is still to come. */
export const onlyModifier = (e: Pressed) =>
  /^(?:Shift|Control|Alt|Meta)(?:Left|Right)$|^(?:CapsLock|Fn)$/.test(e.code);

/** The key pressed, or undefined while only modifiers are down or for a key Pompom cannot hold. */
export function captureKeyName(e: Pressed): string | undefined {
  const key = /^(?:Key([A-Z])|Digit([0-9])|(F(?:1[0-9]|20|[1-9])))$/.exec(e.code);
  const last = key?.[1] ?? key?.[2] ?? key?.[3];
  return last ? [...held(e), last].join("-") : undefined;
}
