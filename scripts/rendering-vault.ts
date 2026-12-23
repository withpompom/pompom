// The rendering test set (fixtures/rendering-vault), laid over a copy of the sample vault. Daily/,
// Private/ and Attachments/ go to the same folders there; every other note goes into Rendering/,
// so no name meets one of the sample vault's. Shared by `pnpm screens` and the browser test.
import { cpSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

export const RENDERING_VAULT = join(import.meta.dirname, "../fixtures/rendering-vault");
const SAME_PLACE = new Set(["Daily", "Private", "Attachments"]);

/** Short names for the pictures, one per note, by the note's path inside the test set. */
const NAMES: Record<string, string> = {
  "README.md": "readme",
  "Long essay.md": "essay",
  "Daily/2026-10-09.md": "daily",
  "Pasted web page.md": "pasted",
  "Broken markdown.md": "broken",
  "Wide table.md": "wide-table",
  "Code in many languages.md": "code",
  "Maths.md": "maths",
  "Diagram.md": "diagram",
  "Nested callouts.md": "callouts",
  "Embeds of all kinds.md": "embeds",
  "中文笔记.md": "chinese",
  "Mixed 中英 with code.md": "mixed",
  "Long words and addresses.md": "long-words",
  "Private/Rendering secret.md": "private",
  "Grasp success by chunk length.md": "kept-pdf",
};

export interface RenderingNote {
  /** Where the note is in the vault the set was laid into. */
  path: string;
  /** A short name for its pictures. */
  name: string;
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

/** Where a file of the test set goes in the vault. */
const placeOf = (inSet: string) =>
  SAME_PLACE.has(inSet.split("/")[0] as string) ? inSet : `Rendering/${inSet}`;

/** Copy the test set into a vault (a copy of the sample vault); the notes it added, in order. */
export function layRenderingVault(vault: string): RenderingNote[] {
  const notes: RenderingNote[] = [];
  for (const file of files(RENDERING_VAULT).sort()) {
    const inSet = relative(RENDERING_VAULT, file).split("\\").join("/");
    const path = placeOf(inSet);
    cpSync(file, join(vault, path));
    if (!inSet.endsWith(".md")) continue;
    const name = NAMES[inSet] ?? inSet.replace(/\.md$/, "").replace(/[^A-Za-z0-9]+/g, "-");
    notes.push({ path, name: name.toLowerCase() });
  }
  return notes;
}
