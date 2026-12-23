// Completion's rules in numbers (docs/completion-plan.md, sections 1, 2 and 11), in one place, so
// the quality check (`pnpm quality:completion --tune --rule name=value`) can try others on its
// tuning half. Nothing else changes them. Tuned in step 7 (4 November 2026) on the realistic
// vault's tuning half and judged once on its checking half; the user's own stats tune them further.
export const COMPLETION_RULES = {
  /** A word's leader is at least this many times as used as the next that is not a longer form, */
  wordLead: 3,
  /** and holds, with its longer forms, at least this share of the uses of words with its start. */
  wordShare: 0.8,
  /** A phrase's next word followed its context at least this many times, */
  phraseUses: 3,
  /** in at least this many paragraphs, */
  phraseParas: 2,
  /** at least this many times as often as any rival, "nothing" too, */
  phraseLead: 2,
  /** and at least this share of all that followed it. */
  phraseShare: 0.5,
  /** A two-word context seen this often decides alone; */
  phraseSeen: 3,
  /** seen less, the one word before is asked, and its next word needs at least this share. */
  phraseOneShare: 0.9,
  /** A Pinyin term is at least this many times as likely as the next the letters find (15.3), */
  pinyinLead: 2,
  /** and, unless a note is named by it, is used at least this many times */
  pinyinUses: 3,
  /** in at least this many notes. */
  pinyinNotes: 2,
  /** 1: a word only jieba put together (`found`) counts as a term; 0: it does not (step 13). */
  pinyinFound: 1,
};

/**
 * How much more a use in the note in front of you weighs when completing a word than a use elsewhere
 * (docs/completion-plan.md, section 3): the index adds it on top of the vault's count, so one use in
 * that note weighs 1 + NOTE_WEIGHT. Not a tuned rule.
 */
export const NOTE_WEIGHT = 4;
