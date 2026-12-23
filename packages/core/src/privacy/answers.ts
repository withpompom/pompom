// Which notes are saved answers, and what they cite (docs/answer-privacy-plan.md, section 2), read
// the same way by the index and by the boundary's check that the index is current.
import type { ParsedNote } from "../markdown/parse.ts";
import { staysHere } from "../search/file-type.ts";

/**
 * Whether a note is a saved answer, by the parser's own reading of its properties, never a text
 * check: null when it is not; else whether its cites can be trusted (a `cites` list and
 * `cites_version: 2`) and each cite's exact path from the vault's root, or null for a cite that
 * names no exact path (a plain path, a short name with an anchor, anything not a whole wikilink).
 */
export function answerOf(note: ParsedNote): { ok: boolean; cites: (string | null)[] } | null {
  if (note.properties.kind !== "answer") return null;
  const list = note.properties.cites;
  const version = note.properties.cites_version;
  if (!Array.isArray(list)) return { ok: false, cites: [] };
  const cites = list.map((c) => {
    const m = typeof c === "string" ? /^\[\[([^\][|#^\n\r]+)\]\]$/.exec(c.trim()) : null;
    const target = m?.[1]?.trim();
    return target ? target : null;
  });
  return { ok: version === 2 || version === "2", cites };
}

/**
 * Whether an Ask origin is a note in the vault, and so can be cited: an opened file's place
 * (`//opened/<grant>/<file>`, apps/web/src/live/opened.ts) is not, and as a cite it would be a link
 * to nowhere naming an internal grant (E's review of card 1, 4 December 2026). Its answer still
 * goes to Private/Answers/: the origin's privacy cannot be told.
 */
export const citable = (path: string) => path !== "" && !path.startsWith("/");

/**
 * The `cites` a saved answer is written with (section 5): each path once, as a wikilink to its full
 * path from the vault's root without `.md`. `exact` is false when a name cannot be held by a link
 * (`[`, `]`, `|`, `#`, `^`, a line break) or is empty: such an answer goes to `Private/Answers/`.
 */
export function citesFor(paths: Iterable<string>): { cites: string[]; exact: boolean } {
  const cites = new Set<string>();
  let exact = true;
  for (const path of paths) {
    // A link's target is read trimmed: a name ending in a space ("Budget .md") keeps its `.md`, so
    // it is never read back as another note ("Budget.md").
    const short = path.replace(/\.md$/i, "");
    // So does a note named as a PDF or picture ("Report.pdf.md"): without it, the cite is the file's.
    const target = short.trim() === short && !staysHere(short) ? short : path;
    if (target === "" || target.trim() !== target || /[[\]|#^\n\r]/.test(target)) exact = false;
    else cites.add(`[[${target}]]`);
  }
  return { cites: [...cites], exact };
}
