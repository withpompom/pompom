// The settings page's line on how word completion has helped (docs/completion-plan.md, section 6).

export interface Counts {
  shown: number;
  taken: number;
  declined: number;
  letters: number;
}
export interface CompletionStats {
  days: number;
  word: Counts;
  name: Counts;
  /** Absent from a server older than abbreviations (15.5). */
  abbreviation?: Counts;
  sequence: Counts;
  phrase: Counts;
  date: Counts;
}
export interface Helped {
  line: string;
}

/**
 * How completion has helped, in one plain line (docs/completion-plan.md, section 6): nothing until
 * something was shown.
 */
export function helpedOf(s: CompletionStats): Helped | undefined {
  const all = [s.word, s.name, s.abbreviation, s.sequence, s.phrase, s.date].filter(
    (c): c is Counts => c !== undefined,
  );
  const shown = all.reduce((n, c) => n + c.shown, 0);
  if (!shown) return undefined;
  const taken = all.reduce((n, c) => n + c.taken, 0);
  const declined = all.reduce((n, c) => n + c.declined, 0);
  const letters = all.reduce((n, c) => n + c.letters, 0);
  const num = (n: number) => n.toLocaleString("en-GB");
  const parts = [`${num(shown)} shown`, `${num(taken)} taken`];
  if (declined) parts.push(`${num(declined)} turned down`);
  parts.push(`${num(letters)} ${letters === 1 ? "letter" : "letters"} saved`);
  return { line: `Last ${s.days} days: ${parts.join(", ")}.` };
}
