import type { Note } from "./note.ts";
import type { Step } from "./steps.ts";

/** A pasteable test for a harness with test() and async walk(note, steps) in scope.
 * walk owns fixture creation (including note.pictures); this module never writes files.
 */
export function toTest(note: Note, steps: Step[], title: string): string {
  const literal = (value: unknown) =>
    JSON.stringify(value, null, 2).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
  return `test(${literal(title)}, async () => {\n  const note: Note = ${literal(note)};\n  const steps: Step[] = ${literal(steps)};\n  await walk(note, steps);\n});\n`;
}
