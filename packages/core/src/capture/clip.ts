// Clip this page on the capture queue (docs/capture-step2-plan.md part F; docs/capture-plan.md
// sections 3, 4, 5 and 19): an address you chose is fetched by the guarded fetcher, its article
// read in a process that can reach nothing, written literally as Markdown, its pictures fetched and
// checked, and staged as a capture of kind `clip`, never in the vault, until you Keep it or Let it
// go. The queue's checker reads its words as read, its hidden fields for keys of a known shape and
// the addresses it was fetched at; Keep writes the note and its pictures as one change, like any
// capture's.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CommandError } from "../commands/registry.ts";
import { type PrivateReason, REASON_WORDS } from "../privacy/private-check.ts";
import { dayOn } from "../tasks/task-writes.ts";
import { Document as YamlDocument } from "../yaml-quiet.ts";
import { destination, literal } from "./article.ts";
import { PARTS_FILE } from "./check.ts";
import type { Part } from "./check-worker.ts";
import { extract, isPage, pageText } from "./extract.ts";
import {
  ADDRESS_WORDS,
  Clip,
  type FetcherOptions,
  FetchRefused,
  withoutTracking,
} from "./fetcher.ts";
import { noLinks } from "./names.ts";
import { keptPicture } from "./picture-bytes.ts";
import { type CaptureQueue, CONTENT_LIMIT, type Row } from "./queue.ts";

/** At most this many of a page's pictures are fetched; the rest stay as links. */
const MOST_PICTURES = 20;
/** Fewer words than this, and the page was read only in part. */
export const FEW_WORDS = 80;
/** A clip's own facts beside its parts: the card's and Keep's, never checked as words. */
export const CLIP_FILE = "clip.json";
/** The article as Markdown, its pictures' places marked. */
export const ARTICLE_FILE = "article.md";

/** What the card shows of a staged clip. */
export interface ClipCard {
  id: string;
  title: string;
  /** The address it was clipped from, its tracking taken off. */
  url: string;
  /** The address it ended at, after any redirect. */
  finalUrl: string;
  /** Kept as private unless you say otherwise, and why, in words. */
  privateDefault: boolean;
  reasons: string[];
  /** Whether all of the page could be read, or only part of it. */
  read: "full" | "part";
  words: number;
  /** The start of the note as it will read. */
  excerpt: string;
  pictures: number;
  picturesNotFetched: number;
}

/** A staged picture: its place in the article, its file in the clip's folder or its address. */
export interface StagedPicture {
  alt: string;
  src: string;
  file?: string;
  kind?: string;
}

/** What `clip.json` holds. */
export interface ClipFacts {
  url: string;
  finalUrl: string;
  /** The word naming the pictures' places in the article, which no page can know. */
  mark: string;
  pictures: StagedPicture[];
  read: "full" | "part";
  words: number;
  /** A clip staged before the queue: the reasons it was private for then, in words. */
  oldReasons?: string[];
}

/** A clip's facts, from its folder (kept/ once kept). */
export function clipFacts(q: CaptureQueue, row: Pick<Row, "id" | "state">): ClipFacts {
  return JSON.parse(readFileSync(join(folderOf(q, row), CLIP_FILE), "utf8")) as ClipFacts;
}

function folderOf(q: CaptureQueue, row: Pick<Row, "id" | "state">): string {
  return row.state === "kept" ? join(q.root, "kept", row.id) : join(q.root, row.id);
}

/** A picture's place in the written article, its words escaped as the writer escapes them. */
export const placesOf = (mark: string) =>
  new RegExp(String.raw`!\[(?:\\[\s\S]|[^\]\\\n])*\]\(<${mark}:(\d+)>\)`, "g");

/** A reason's code in the card's words. */
function inWords(code: string, facts: ClipFacts): string[] {
  if (code in REASON_WORDS) return [`It looks like it has ${REASON_WORDS[code as PrivateReason]}`];
  if (code in ADDRESS_WORDS) return [ADDRESS_WORDS[code as keyof typeof ADDRESS_WORDS]];
  if (code === "clipped-private")
    return facts.oldReasons?.length ? facts.oldReasons : ["It looked private when it was clipped"];
  if (code === "chosen") return ["You kept it privately"];
  if (code === "marked") return ["It was sent as private"];
  if (code === "found-again" || code === "found-again-unsure")
    return ["It was found again after Pompom repaired its captures"];
  if (code.startsWith("unread:")) return ["Pompom could not check all of it"];
  return [];
}

/** The card's view of a clip in the queue. */
export function clipCard(q: CaptureQueue, row: Row): ClipCard {
  const facts = clipFacts(q, row);
  const markdown = readFileSync(join(folderOf(q, row), ARTICLE_FILE), "utf8");
  const codes = JSON.parse(row.reasons) as string[];
  return {
    id: row.id,
    title: row.title,
    url: facts.url,
    finalUrl: facts.finalUrl,
    privateDefault: row.privacy !== "clear",
    reasons: [...new Set(codes.flatMap((c) => inWords(c, facts)))],
    read: facts.read,
    words: facts.words,
    excerpt: markdown.replace(placesOf(facts.mark), "").slice(0, 600).trim(),
    pictures: facts.pictures.filter((p) => p.file).length,
    picturesNotFetched: facts.pictures.filter((p) => !p.file).length,
  };
}

/** Why a clip could not be made, as the card says it. */
function refused(e: unknown): never {
  if (e instanceof FetchRefused) {
    if (e.reason === "signin") throw new CommandError("refused", "This page asks you to sign in.");
    throw new CommandError("refused", e.message);
  }
  throw e;
}

/** The files of a clip, with its parts listed: what the queue stages. */
export function clipFiles(c: {
  facts: ClipFacts;
  markdown: string;
  /** The article's words as read (not as Markdown), its title first. */
  words: string;
  fields: string;
  addresses: string[];
  pictures: Map<string, Uint8Array>;
  known?: string[];
}): { files: Map<string, Uint8Array>; contentBytes: number } {
  const files = new Map<string, Uint8Array>(c.pictures);
  const parts: Part[] = [
    { file: "words.txt", as: "text" },
    { file: "fields.txt", as: "fields" },
    { file: "addresses.txt", as: "address" },
  ];
  files.set("words.txt", Buffer.from(c.words));
  files.set("fields.txt", Buffer.from(c.fields));
  files.set("addresses.txt", Buffer.from(c.addresses.join("\n")));
  if (c.known?.length) {
    parts.push({ file: "known.json", as: "known" });
    files.set("known.json", Buffer.from(JSON.stringify(c.known)));
  }
  files.set(ARTICLE_FILE, Buffer.from(c.markdown));
  files.set(CLIP_FILE, Buffer.from(`${JSON.stringify(c.facts)}\n`));
  files.set(PARTS_FILE, Buffer.from(`${JSON.stringify(parts)}\n`));
  let contentBytes = 0;
  for (const [name, bytes] of files) if (name !== PARTS_FILE) contentBytes += bytes.length;
  return { files, contentBytes };
}

/**
 * Fetches and reads the page at an address and stages it in the queue as a capture of kind
 * `clip`; its id. Nothing is staged unless fetching and the reading both finish. The check is the
 * caller's to run.
 */
export async function clipPage(
  q: CaptureQueue,
  address: string,
  o: FetcherOptions & { clippedBy?: "terminal" },
): Promise<string> {
  let url: string;
  try {
    url = withoutTracking(address.trim());
  } catch {
    throw new CommandError("usage", "That is not a web address.");
  }
  const { clippedBy, ...fetching } = o;
  const clip = new Clip(fetching);
  let page: Awaited<ReturnType<Clip["page"]>>;
  try {
    page = await clip.page(url);
  } catch (e) {
    refused(e);
  }
  if (!isPage(page.type, page.body))
    throw new CommandError("refused", "This page could not be read: it is not a web page.");
  const html = pageText(page.type, page.body);
  const mark = `pompom-picture-${randomBytes(8).toString("hex")}`;
  const read = await extract({ html, url: page.url, mark });
  if (read.tried.length)
    throw new CommandError("refused", "This page could not be read safely, so nothing was kept.");
  if (!read.ok) throw new CommandError("refused", "This page could not be read.");
  if (read.words < 20 && read.password)
    throw new CommandError("refused", "This page asks you to sign in.");
  if (!read.markdown.trim()) throw new CommandError("refused", "This page could not be read.");

  // Its pictures, each fetched and checked, within the clip's budget and the queue's 25 MB for
  // one capture (with room for the words); a picture not fetched is a link.
  let budget = CONTENT_LIMIT - 4 * Buffer.byteLength(read.markdown) - 64 * 1024;
  const pictures = new Map<string, Uint8Array>();
  const staged: StagedPicture[] = [];
  for (const [i, p] of read.pictures.entries()) {
    const entry: StagedPicture = { alt: p.alt, src: p.src };
    if (i < MOST_PICTURES)
      try {
        const got = await clip.picture(p.src);
        const kept = keptPicture(got.body);
        if (kept && kept.bytes.length <= budget) {
          budget -= kept.bytes.length;
          entry.file = `picture-${i}.${kept.kind}`;
          entry.kind = kept.kind;
          pictures.set(entry.file, kept.bytes);
        }
      } catch {
        // Not fetched: kept as a link to it.
      }
    staged.push(entry);
  }
  const title = (read.title || new URL(page.url).hostname).trim();
  const { files, contentBytes } = clipFiles({
    facts: {
      url,
      finalUrl: page.url,
      mark,
      pictures: staged,
      read: read.words < FEW_WORDS ? "part" : "full",
      words: read.words,
    },
    markdown: read.markdown,
    // The article's words as read, not as written in Markdown (where `**password**: x\!` hides
    // the shape), each block on its own line; a public page's links are public, so their
    // addresses are left out (Codex review).
    words: `${read.title}\n${read.text}`,
    fields: read.fields,
    // The first address and every one it was sent on to.
    addresses: page.chain,
    pictures,
  });
  return q.stage({
    kind: "clip",
    route: "clip",
    title,
    files,
    contentBytes,
    ...(clippedBy ? { clippedBy } : {}),
  });
}

/** An address as kept: without its query and fragment unless the full one was asked for (D18). */
function keptAddress(url: string, full: boolean): string {
  if (full) return url;
  const u = new URL(url);
  u.search = "";
  u.hash = "";
  return u.toString();
}

/** A kept clip's properties, from trusted fields only, the title quoted. */
function properties(title: string, url: string, clipped: string): string {
  const doc = new YamlDocument({
    title: noLinks(title),
    source: "web",
    url: url.replaceAll("[", "%5B").replaceAll("]", "%5D"),
    clipped,
  });
  return `---\n${doc.toString({ defaultStringType: "QUOTE_DOUBLE", defaultKeyType: "PLAIN" })}---\n`;
}

/** A clip's picture as Keep places it: its bytes, its number in the article, and its words. */
export interface ClipPicture {
  bytes: Buffer;
  ext: string;
  /** The picture's number in the page, from 1, for its name. */
  number: number;
  /** Its words, made safe for a link's label. */
  alt: string;
  /** The token in the body that its embed replaces. */
  place: string;
}

/**
 * What Keep writes for a clip: the article with each fetched picture's place as a token for its
 * embed, a picture not fetched as a link to it, and the note's properties.
 */
export function clipPlan(
  q: CaptureQueue,
  row: Row,
  o: { fullAddress?: boolean },
): { body: string; files: ClipPicture[]; url: string; properties: (now: number) => string } {
  const dir = join(q.root, row.id);
  const facts = clipFacts(q, row);
  const markdown = readFileSync(join(dir, ARTICLE_FILE), "utf8");
  const token = `\u0000${randomBytes(8).toString("hex")}:`;
  const files: ClipPicture[] = [];
  const body = markdown.replace(placesOf(facts.mark), (_, n: string) => {
    const p = facts.pictures[Number(n)];
    if (!p) return "";
    if (p.file && p.kind) {
      if (p.file.includes("/") || p.file.includes("\\") || p.file.startsWith("."))
        throw new Error("A picture's name is not a file in the clip");
      const place = `${token}${files.length}\u0000`;
      files.push({
        bytes: readFileSync(join(dir, p.file)),
        ext: `.${p.kind}`,
        number: Number(n) + 1,
        alt: p.alt.replace(/[[\]|#^\n]/g, " ").trim(),
        place,
      });
      return place;
    }
    const label = literal(p.alt.replace(/\s+/g, " ").trim()) || "Picture";
    return `[${label}](<${destination(p.src, false)}>)`;
  });
  if (body.includes(`<${facts.mark}:`)) throw new Error("A picture's place was left in the clip");
  const url = keptAddress(facts.url, o.fullAddress === true);
  return {
    body: body.trimEnd(),
    files,
    url,
    properties: (now) => properties(row.title, url, dayOn(now)),
  };
}
