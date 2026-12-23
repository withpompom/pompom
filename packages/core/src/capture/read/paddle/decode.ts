// The recogniser's output turned into text (docs/picture-reader-plan.md, section 2, item 1):
// PP-OCRv5's CTC head gives, for each of T steps, a probability for each of C classes, where class
// 0 is "blank", classes 1 to N are the dictionary's lines in order, and class N + 1 is a space.

/** The class names from the model's own dictionary file (one character a line). */
export function dictionary(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  return ["", ...lines, " "];
}

export type Decoded = { text: string; confidence: number };

/**
 * Greedy CTC decoding of one line: the likeliest class at each step, repeats merged, blanks
 * dropped. `probs` holds `steps` rows of `classes` values. Confidence is the mean probability of
 * the characters kept (0 when none are).
 */
export function decodeLine(
  probs: Float32Array,
  steps: number,
  classes: number,
  names: string[],
): Decoded {
  let text = "";
  let sum = 0;
  let kept = 0;
  let last = -1;
  for (let t = 0; t < steps; t++) {
    const row = t * classes;
    let best = 0;
    let bestP = probs[row] as number;
    for (let c = 1; c < classes; c++) {
      const p = probs[row + c] as number;
      if (p > bestP) {
        bestP = p;
        best = c;
      }
    }
    if (best !== 0 && best !== last) {
      text += names[best] ?? "";
      sum += bestP;
      kept++;
    }
    last = best;
  }
  return { text, confidence: kept ? sum / kept : 0 };
}

/**
 * A capital O read where a number's 0 stands, inside a number only: a run of digits, capital Os
 * and the points, commas and colons between them, with no letter or digit on either side, holding
 * a digit; there, an O beside a digit, or before a point and a digit, is a 0 ("O.1" is "0.1", "1O"
 * is "10", "2,OOO" is "2,000"). "O2", "H2O", "C10O", "1:OFF" and "2023.Over" stay as read. In many
 * fonts the two are one shape and the recogniser goes by the crop (the accuracy day, plan, Step 1
 * notes); the quotation check compares tokens, so "o" and "0" must not split a private number.
 */
export function numberShapes(text: string): string {
  return text.replace(/(?<![\p{L}\p{N}])[0-9O]+(?:[.,:][0-9O]+)*(?![\p{L}\p{N}])/gu, (m) => {
    if (!/\d/.test(m)) return m;
    for (let before = ""; before !== m; ) {
      before = m;
      m = m.replace(/(?<=\d[.,:]?)O|O(?=[.,:]\d)/g, "0");
    }
    return m;
  });
}
