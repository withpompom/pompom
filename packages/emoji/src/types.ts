// The shape of the bundled table (docs/emoji-plan.md, section 2), as packages/emoji/scripts/emoji-data.ts writes it.

/** One emoji: [emoji, group, order, version, en name, en words, zh name, zh words, short names, tones]. */
export type Row =
  | [string, number, number, number, string, string[], string, string[], string[]]
  | [string, number, number, number, string, string[], string, string[], string[], string[]];

export interface Table {
  /** Where the names came from, with its version. */
  source: string;
  /** The newest Unicode Emoji version in the table. */
  emojiVersion: number;
  /** The picker's categories in order: [order, key, English name]. */
  groups: [number, string, string][];
  rows: Row[];
}
