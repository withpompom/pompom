// A page's title for a link (docs/link-titles-plan.md, section 4.3). The page is untrusted data, so
// it is only parsed, never run, and no title is better than a wrong one in someone's note: a
// challenge, error or sign-in page gives none.
import type { Element, Parents, Root, Text } from "hast";
import { fromParse5 } from "hast-util-from-parse5";
import { type DefaultTreeAdapterMap, defaultTreeAdapter, parse } from "parse5";

/** The longest title written, in whole characters. */
export const TITLE_MOST = 200;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** One space between words; no control or direction-changing characters; at most 200 characters. */
export function cleanTitle(raw: string): string {
  const flat = raw
    // Direction marks and overrides, and the byte-order mark. Joiners stay: emoji and Persian use them.
    .replace(/[‎‏‪-‮⁦-⁩﻿]/g, "")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim();
  const chars = Array.from(graphemes.segment(flat), (s) => s.segment);
  return chars.length > TITLE_MOST
    ? `${chars
        .slice(0, TITLE_MOST - 1)
        .join("")
        .trimEnd()}…`
    : flat;
}

/** Whole titles that are a page saying it is not the page. Lower case, with no closing dots. */
const NOT_A_TITLE = new Set([
  "just a moment",
  "attention required",
  "access denied",
  "forbidden",
  "403",
  "403 forbidden",
  "404",
  "404 not found",
  "not found",
  "page not found",
  "500",
  "internal server error",
  "502 bad gateway",
  "bad gateway",
  "503",
  "503 service unavailable",
  "service unavailable",
  "error",
  "captcha",
  "security check",
  "one more step",
  "are you a robot",
  "are you human",
  "verify you are human",
  "loading",
  "please wait",
  "sign in",
  "signin",
  "log in",
  "login",
  "sign up",
  "请稍候",
  "请登录",
  "登录",
  "登陆",
  "注册",
  "安全验证",
  "验证",
  "访问被拒绝",
  "拒绝访问",
  "无法访问",
  "页面不存在",
  "页面未找到",
  "找不到页面",
  "错误",
  "加载中",
]);

/** Between a title's parts and a site's name. A colon is not one: "Not Found: A Memoir" is a title. */
const PARTS = /\s+[-–—|·•]\s+/;

const said = (s: string) =>
  s
    .toLowerCase()
    .replace(/(?:\.{2,}|…|。+)$/u, "")
    .trim();
/** As said, for the refusal phrases only: "Attention Required!" (Codex review). Not for a site's
 * own name, where "Science!" is a title of its own. */
const refusal = (s: string) =>
  said(s)
    .replace(/[!！]+$/u, "")
    .trim();

/** A cookie-consent page standing in front of the page: "Before you continue to YouTube", Google's
 * own in Chinese (16 November 2026: a link to a video was titled so). */
const CONSENT =
  /^(?:before you continue(?: to \S+)?|在您?继续(?:访问|使用)\s*\S.*之前|在繼續(?:前往|使用)\s*\S.*之前)$/u;

/** Whether a title is only a page's way of saying it is not the page, any site's name taken off. */
export function falseTitle(title: string): boolean {
  if (NOT_A_TITLE.has(refusal(title)) || CONSENT.test(said(title))) return true;
  const parts = title.split(PARTS);
  if (parts.length < 2 || parts.length > 3) return false;
  return (
    NOT_A_TITLE.has(refusal(parts[0] as string)) || NOT_A_TITLE.has(refusal(parts.at(-1) as string))
  );
}

const SIGN_IN = new Set(["login", "signin", "sign-in", "log-in", "accounts", "sso"]);

/** A whole path segment, or the host's first part, that says sign in. */
function signInWords(url: URL): Set<string> {
  const words = url.pathname.toLowerCase().split("/").filter(Boolean);
  words.push(url.hostname.toLowerCase().split(".")[0] as string);
  return new Set(words.filter((w) => SIGN_IN.has(w)));
}

/** Whether the page ended at a cookie-consent site (consent.youtube.com, consent.google.com) the
 * pasted address was not on. */
export function sentToConsent(first: string, final: string): boolean {
  const label = (u: string) => new URL(u).hostname.toLowerCase().split(".")[0];
  return label(final) === "consent" && label(first) !== "consent";
}

/** Whether the page ended at a sign-in address the pasted one did not have. */
export function sentToSignIn(first: string, final: string): boolean {
  const had = signInWords(new URL(first));
  for (const w of signInWords(new URL(final))) if (!had.has(w)) return true;
  return false;
}

/** The first element of a name, in document order; by a list, not by recursion, so a page nested
 * thousands deep cannot overflow the stack (Codex review, 16 November 2026). `skip` names elements
 * whose insides are not the page's own. */
function find(root: Parents, name: string, skip?: ReadonlySet<string>): Element | undefined {
  const todo: Parents[] = [root];
  while (todo.length) {
    const node = todo.pop() as Parents;
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = node.children[i];
      if (child?.type === "element" && !skip?.has(child.tagName)) todo.push(child);
    }
    if (node !== root && node.type === "element" && node.tagName === name) return node;
  }
  return undefined;
}

/** What a body's <title> may not be inside: a picture's or a formula's own title, or markup a
 * browser with scripts on never reads (Codex review, 16 November 2026). */
const NOT_THE_PAGES = new Set(["svg", "math", "noscript", "template", "iframe", "object"]);

/** How deep a page may nest before it is not read at all. Real pages stay well under 100; the
 * parser's work for each tag grows with the depth, so a page nested tens of thousands deep held the
 * parser for seconds (Codex review, 16 November 2026; the user: "cap it before the freeze"). The parse
 * itself runs in a worker with a time and memory limit (title-read.ts); this only ends deep pages
 * sooner. */
export const MOST_DEPTH = 500;

/**
 * How many elements, attributes and comments a page's tree may hold; what comes after is left out,
 * and the page keeps the title it gave by then. The parser opens every unclosed `<b>` again in each
 * new paragraph, so 100 KB could make millions, and a worker thread that far past its memory can end
 * the whole process, the server with it (Claude review, 25 December 2026). No cap on bytes stops
 * that. A real page's title and icons come long before the 50,000th, even on a page of more.
 */
export const MOST_MADE = 50_000;
/** The only elements whose attributes are kept: nothing else's are read here, and a long list of
 * classes on a tag opened again and again came to more than all the rest (Claude review 2). */
const ATTRIBUTES_OF = new Set(["base", "link", "meta", "annotation-xml"]);

class StopParsing extends Error {}
/** Thrown past `MOST_MADE`: what was made so far is the page. */
class Enough extends Error {}

/** Whether a parsed tree nests deeper than `most`, counted by a list, not by recursion. The parser's
 * open elements are not the tree's depth: a `</form>` closes its form on the stack but leaves it an
 * ancestor, so 300 of `<form><div></form>` keep 303 open and nest a title 603 deep (Codex review,
 * 17 November 2026). A template's content counts as its children. */
function deeperThan(root: DefaultTreeAdapterMap["parentNode"], most: number): boolean {
  const todo: [DefaultTreeAdapterMap["node"], number][] = [[root, 0]];
  while (todo.length) {
    const [node, depth] = todo.pop() as [DefaultTreeAdapterMap["node"], number];
    if (depth > most) return true;
    if ("childNodes" in node) for (const c of node.childNodes) todo.push([c, depth + 1]);
    if ("content" in node && node.content) todo.push([node.content, depth + 1]);
  }
  return false;
}

/**
 * A page's tree, or null when it nests deeper than `MOST_DEPTH` or the parser cannot take it. The
 * parser's own count of open elements, told to the tree as each is opened and closed, ends a deep
 * page while it is parsed, however it is written (stray end tags, "<div/>", drawings, comments);
 * the finished tree's depth is then measured too, since elements a parser has closed can still
 * hold what follows. A page of more than `MOST_MADE` pieces is its first ones.
 */
export function parsePage(html: string, most = MOST_DEPTH): Root | null {
  let depth = 0;
  let made = 0;
  let doc: ReturnType<typeof defaultTreeAdapter.createDocument> | undefined;
  const make = (pieces: number) => {
    made += pieces;
    if (made > MOST_MADE) throw new Enough();
  };
  const treeAdapter: typeof defaultTreeAdapter = {
    ...defaultTreeAdapter,
    createDocument() {
      doc = defaultTreeAdapter.createDocument();
      return doc;
    },
    createElement(name, space, attrs) {
      make(1 + attrs.length);
      return defaultTreeAdapter.createElement(name, space, ATTRIBUTES_OF.has(name) ? attrs : []);
    },
    createCommentNode(data) {
      make(1);
      return defaultTreeAdapter.createCommentNode(data);
    },
    // A second <html> or <body> tag's attributes, added to the first's: none is read.
    adoptAttributes() {},
    onItemPush() {
      if (++depth > most) throw new StopParsing();
    },
    onItemPop() {
      depth--;
    },
  };
  try {
    // As hast-util-from-html parses: scripting off, so <noscript> holds markup, as a reader sees it.
    try {
      parse(html, { treeAdapter, scriptingEnabled: false });
    } catch (e) {
      if (!(e instanceof Enough)) throw e;
    }
    if (!doc || deeperThan(doc, most)) return null;
    return fromParse5(doc) as Root;
  } catch {
    return null;
  }
}

const textOf = (e: Element) =>
  e.children
    .filter((c): c is Text => c.type === "text")
    .map((c) => c.value)
    .join("");

/** The content of a `<meta property=...>` or `<meta name=...>`, in the head. */
function meta(head: Element, name: string): string {
  for (const c of head.children) {
    if (c.type !== "element" || c.tagName !== "meta") continue;
    const p = c.properties;
    if (p.property === name || p.name === name) return String(p.content ?? "");
  }
  return "";
}

/** How far from 32 pixels a `sizes` is; an icon that gives none is most likely a small one. */
function fromThirtyTwo(sizes: unknown): number {
  const words = Array.isArray(sizes) ? sizes.map(String) : String(sizes ?? "").split(/\s+/);
  const sides = words.map((w) => /^(\d+)x\d+$/i.exec(w)?.[1]).filter(Boolean);
  return sides.length ? Math.min(...sides.map((s) => Math.abs(Number(s) - 32))) : 16;
}

const web = (url: URL) => url.protocol === "http:" || url.protocol === "https:";

/**
 * Where a page's icon may be, best first: the `<link rel="icon">` nearest to 32 pixels, then
 * `/favicon.ico` at the page's site. Never an SVG, which is refused again by its bytes.
 */
export function iconAddresses(html: string, final: string): string[] {
  return iconsOf(parsePage(html), final);
}

/** `iconAddresses` from a page already parsed; a page the parser could not take gives only the
 * site's usual icon. */
export function iconsOf(tree: Root | null, final: string): string[] {
  const page = new URL(final);
  const head = tree ? find(tree, "head") : undefined;
  const found: { address: string; off: number }[] = [];
  if (head) {
    let base = page;
    const baseTag = find(head, "base");
    try {
      if (baseTag?.properties.href) base = new URL(String(baseTag.properties.href), page);
    } catch {
      // A base that cannot be read is no base.
    }
    for (const c of head.children) {
      if (c.type !== "element" || c.tagName !== "link") continue;
      const rel = c.properties.rel;
      const words = (Array.isArray(rel) ? rel.map(String) : String(rel ?? "").split(/\s+/)).map(
        (w) => w.toLowerCase(),
      );
      if (!words.includes("icon") || !c.properties.href) continue;
      if (/svg/i.test(String(c.properties.type ?? ""))) continue;
      try {
        const address = new URL(String(c.properties.href), base);
        if (web(address) && !/\.svg$/i.test(address.pathname))
          found.push({ address: address.toString(), off: fromThirtyTwo(c.properties.sizes) });
      } catch {
        // An address that cannot be read is skipped.
      }
    }
  }
  const best = found.sort((a, b) => a.off - b.off)[0]?.address;
  const usual = new URL("/favicon.ico", page).toString();
  return best && best !== usual ? [best, usual] : [usual];
}

const bareHost = (url: URL) => url.hostname.toLowerCase().replace(/^www\./, "");

/** Second-level endings under a country's code, so "bbc.co.uk"'s own name is "bbc". Not the whole
 * public suffix list: a host this misses only loses the address's words. */
const UNDER_COUNTRY = new Set(["co", "com", "org", "net", "ac", "gov", "edu", "ne", "or", "go"]);

/** The host's own name, the part before its public ending: "example" for console.example.com. */
function mainName(url: URL): string {
  const labels = bareHost(url).split(".");
  if (labels.length < 2) return labels[0] ?? "";
  const country = (labels.at(-1) as string).length === 2;
  const under = labels.length > 2 && country && UNDER_COUNTRY.has(labels.at(-2) as string);
  return labels.at(under ? -3 : -2) as string;
}

/** Letters and digits only, lower case: names compared ignoring case, spaces and punctuation. */
const compact = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const wordsIn = (s: string) =>
  s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** A path segment, decoded; the raw one when it cannot be. */
function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Segments that are never a page's words: a language, or a site's filler. */
const LANGUAGE = /^[a-z]{2}(?:[-_](?:[a-z]{2}|hans|hant))?$/i;
const FILLER = new Set(["index", "home", "app", "www", "default"]);
/** The longest address words added, in whole characters. */
const WORDS_MOST = 60;

/**
 * The readable words of an address's path (docs/link-titles-plan.md, "a for titles"): its segments,
 * decoded, a file ending dropped, split at "-", "_" and "."; a segment counts only if every part is
 * letters (no digits, not a long hex or an id), it is more than one or two Latin letters, and it
 * is not a language code or a filler. The last
 * two that count, first letter capitalised, at most 60 characters. The query and the fragment are
 * never read. Empty when none counts.
 */
export function addressWords(url: URL): string {
  const kept: string[] = [];
  for (const raw of url.pathname.split("/")) {
    // Only a page's own file ending: "hello.world" and "node.js" are words (Claude review).
    const segment = decoded(raw).replace(/\.(?:s?html?|php|aspx?|jsp|cfm|cgi)$/i, "");
    // One or two Latin letters are a code or a language ("/p/", "/en/"), never a page's words; two
    // Chinese characters are a word ("笔记").
    if (!segment || /^[a-z]{1,2}$/i.test(segment) || segment.length > 30 || LANGUAGE.test(segment))
      continue;
    if (FILLER.has(segment.toLowerCase())) continue;
    const parts = segment.split(/[-_.]+/).filter(Boolean);
    const words = parts.length > 0 && parts.every((w) => /^[\p{L}\p{M}]+$/u.test(w));
    if (!words || /^[0-9a-f]{8,}$/i.test(parts.join(""))) continue;
    kept.push(parts.join(" "));
  }
  const joined = kept.slice(-2).join(" ").toLowerCase();
  if (!joined) return "";
  const chars = Array.from(graphemes.segment(joined), (g) => g.segment);
  const cut =
    chars.length > WORDS_MOST
      ? `${chars
          .slice(0, WORDS_MOST - 1)
          .join("")
          .trimEnd()}…`
      : joined;
  return cut.charAt(0).toLocaleUpperCase() + cut.slice(1);
}

/**
 * Whether a title is only an app's name: it matches the page's own name for itself (`og:site_name`,
 * `application-name`, `apple-mobile-web-app-title`), ignoring case, spaces and punctuation; or it is
 * at most four words, holds the host's own name, and shares no word with the address's path. So
 * "Example Elements Console" on /billing/overview is, and "Home - BBC News" on /news is not.
 */
function appName(title: string, head: Element, url: URL): boolean {
  const own = compact(title);
  if (!own) return false;
  for (const name of ["og:site_name", "application-name", "apple-mobile-web-app-title"])
    if (compact(meta(head, name)) === own) return true;
  const words = wordsIn(title);
  const main = compact(mainName(url));
  // The host's name as a whole word: "Daily briefing" on ai.com holds "ai" only inside a word
  // (Codex review, 17 November 2026).
  if (words.length > 4 || !main || !words.includes(main)) return false;
  // "Lofi Girl - YouTube", "Lofi Girl-YouTube", "音乐｜YouTube": a page's title with its site's name
  // beside it, not an app's name. Any part without the host's name is the page's own (Claude and
  // Codex reviews); a hyphenated app's name is left as it is, which loses only the address's words.
  const parts = title.split(/[-–—|｜·•:：/\\]/u);
  if (parts.length > 1 && parts.some((p) => compact(p) && !wordsIn(p).includes(main))) return false;
  // Shares no word with the path, read as text: a path's word inside the title counts, so Chinese,
  // written without spaces, is caught ("Example中文指南" on /中文/指南, Codex review).
  const said = title.toLowerCase();
  return !url.pathname
    .split("/")
    .flatMap((s) => wordsIn(decoded(s)))
    .some((w) => [...w].length >= 2 && said.includes(w));
}

/**
 * The title of a page's first part: `<title>`, then `og:title` when that is missing, empty or just
 * the site's name. Null when there is no title that can be trusted to be this page's.
 */
export function pageTitle(html: string, first: string, final: string): string | null {
  return titleOf(parsePage(html), first, final);
}

/** `pageTitle` from a page already parsed; a page the parser could not take has no title that can
 * be trusted. */
export function titleOf(tree: Root | null, first: string, final: string): string | null {
  if (sentToSignIn(first, final) || sentToConsent(first, final)) return null;
  if (!tree) return null;
  const head = find(tree, "head");
  if (!head) return null;
  // In the head; else the body's own, as YouTube's playlists write it there (16 November 2026),
  // never a picture's <title> inside an <svg>.
  const body = find(tree, "body");
  const titleTag = find(head, "title") ?? (body ? find(body, "title", NOT_THE_PAGES) : undefined);
  const title = titleTag ? cleanTitle(textOf(titleTag)) : "";
  const site = said(cleanTitle(meta(head, "og:site_name")));
  const host = bareHost(new URL(final));
  const justTheSite = (t: string) => !t || said(t) === site || said(t) === host;
  const best = justTheSite(title) ? cleanTitle(meta(head, "og:title")) || title : title;
  // An app's shell page names only the app; its address says which page (17 November 2026: "a
  // for titles"). Without readable words it stays as before.
  const page = new URL(final);
  // A title that is only the host stays no title: it is not a name the site gave itself.
  if (best && said(best) !== host && !falseTitle(best) && appName(best, head, page)) {
    const words = addressWords(page);
    if (words) return cleanTitle(`${best} · ${words}`);
  }
  if (!best || justTheSite(best)) return null;
  return falseTitle(best) ? null : best;
}

/** All the words inside an element, nested ones too, never inside markup a reader does not see. */
function allText(e: Element): string {
  let out = "";
  for (const c of e.children) {
    if (c.type === "text") out += c.value;
    else if (c.type === "element" && !NOT_THE_PAGES.has(c.tagName)) out += allText(c);
  }
  return out;
}

/** A title without its site's name at the end ("Title | Site", "Title - Site"), when it names one. */
function withoutSite(title: string, site: string): string {
  if (!site) return title;
  const last = [...title.matchAll(new RegExp(PARTS.source, "g"))].pop();
  if (last?.index !== undefined && said(title.slice(last.index + last[0].length)) === said(site))
    return title.slice(0, last.index).trim();
  return title;
}

/**
 * A saved web page's own name, for a dropped `.html` file (29 November 2026: a saved page was
 * proposed as "!doctype html"): its `<title>`, then `og:title`, then its first `<h1>`, the site's
 * name taken off; else its file name with underscores as spaces, its extension and a trailing site
 * name dropped. The page is untrusted data, only parsed, never run (rule 9).
 */
export function savedPageName(html: string, fileName = ""): string {
  const tree = parsePage(html);
  const head = tree ? find(tree, "head") : undefined;
  const body = tree ? find(tree, "body") : undefined;
  const site = head ? cleanTitle(meta(head, "og:site_name")) : "";
  const titleTag = head ? find(head, "title") : undefined;
  const h1 = body ? find(body, "h1", NOT_THE_PAGES) : undefined;
  for (const raw of [
    titleTag ? textOf(titleTag) : "",
    head ? meta(head, "og:title") : "",
    h1 ? allText(h1) : "",
  ]) {
    const title = withoutSite(cleanTitle(raw), site);
    if (title && !falseTitle(title) && (!site || said(title) !== said(site))) return title;
  }
  const name = cleanTitle(
    fileName
      .replace(/\.x?html?$/i, "")
      .replace(/[_]+/g, " ")
      .replace(/\s*\(\d+\)$/, ""),
  );
  // The site's name dropped only as the file name's last whole words, written exactly as the site
  // writes it, and only when the file was named with underscores, as browsers save a page
  // ("Title_Site.html"): "A_slow_river" keeps "river" when the site is called River (Claude review).
  const words = site.split(/\s+/).filter(Boolean);
  const own = name.split(" ");
  const fromSite =
    words.length > 0 &&
    own.length > words.length &&
    /_/.test(fileName) &&
    own.slice(-words.length).join(" ") === words.join(" ");
  const kept = fromSite ? own.slice(0, -words.length).join(" ") : name;
  return falseTitle(kept) ? "" : kept;
}
