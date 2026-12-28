// Where a passage might go (docs/night-filing-plan.md, section 5), by signals 1 to 3 and no model:
// a link in the passage, a tag on it whose topic note exists, a title or alias it mentions. Each is
// evidence, not intent, and qualifies only when it is clear: a link not among three or more, a tag
// on the passage itself, a name mentioned twice or within the first ten words. A name finds a note
// alone only when distinctive and the passage has no link (sure bench, 21 November 2026); a link is
// sure only with words shared with its note, and a linked title two notes have ties (23 November). The heading
// it sits under counts as evidence. A short title early on, or a heading holding a title, finds a note
// alone only as a one-answer suggestion (24 November 2026). One destination by default, up to two
// more offered unticked; when two notes are equally likely nothing is picked.
import { mentions } from "../links/mentions.ts";
import { ADDRESS_ENDS } from "../markdown/address-end.ts";
import type { Passage } from "./passages.ts";

/** An address written bare, which Chinese punctuation ends as it does in the note. */
const ADDRESS = new RegExp(`<?\\b(?:[a-z][a-z0-9+.-]*://|www\\.)[^\\s>${ADDRESS_ENDS}]*>?`, "gi");

/** What signals need from the vault. */
export interface Topics {
  /** The note a link in `from` reaches, if any. */
  resolve(target: string, from: string, markdown: boolean): string | undefined;
  /** Notes found by this exact name, as the index keeps names (composed and lower case). */
  byName(key: string): string[];
  /** A note's title and aliases. */
  namesOf(path: string): string[];
  /** A note's words, as `topicWords` reads them, or an empty set if it cannot be read. */
  wordsOf(path: string): Set<string>;
}

export type Evidence =
  | { kind: "link"; to: string }
  | { kind: "tag"; tag: string }
  | {
      kind: "mention";
      name: string;
      times: number;
      early: boolean;
      /** A short title found on its own: a one-answer suggestion only (`shortTitle`). */
      short?: true;
    }
  | {
      kind: "heading";
      heading: string;
      /** A heading holding a note's title, found on its own: a one-answer suggestion only. */
      short?: true;
    };

export interface Candidate {
  path: string;
  evidence: Evidence[];
  score: number;
  /**
   * Whether it may go with the others in one press (Day-first plan, item 13): false for a link with
   * no tag beside it whose passage shares too few words with the note, and for a note found only by
   * a short title or a heading (24 November 2026), each of which needs its own answer.
   */
  sure: boolean;
}

export interface Destinations {
  /** The note the passage is most about, when one is clearly ahead. */
  to?: Candidate;
  /** Up to two more strong ones, offered unticked. */
  also: Candidate[];
  /** Equally likely notes, when nothing was picked: Pompom asks rather than guess. */
  tied: Candidate[];
}

const CJK = /[㐀-鿿豈-﫿]/u;
const CJK_RUN = /[㐀-鿿豈-﫿]+/gu;
const TOKEN = /[\p{L}\p{N}]+(?:['’.+#-][\p{L}\p{N}]+)*[+#]*/gu;

/** A link among this many others in one passage is a list of links, not a topic (section 5). */
const LIST_OF_LINKS = 3;
/**
 * A link is sure only with this many words shared between the passage and the note, each without
 * the note's title: a link tacked on unrelated text ("see also", "[[茶席]]这个词", a trailing link)
 * shares almost none (links round, sure bench sets 1 and 2, 23 November 2026).
 */
export const LINK_SUPPORT = 3;
/** A name counts as early when it starts within this many words. */
const EARLY_WORDS = 10;
/** Longest name looked for, in words, and in Chinese characters. */
const MAX_WORDS = 6;
const MAX_CHINESE = 12;

const key = (s: string) => s.normalize("NFC").toLowerCase().trim();

/** The same topic, whichever way it is written: `robot-arm`, `Robot arm`, `robot_arm`. */
export const topicKey = (s: string) =>
  key(s)
    .replace(/[-_\s]+/g, " ")
    .trim();

/** Names worth looking up: runs of up to six words, and runs of Chinese characters. */
function nameKeys(text: string): Set<string> {
  const out = new Set<string>();
  const words = [...text.replace(CJK_RUN, " ").matchAll(TOKEN)].map((m) => m[0]);
  for (let i = 0; i < words.length; i++)
    for (let n = 1; n <= MAX_WORDS && i + n <= words.length; n++)
      out.add(key(words.slice(i, i + n).join(" ")));
  for (const m of text.matchAll(CJK_RUN)) {
    const run = m[0];
    for (let i = 0; i < run.length; i++)
      for (let n = 2; n <= MAX_CHINESE && i + n <= run.length; n++) out.add(run.slice(i, i + n));
  }
  return out;
}

/** How many times `text` mentions `name`, and whether the first is within the first ten words. */
export function mentionsOf(text: string, name: string): { times: number; early: boolean } {
  const n = name.trim();
  if (!n || !mentions(text, n)) return { times: 0, early: false };
  const chinese = CJK.test(n);
  const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const word = "[\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}\\p{N}_]";
  const re = chinese
    ? new RegExp(escaped, "gu")
    : new RegExp(`(?<!${word})${escaped}(?!${word})`, "giu");
  const hits = [...text.matchAll(re)];
  const first = hits[0]?.index ?? 0;
  // Words before it, a Chinese character counting as half a word.
  const before = text.slice(0, first);
  const wordsBefore =
    (before.replace(CJK_RUN, " ").match(TOKEN)?.length ?? 0) +
    (before.match(new RegExp(CJK_RUN.source, "gu"))?.join("").length ?? 0) / 2;
  return { times: hits.length, early: wordsBefore < EARLY_WORDS };
}

/** Common English words, never topical support. */
const STOP = new Set(
  "the a an and or but to of in on at for with is was are be it i my me we you he she they this that there then so not no just about from as by have had has do did will would can could get got up out what which when where who why how all any some one two more most very really also too than into over after before again still only even back new now today tomorrow yesterday week weekend tonight said ask asked see look looked check checked note notes http https www com org net html".split(
    " ",
  ),
);
/** Chinese characters that are mostly grammar: a pair holding one says little about a topic. */
const GRAMMAR = new Set([..."的了是在我你他她它们也和就都着吗吧呢啊这那个"]);
/** Common Chinese pairs, never topical support. */
const STOP_PAIRS = new Set(
  "一个 一下 一些 一直 一起 没有 什么 时候 自己 就是 还是 可以 但是 因为 所以 已经 现在 今天 明天 昨天 不是 知道 觉得 有点 然后 这样 怎么 如果 应该 东西 事情 还有 不过 其实 可能 出来 起来 一样 不要 之前 之后 以后 开始 看看 一点".split(
    " ",
  ),
);

/**
 * The words that say what a text is about: words of three letters or more in an alphabet, not
 * common ones, and each pair of neighbouring Chinese characters between common pairs and grammar. Links
 * (their words are the link's, not the passage's), addresses, code and properties are left out.
 */
export function topicWords(text: string): Set<string> {
  // A shortcut reference, [words], is a link when a definition, [words]: address, names it.
  const defined = [...text.matchAll(/^ {0,3}\[([^\]]+)\]:/gm)].map((m) =>
    (m[1] ?? "").trim().toLowerCase(),
  );
  const t = text
    .normalize("NFC")
    .replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, " ")
    .replace(/(`+)[\s\S]*?\1/g, " ")
    .replace(/!?\[\[[^\]]*\]\]/g, " ")
    .replace(/!?\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/!?\[[^\]]*\]\[[^\]]*\]/g, " ")
    .replace(/^ {0,3}\[[^\]]+\]:.*$/gm, " ")
    .replace(/!?\[([^\]]*)\]/g, (all, label: string) =>
      defined.includes(label.trim().toLowerCase()) ? " " : all,
    )
    .replace(/<[a-z][a-z0-9+.-]*:\/\/[^\s>]*>/gi, " ")
    .replace(ADDRESS, " ")
    .replace(/<?[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+>?/gu, " ");
  const out = new Set<string>();
  for (const m of t.toLowerCase().matchAll(/\p{Script=Latin}[\p{Script=Latin}'’-]{2,}/gu))
    if (!STOP.has(m[0])) out.add(m[0]);
  // Common pairs and grammar characters cut a run into pieces first, so no pair straddles them
  // (一直没有 gives nothing, not 直没).
  for (const m of t.matchAll(CJK_RUN)) {
    const run = [...m[0]];
    const cut = run.map((c) => GRAMMAR.has(c));
    for (let i = 0; i + 1 < run.length; i++)
      if (STOP_PAIRS.has(`${run[i]}${run[i + 1]}`)) cut[i] = cut[i + 1] = true;
    for (let i = 0; i + 1 < run.length; i++)
      if (!cut[i] && !cut[i + 1]) out.add(`${run[i]}${run[i + 1]}`);
  }
  return out;
}

/** How many words a passage shares with a note, neither counting the note's names (title, aliases). */
export function sharedWords(passage: string, note: Set<string>, names: string[]): number {
  const own = new Set(names.flatMap((n) => [...topicWords(n)]));
  let n = 0;
  for (const w of topicWords(passage)) if (!own.has(w) && note.has(w)) n++;
  return n;
}

/** Too short or too plain a name to find by mention alone. */
function tooPlain(name: string): boolean {
  const n = name.trim();
  return CJK.test(n) ? n.length < 2 : n.length < 3;
}

/**
 * A name distinctive enough to name a home on its own: three words or more, or four Chinese
 * characters or more. Shorter names (a person, Seeds, 活着, Tyre pressure) are as often ordinary
 * words or passing mentions, so they only support a note a link or tag found. A name in both
 * scripts is not looked up as one (names are keyed per script), so it gets no rule of its own.
 */
export function distinctive(name: string): boolean {
  const n = name.trim();
  const chinese = (n.match(new RegExp(CJK_RUN.source, "gu")) ?? []).join("").length;
  const words = n.replace(CJK_RUN, " ").match(TOKEN)?.length ?? 0;
  return words >= 3 || chinese >= 4;
}

/**
 * A short title that may still find its note alone, as a one-answer suggestion never in the
 * one-press set (24 November 2026, through Desk: "how about a + c?", on "MacBook Air" and
 * "Pompom Dev" finding nothing): a note's whole title, not an alias, of two words or more in an
 * alphabet and no Chinese, that is not already distinctive. It must start within the first ten
 * words. A one-word title (a person, Seeds) still only supports, as do Chinese names under four
 * characters, which the decision does not cover.
 */
export function shortTitle(name: string, title: string | undefined): boolean {
  const n = name.trim();
  if (!title || key(n) !== key(title) || CJK.test(n) || distinctive(n)) return false;
  return (n.match(TOKEN)?.length ?? 0) >= 2;
}

/** A string matched as itself in a pattern. */
const escapeRe = (s: string) => s.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&");

/**
 * A nested tag's last part names a note only under its parents, in order, as the note's nearest
 * folders: #research/world-models is Research/World models.md or Work/Research/World models.md,
 * not Papers/World models.md nor World/Research/Models.md for #research/world/models.
 */
function underParents(tag: string, path: string): boolean {
  const parts = tag.split("/").slice(0, -1).map(topicKey);
  if (!parts.length) return true;
  const folders = path.split("/").slice(0, -1).map(topicKey);
  if (parts.length > folders.length) return false;
  const near = folders.slice(folders.length - parts.length);
  return parts.every((p, i) => p === near[i]);
}

const WEIGHT = { link: 4, tag: 3, mention: 2, heading: 1 } as const;

/**
 * Where `passage`, from the daily note at `from`, might go. `receives` says whether a note may be
 * a destination at all (section 5's eligibility and the Private rule); it is asked of every note a
 * signal names, before anything is ranked or counted.
 */
export function destinationsOf(
  passage: Passage,
  from: string,
  topics: Topics,
  receives: (path: string) => boolean,
  /**
   * Whether a note could take a filing at all, whatever this passage's answers and filings: a link
   * to one names the passage's home even once it is filed there. Defaults to `receives`.
   */
  home: (path: string) => boolean = receives,
): Destinations {
  const found = new Map<string, Evidence[]>();
  const note = (path: string, e: Evidence) => {
    if (path === from || !receives(path)) return;
    const list = found.get(path) ?? [];
    const at = list.findIndex((x) => x.kind === e.kind);
    if (at < 0) list.push(e);
    // A clear finding takes the place of a short one of its kind: a distinctive alias after the
    // short title still finds the note as before (Claude review, 27 November 2026).
    else if ((list[at] as { short?: true }).short && !(e as { short?: true }).short) list[at] = e;
    found.set(path, list);
  };

  // 1. Links, unless the passage is a list of them.
  const linked = new Set<string>();
  // Notes titled the same as one a bare link reaches, in another folder: the link could mean either.
  const namesakes = new Set<string>();
  for (const l of passage.links) {
    const to = topics.resolve(l.target, from, l.markdown);
    if (!to || !/\.md$/i.test(to)) continue;
    linked.add(to);
    // A link with a folder, a heading or a block names one note; a bare title two notes have does not.
    if (l.markdown || l.anchor || l.target.includes("/")) continue;
    // As the resolver reads it: [[Oolong.md]] is [[Oolong]].
    const bare = l.target.trim().replace(/\.md$/i, "");
    const k = topicKey(bare);
    for (const path of topics.byName(key(bare)))
      if (path !== to && /\.md$/i.test(path) && topicKey(topics.namesOf(path)[0] ?? "") === k)
        namesakes.add(path);
  }
  // Namesakes tie with the note the link reaches (each is noted only if it may take the passage);
  // they never make a passage a list of links.
  if (linked.size < LIST_OF_LINKS)
    for (const to of [...linked, ...namesakes]) note(to, { kind: "link", to });

  // 2. Tags on the passage whose topic note exists: a tag and a note of the same name are one topic.
  for (const tag of passage.tags) {
    const keys = new Set([topicKey(tag), topicKey(tag.split("/").pop() ?? tag)]);
    for (const k of keys)
      for (const path of new Set([
        ...topics.byName(k),
        ...topics.byName(k.replace(/ /g, "-")),
        ...topics.byName(k.replace(/ /g, "_")),
      ]))
        if (topics.namesOf(path).some((n) => topicKey(n) === k) && underParents(tag, path))
          note(path, { kind: "tag", tag });
  }

  // 3. Names mentioned twice, or once early on. A name inside a link is the link's, not a mention.
  // A tag's word is the tag's, not a mention of a name. A name finds a note on its own only when it
  // is distinctive and no link in the passage reaches a note that could take it (a link names its
  // home, filed there or not; names beside it are context; a link to a day, to a note not made yet
  // or to one that never takes a filing names none); otherwise it only supports a note a link or tag
  // found. Every tag the passage has is taken out, wherever it stands (after a bracket too).
  let plain = passage.text;
  for (const tag of [...passage.tags].sort((a, b) => b.length - a.length))
    plain = plain.replace(new RegExp(`#${escapeRe(tag)}(?![\\p{L}\\p{N}_/-])`, "giu"), " ");
  plain = plain.replace(/(^|\s)#[^\s#]+/gu, "$1");
  const byLinkOrTag = new Set(found.keys());
  // A list of links is not a topic (signal 1), so it names no home either.
  const namesAlone =
    linked.size >= LIST_OF_LINKS || ![...linked].some((to) => to !== from && home(to));
  for (const k of nameKeys(plain))
    for (const path of topics.byName(k)) {
      if (linked.has(path) || namesakes.has(path)) continue;
      for (const name of topics.namesOf(path)) {
        if (key(name) !== k || tooPlain(name)) continue;
        const m = mentionsOf(plain, name);
        if (!byLinkOrTag.has(path) && !(namesAlone && distinctive(name))) {
          // A short title alone: early, as a one-answer suggestion (24 November 2026).
          if (namesAlone && m.early && shortTitle(name, topics.namesOf(path)[0]))
            note(path, { kind: "mention", name, times: m.times, early: true, short: true });
          continue;
        }
        if (m.times >= 2 || (m.times === 1 && (m.early || distinctive(name))))
          note(path, { kind: "mention", name, times: m.times, early: m.early });
      }
    }

  // A short title alone never stands beside a clearer home: where any other note was found, the
  // notes found only by a short title go (sure bench, 27 November 2026: "Race day checklist for
  // the Hackney Half" tied, and the checklist, sure before, was offered nowhere). Before the
  // narrower-name rule, so a short title that goes never takes a mention from the home that stays.
  const shortOnly = (list: Evidence[]) =>
    list.every((e) => (e.kind === "mention" || e.kind === "heading") && e.short);
  if ([...found.values()].some((list) => !shortOnly(list)))
    for (const [path, list] of found) if (shortOnly(list)) found.delete(path);

  // A narrower name wins (review, 21 November 2026): a name found only inside another found
  // note's longer name ("Claude" inside "claude code") is counted only where it stands on its own,
  // and a note left with nothing is not suggested.
  // The wider names: those mentioned, and the names of notes found by a link or a tag, whose
  // words in the passage are theirs too (Sonnet review).
  const mentioned = [...found].flatMap(([path, list]) =>
    list.flatMap((e) =>
      e.kind === "mention"
        ? [{ path, name: e.name }]
        : e.kind === "link" || e.kind === "tag"
          ? topics.namesOf(path).map((name) => ({ path, name }))
          : [],
    ),
  );
  for (const [path, list] of found) {
    const at = list.findIndex((e) => e.kind === "mention");
    const e = list[at];
    if (!e || e.kind !== "mention") continue;
    const wider = mentioned.filter(
      (m) => m.path !== path && key(m.name) !== key(e.name) && mentionsOf(m.name, e.name).times > 0,
    );
    if (!wider.length) continue;
    let rest = plain;
    for (const m of wider) {
      const escaped = m.name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      // As a whole name, as mentionsOf reads it: "claude codex" is not "claude code" (Sonnet review).
      const word = "[\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}\\p{N}_]";
      const re = CJK.test(m.name)
        ? new RegExp(escaped, "gu")
        : new RegExp(`(?<!${word})${escaped}(?!${word})`, "giu");
      rest = rest.replace(re, (s) => " ".repeat(s.length));
    }
    const left = mentionsOf(rest, e.name);
    if (left.times >= 2 || (left.times === 1 && left.early))
      list[at] = { ...e, times: left.times, early: left.early };
    else list.splice(at, 1);
    if (list.length === 0) found.delete(path);
  }

  // The heading above it in the day: evidence for a note already found. Alone, when nothing else
  // named a home and no link placed one, a heading holding a note's whole title gives a one-answer
  // suggestion (24 November 2026); a name inside a link in the heading is the link's.
  // As for a short title: two words or more (two Chinese characters), never one word such as a
  // day's "## Work", a tag's or code's words are not the heading's, and a narrower title inside a
  // wider one found in the same heading goes (Claude review, 27 November 2026).
  if (found.size === 0 && namesAlone)
    for (const heading of passage.headingPath) {
      const bare = heading
        .replace(/!?\[\[[^\]]*\]\]/g, " ")
        .replace(/!?\[[^\]]*\]\([^)]*\)/g, " ")
        .replace(/`[^`]*`/g, " ")
        .replace(/(^|\s)#[^\s#]+/gu, "$1");
      const hits: { path: string; title: string }[] = [];
      for (const k of nameKeys(bare))
        for (const path of topics.byName(k)) {
          const title = topics.namesOf(path)[0];
          if (!title || key(title) !== k || tooPlain(title) || linked.has(path)) continue;
          const words = CJK.test(title)
            ? [...title.replace(/\s/g, "")].length
            : (title.match(TOKEN)?.length ?? 0);
          // Two Chinese characters are often one everyday word (工作, "work"): a Chinese title
          // needs three or more to stand alone (Claude's recheck, 28 November 2026).
          const enough = CJK.test(title) ? words >= 3 : words >= 2;
          if (enough && !hits.some((h) => h.path === path)) hits.push({ path, title });
        }
      for (const h of hits)
        if (
          !hits.some(
            (o) =>
              o !== h && key(o.title) !== key(h.title) && mentionsOf(o.title, h.title).times > 0,
          )
        )
          note(h.path, { kind: "heading", heading, short: true });
    }
  for (const heading of passage.headingPath)
    for (const [path, list] of found)
      if (topics.namesOf(path).some((n) => !tooPlain(n) && mentions(heading, n)))
        if (!list.some((e) => e.kind === "heading")) list.push({ kind: "heading", heading });

  // A link alone is sure only with topical support: enough words shared with the note itself.
  const sure = (path: string, evidence: Evidence[]) =>
    // Found only by a short title or a heading: its own answer (24 November 2026).
    // (a heading that only supports it does not make it sure).
    !evidence
      .filter((e) => e.kind !== "heading" || e.short)
      .every((e) => (e.kind === "mention" || e.kind === "heading") && e.short) &&
    (!evidence.some((e) => e.kind === "link") ||
      evidence.some((e) => e.kind === "tag") ||
      sharedWords(passage.source, topics.wordsOf(path), topics.namesOf(path)) >= LINK_SUPPORT);
  const ranked = [...found]
    .map(([path, evidence]) => ({
      path,
      evidence,
      score: evidence.reduce(
        (s, e) => s + WEIGHT[e.kind] + (e.kind === "mention" && e.times >= 3 ? 1 : 0),
        0,
      ),
      sure: sure(path, evidence),
    }))
    .sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1));
  const [first, second] = ranked;
  if (!first) return { also: [], tied: [] };
  if (second && second.score === first.score)
    return { also: [], tied: ranked.filter((c) => c.score === first.score) };
  // Unticked extras need a link or a tag: a name alone is too weak beside a clearer home.
  const strong = (c: Candidate) => c.evidence.some((e) => e.kind === "link" || e.kind === "tag");
  return { to: first, also: ranked.slice(1).filter(strong).slice(0, 2), tied: [] };
}

/**
 * Names of notes the passage mentions that are too short to find a home on their own (one or two
 * words, or under four Chinese characters: not `distinctive`), for the empty card to say a link
 * would (bug, 24 November 2026: "MacBook Air" in a paragraph, and nothing to echo). A name
 * inside a link or a tag is not a mention. Only notes `may` allows are named.
 */
export function shortNamesIn(
  passage: Passage,
  topics: Topics,
  may: (path: string) => boolean,
): string[] {
  let plain = passage.text.replace(/!?\[\[[^\]]*\]\]/g, " ").replace(/!?\[[^\]]*\]\([^)]*\)/g, " ");
  plain = plain.replace(/(^|\s)#[^\s#]+/gu, "$1");
  const out: string[] = [];
  for (const k of nameKeys(plain))
    for (const path of topics.byName(k))
      for (const name of topics.namesOf(path)) {
        if (key(name) !== k || tooPlain(name) || distinctive(name) || out.includes(name)) continue;
        if (mentionsOf(plain, name).times > 0 && may(path)) out.push(name);
      }
  return out;
}

/** The evidence in plain words, as the card says it: never a percentage. */
export function because(c: Candidate, title: (path: string) => string): string {
  const parts = c.evidence.map((e): string => {
    switch (e.kind) {
      case "link":
        return `it links to [[${title(e.to)}]]`;
      case "tag":
        return `it is tagged #${e.tag}`;
      case "mention":
        return e.times >= 2
          ? `it mentions ${e.name} ${e.times === 2 ? "twice" : `${e.times} times`}`
          : e.early
            ? `it mentions ${e.name} near its start`
            : `it mentions ${e.name}`;
      default:
        return `it is under the heading ${headingWords(e.heading)}`;
    }
  });
  const text = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
  return text ? `${text[0]?.toUpperCase()}${text.slice(1)}` : "";
}

/**
 * One short reason for a paragraph that could echo in several notes (review, 21 November
 * 2026): the kinds of evidence, each naming its notes once, "It mentions Pompom and claude code".
 */
export function becauseAll(cs: Candidate[], title: (path: string) => string): string {
  const and = (xs: string[]) =>
    xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? "");
  const by = {
    link: [] as string[],
    tag: [] as string[],
    mention: [] as string[],
    heading: [] as string[],
  };
  for (const c of cs)
    for (const e of c.evidence) {
      const word =
        e.kind === "link"
          ? `[[${title(e.to)}]]`
          : e.kind === "tag"
            ? `#${e.tag}`
            : e.kind === "mention"
              ? e.name
              : // A heading counts in the reason only where it found the note on its own.
                e.short
                ? headingWords(e.heading)
                : undefined;
      if (word && !by[e.kind].includes(word)) by[e.kind].push(word);
    }
  const parts = [
    ...(by.link.length ? [`it links to ${and(by.link)}`] : []),
    ...(by.tag.length ? [`it is tagged ${and(by.tag)}`] : []),
    ...(by.mention.length ? [`it mentions ${and(by.mention)}`] : []),
    ...(by.heading.length
      ? [`it is under the heading${by.heading.length > 1 ? "s" : ""} ${and(by.heading)}`]
      : []),
  ];
  const text = and(parts);
  return text ? `${text[0]?.toUpperCase()}${text.slice(1)}` : "";
}

/** A heading as words, for the card: a link as its text, never brackets, emphasis marks or code ticks. */
function headingWords(heading: string): string {
  return (
    heading
      .replace(/!?\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, t: string, a?: string) => a ?? t)
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[*`]+|~~/g, "")
      // An underscore is emphasis only at a word's edge: snake_case keeps its own.
      .replace(/(^|[^\p{L}\p{N}])_+|_+(?=[^\p{L}\p{N}]|$)/gu, "$1")
      .replace(/\s+/g, " ")
      .trim()
  );
}
