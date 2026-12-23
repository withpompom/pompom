/**
 * The window's title, which the browser's history, history sync and a shared screen all show: a
 * note's or a folder's name, or "Pompom" alone for one that is Private or not known to be public
 * (security card S2).
 */
export const windowTitle = (name: string | undefined, icon?: string) =>
  name === undefined ? "Pompom" : `${icon ? `${icon} ` : ""}${name} · Pompom`;
