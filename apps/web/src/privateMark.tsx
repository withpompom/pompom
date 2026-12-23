// The private mark beside a row's name: a lock, and for a saved answer private only through what it
// was made from, the reason in its tooltip (docs/answer-privacy-plan.md, section 7).

/** The mark's words: one reason for every saved answer made private by its sources. */
export const lockWords = (madeFrom?: boolean) =>
  madeFrom ? "Private: made from a note that is private or cannot be checked now." : "Private";

export function PrivateMark({ madeFrom }: { madeFrom?: boolean | undefined }) {
  const words = lockWords(madeFrom);
  return <span className="files-lock" role="img" aria-label={words} title={words} />;
}
