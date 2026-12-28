// The words of Remove the examples on Today and in Settings (docs/examples-day0-plan.md, step 4),
// from what `examples remove` answers. Only `Examples/` paths and why each was kept ever reach them
// (rule 8): never a note's words, never the notes that link an example.

/** Why an example was kept, as `examples remove` says it. */
export type KeptWhy = "changed" | "linked" | "embedded" | "pinned" | "named" | "not as shipped";

/** What `examples remove` answers, a preview or the removal itself. */
export interface Removal {
  removed: string[];
  kept: Array<{ path: string; why: KeptWhy }>;
  change: number | null;
  deletion: string | null;
  folderRemoved: boolean;
  preview: boolean;
  said: string;
}

const FOLDER = "Examples/";

/** Some examples are still as Pompom wrote them, so there is something to remove. */
export const anyLeft = (p: Removal | undefined) => !!p && p.removed.length > 0;

/** "1 example", "27 examples". */
export const examplesCount = (n: number) => `${n} example${n === 1 ? "" : "s"}`;

/** An example's name as the person knows it: the note's name, or the picture's file in Pictures. */
export function exampleName(path: string): string {
  const inFolder = path.startsWith(FOLDER) ? path.slice(FOLDER.length) : path;
  return inFolder.replace(/\.md$/i, "");
}

const WHY: Record<KeptWhy, string> = {
  changed: "you changed it",
  linked: "your notes link to it",
  embedded: "your notes show it",
  pinned: "you pinned it",
  named: "it names a topic on the Graph",
  "not as shipped": "not as Pompom wrote it",
};

/** One kept example, with why: "Lisbon budget: you changed it". */
export const keptLine = (k: { path: string; why: KeptWhy }) =>
  `${exampleName(k.path)}: ${WHY[k.why] ?? k.why}`;

/** The kept examples' lines, the first `most` of them, and how many more there are. */
export function keptLines(
  kept: Removal["kept"],
  most = 5,
): { lines: string[]; more: string | undefined } {
  const lines = kept.slice(0, most).map(keptLine);
  const rest = kept.length - lines.length;
  return { lines, more: rest > 0 ? `and ${rest} more` : undefined };
}

/** Before it acts: what goes and what stays. */
export function beforeWords(p: Removal): string {
  const n = p.removed.length;
  const k = p.kept.length;
  const goes = `${examplesCount(n)} ${n === 1 ? "goes" : "go"} to the trash`;
  return k === 0
    ? `${goes}. You can undo it.`
    : `${goes}. ${k} ${k === 1 ? "stays, as it is" : "stay, as they are"} yours now:`;
}

/** Settings' state line while examples remain. */
export const leftWords = (p: Removal) =>
  p.removed.length === 1
    ? "1 example is still as Pompom wrote it."
    : `${p.removed.length} examples are still as Pompom wrote them.`;

/** Settings' state line when none is left to remove: said plainly. */
export function noneLeftWords(p: Removal): string {
  const k = p.kept.length;
  if (k === 0) return "There are no examples to remove.";
  return `No examples left to remove. The ${k === 1 ? "one" : k} you changed or linked ${k === 1 ? "is" : "are"} yours.`;
}

/** After Undo: what came back. */
export const undoneWords = (n: number) =>
  n === 1 ? "Put back 1 example." : `Put back ${n} examples.`;

/** A change that touched the examples' folder, or the whole vault: what Today looks again after. */
export const touchesExamples = (c: { all?: boolean; paths?: string[] } | undefined) =>
  !!c && (c.all === true || (c.paths ?? []).some((p) => p === "Examples" || p.startsWith(FOLDER)));
