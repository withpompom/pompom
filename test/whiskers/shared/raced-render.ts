/**
 * A page's problems without the one known race of a moved note: a render asked for under the path the
 * note has just left is "no note" by design (render-command.ts), never shown, and asked again where
 * the note went (the same race as `movedFrom` in test/browser.test.ts). At most one render for each
 * path in `left` is let pass, with its one console line; any other still fails.
 */
export function withoutRacedRenders(problems: string[], left: string[]): string[] {
  const free = new Set(left);
  let lines = 0;
  const kept = problems.filter((p) => {
    const note = /^status 404: \S+\/api\/render for (.+)$/.exec(p)?.[1];
    if (note === undefined || !free.delete(note)) return true;
    lines++;
    return false;
  });
  return kept.filter((p) => !(/^console: .*\b404 \(Not Found\)/.test(p) && lines-- > 0));
}
