// Links inside text that leaves Pompom in a handover (docs/chatbot-bridge-plan.md, section 5). A
// private note named by a link or an embed goes as its name in what the user chose (on Pompom's
// own screen and for a terminal holding the grant). Everywhere else (every passage Pompom adds,
// every embedded note, and what the terminal without the grant chose) links are resolved among
// public notes and files alone, and a link that reaches none, private, missing or not followed,
// goes as "(a note left out)", the same words whichever it is, so what goes out never tells a
// private note from one that is not there.
//
// Found in the parser's tree, the authority on what is a link: wikilinks, Markdown links and
// pictures, reference links by their definitions, and the definitions themselves, each with where
// it is in the text as parsed and the words it leaves in a paragraph's plain text
// (markdown/written-links.ts).
import { type WrittenLink, writtenLinks } from "../markdown/written-links.ts";
import type { Privacy } from "./classify.ts";

export { type WrittenLink, writtenLinks };

/** Where a link leads now, and how private that is; null when it is to be left as written. */
export type LinkJudge = (link: WrittenLink) => { path: string; privacy: Privacy } | null;

/** How a link not public is written instead; `was` is the link as written. */
export type PrivateWords = (path: string, was?: string, shows?: string) => string;

/**
 * `text[from, to)` with every link the judge says is not public written as `words(path)` instead,
 * the whole link however little of it falls inside the range, so a selection inside a link's
 * brackets never shows its target. Everything else exactly as it was.
 */
export function redactRange(
  text: string,
  from: number,
  to: number,
  links: readonly WrittenLink[],
  judge: LinkJudge,
  words: PrivateWords,
): string {
  let out = "";
  let at = from;
  for (const l of links) {
    if (l.end <= at || l.start >= to || l.target === "") continue;
    const j = judge(l);
    if (!j || j.privacy === "public") continue;
    out +=
      text.slice(at, Math.max(at, l.start)) + words(j.path, text.slice(l.start, l.end), l.words);
    at = Math.min(to, l.end);
  }
  return out + text.slice(at, to);
}

/** What goes instead of a link not public where no name may: the same words for all. */
export const unnamed: PrivateWords = (path) =>
  /\.md$/i.test(path) ? "(a note left out)" : "(a file left out)";

/**
 * `unnamed` with every line end the link had, and its quote marks or indent, so every line after a
 * link that was wrapped stays where it was: a reading of the result is compared with the note's,
 * place for place. They are held in a picture, which leaves no words: a line end among the words
 * would end a callout's title.
 */
export const unnamedInPlace: PrivateWords = (path, was = "", shows) => {
  const ends = was.match(/\n[ \t]*(?:>[ \t]*)*/g) ?? [];
  const lines = `![${ends.length ? ["x", ...ends.map((end) => `${end}x`)].join("") : ""}](-)`;
  // A link that leaves no words in what is sent (a picture, an embed, a picture inside a link) is
  // written as one with none, so the two readings stay place for place.
  if (was.startsWith("!") || shows?.trim() === "") return lines;
  return unnamed(path) + (ends.length ? lines : "");
};

/** What goes instead of a private target where its name may: its file name, as Copy writes it. */
export const named: PrivateWords = (path) => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return /\.md$/i.test(name) ? name.slice(0, -3) : name;
};

/** A link's target as a path, for its words alone: a note unless it names a file's extension. */
export const guessedPath = (target: string) =>
  /\.[a-z0-9]+$/i.test(target) ? target : `${target}.md`;

/**
 * Plain text with each needle's words written as its `instead`: longest first, so a name inside a
 * longer one is not half replaced. Matching more than the link itself only ever leaves out more.
 */
export function redactWords(
  text: string,
  needles: readonly { words: string; instead: string }[],
): string {
  let out = text;
  for (const n of [...needles]
    .filter((x) => x.words)
    .sort((a, b) => b.words.length - a.words.length))
    out = out.split(n.words).join(n.instead);
  return out;
}
