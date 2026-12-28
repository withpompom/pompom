// The names of what is not public, for one thing only: a link that reaches nothing may still name a
// note since moved into Private (boundary.ts, `outgoingJudge`).
import { decodeNamedCharacterReference } from "decode-named-character-reference";

const even = (s: string) => s.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();

/** A target as plain words: entities, percent signs and backslashes read, each once; lower case. */
function plainly(text: string): string {
  const s = text
    .replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z][a-z0-9]{1,31}));/gi, (m, hex, dec, name) => {
      if (name) return decodeNamedCharacterReference(name) || m;
      const n = hex ? Number.parseInt(hex, 16) : Number.parseInt(dec, 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    })
    .replace(/(?:%[0-9a-f]{2})+/gi, (m) => {
      try {
        return decodeURIComponent(m);
      } catch {
        return m;
      }
    })
    .replace(/\\(?=[!-/:-@[-`{-~])/g, "");
  return even(s);
}

/** The names of what is not public, made ready to be matched. */
export function netNames(names: Iterable<string>): Set<string> {
  return new Set([...names].map(even).filter((n) => n !== ""));
}

/** The names a link's target may give: the last part of its path as read, with and without ending. */
export function targetNames(target: string): string[] {
  return [plainly(target), even(target)].flatMap((t) => {
    const last = t.split("/").at(-1)?.trim() ?? "";
    return last === "" ? [] : [last, last.replace(/\.[a-z0-9]{1,5}$/, "").trim()];
  });
}

/**
 * Whether the target of a link that reaches nothing is one of these names all the same: the last part
 * of its path, with or without a file's ending. A note moved into Private by another program leaves
 * the links to its old place behind. As written too, since a name may hold a percent sign of its own.
 */
export function targetNamed(target: string, names: ReadonlySet<string>): boolean {
  return targetNames(target).some((n) => names.has(n));
}
