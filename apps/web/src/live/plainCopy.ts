// Copy as plain text (the selection bar's Copy menu, decided 3 November 2026): the words as they
// read on the page, without Markdown's marks, for places that would show them as typed (a chat, a
// form, a message). Links become their shown words, list markers • and 1., a heading's # and a
// quote's > go, and code keeps its words but not its fences. Pure text work, checked on its own.

/** A list item's marker and box: `- `, `* `, `+ `, `1. `, `1) `, with `[ ]` or `[x]` after. */
const ITEM = /^(\s*)(?:([-*+])|(\d+)[.)])\s+(?:\[[ xX]\]\s+)?/;
const FENCE = /^\s*(`{3,}|~{3,})/;

/** A stand-in for words kept aside: control characters a note's text does not hold. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the stand-ins are control characters
const STANDS = /\u0001(\d+)\u0002/g;
const stand = (n: number) => `\u0001${n}\u0002`;

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** A link's shown words: its own, or the note's name, or the heading it goes to in this note. */
const shownOf = (name: string, anchor: string | undefined, shown: string | undefined) =>
  (
    shown ??
    (name.trim() || (anchor?.startsWith("#") ? anchor.slice(1).split("#").pop() : "") || "")
  ).trim();

/** The marks inside a line: emphasis, code, highlights, links, note links and pictures. */
function inline(line: string): string {
  // Inline code first, so the words inside keep every mark and backslash as written; then
  // characters written with a backslash so they would not be read as marks. Each is kept aside
  // as a stand-in and given back as itself at the end.
  const kept: string[] = [];
  const keep = (t: string) => {
    kept.push(t);
    return stand(kept.length - 1);
  };
  const held = line
    .replace(/(?<!\\)(`+)([^`]|[^`].*?[^`])\1(?!`)/g, (_m, _t, code: string) =>
      keep(
        code.length > 1 && code.startsWith(" ") && code.endsWith(" ") ? code.slice(1, -1) : code,
      ),
    )
    .replace(/\\([\\`*_{}[\]()#+\-.!|~=>%^])/g, (_m, c: string) => keep(c));
  return (
    held
      // Comments, hidden on the page.
      .replace(/%%.*?%%/g, "")
      // Tags and attributes of inline HTML left out, a line break a space.
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<\/?[a-z][\w-]*(?:\s[^<>]*)?\/?>/gi, "")
      // Pictures and embeds: their words or the note's name.
      .replace(/!\[\[([^\]|#^]*)([#^][^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_m, name, anchor, shown) =>
        shownOf(name, anchor, shown),
      )
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      // Note links: the words shown, or the note's name (a heading or block after it is left out;
      // a heading in this note is its name).
      .replace(/\[\[([^\]|#^]*)([#^][^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_m, name, anchor, shown) =>
        shownOf(name, anchor, shown),
      )
      // Footnote marks as [1].
      .replace(/\[\^([^\]\s]+)\]/g, "[$1]")
      // Links to an address: their words; an address in <> as itself.
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<((?:https?:\/\/|mailto:)[^>\s]+)>/g, "$1")
      // Emphasis, strikethrough and highlights. Underscores only at a word's edge, so snake_case
      // and 中_文 stay as they are.
      .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "$2")
      .replace(/(?<![\p{L}\p{N}_*])\*(?=\S)(.+?)(?<=\S)\*(?!\*)/gu, "$1")
      .replace(/(?<![\p{L}\p{N}_])_(?=\S)(.+?)(?<=\S)_(?![\p{L}\p{N}_])/gu, "$1")
      .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, "$1")
      .replace(/==(?=\S)(.+?)(?<=\S)==/g, "$1")
      .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_m, e: string) => ENTITIES[e] ?? _m)
      .replace(/ {2,}/g, (m, at: number) => (at === 0 ? m : " "))
      .replace(STANDS, (m, n: string) => kept[Number(n)] ?? m)
  );
}

/** A table's row as its cells, a tab between them; its line of dashes left out. */
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

/** The Markdown given, as plain text: what the page shows, with lists marked • and 1. */
export function plainText(markdown: string): string {
  const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
  const out: string[] = [];
  let fence: string | null = null;
  let comment = false;
  for (const raw of markdown.split(/\r?\n/)) {
    // A quote's marks first, so code in a quote is code too.
    const body = raw.replace(/^(\s*)(?:>\s?)+/, "$1");
    const f = FENCE.exec(body);
    if (fence) {
      // Inside code: its lines as written, the closing fence left out.
      if (f && (f[1] as string)[0] === fence[0] && (f[1] as string).length >= fence.length) {
        fence = null;
        continue;
      }
      out.push(body);
      continue;
    }
    if (f) {
      fence = f[1] as string;
      continue;
    }
    // A comment over several lines, from a line starting %% to the next %%: hidden on the page,
    // left out here.
    if (comment) {
      if (body.includes("%%")) comment = false;
      continue;
    }
    if (/^\s*%%/.test(body) && !/^\s*%%.*%%/.test(body)) {
      comment = true;
      continue;
    }
    let line = body;
    // A callout's kind (its title stays).
    if (/^\s*\[![\w-]+\][+-]?\s*$/.test(line)) continue;
    line = line.replace(/^(\s*)\[![\w-]+\][+-]?\s+/, "$1");
    // A table: its line of dashes left out, each row's cells with a tab between.
    if (TABLE_RULE.test(line) && line.includes("-") && line.includes("|")) continue;
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const cells = line
        .trim()
        .slice(1, -1)
        .split(/(?<!\\)\|/);
      out.push(cells.map((c) => inline(c.trim())).join("\t"));
      continue;
    }
    // A footnote's own line: its mark as [1], then its words.
    line = line.replace(/^(\s*)\[\^([^\]\s]+)\]:\s*/, "$1[$2] ");
    // A heading's #.
    line = line.replace(/^(\s*)#{1,6}\s+/, "$1").replace(/\s+#+\s*$/, "");
    // A list's marker: • for a bullet or a task, the number for a numbered item.
    const m = ITEM.exec(line);
    if (m) line = `${m[1]}${m[3] ? `${m[3]}. ` : "• "}${line.slice(m[0].length)}`;
    // A rule on its own line is left out.
    if (/^\s*(?:[-*_]\s*){3,}$/.test(body)) continue;
    out.push(inline(line));
  }
  return out.join(eol);
}
