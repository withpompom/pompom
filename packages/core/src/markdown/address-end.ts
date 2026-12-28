// Where an address written bare ends. GFM ends one only at a space, so in Chinese, which puts none
// after its punctuation, `https://example.com，见` took the comma and every word after it (19 December
// 2026). Pompom ends it at Chinese punctuation too. The three parsers hold these same characters, in
// patches/ (micromark's and mdast's for core, lezer's for the editor); address-end.test.ts compares
// them with this list, so they change together. No Node or browser dependency, as tree.ts.

/** The characters that end a bare address, none of them special in a regular expression's `[...]`. */
export const ADDRESS_ENDS = "，。；：！？、（）【】《》〈〉「」『』〔〕“”‘’…—";

/**
 * An address in a line of Markdown, as a piece of a regular expression: one in `<...>` whole, whatever
 * is in it, or one written bare up to its end. For the readers of a line's own words (dates, repeats).
 */
export const ADDRESS_IN_LINE = `<https?://[^\\s<>]+>|https?://[^\\s${ADDRESS_ENDS}]+`;
