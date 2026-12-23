// Rewriting history to forget a note, or a piece of text pasted by mistake. Pompom reads and writes
// git's objects itself: every object reachable from branches and tags that holds what is
// forgotten is rebuilt, with unchanged ones reused, so the cost follows what changed. Nothing
// here moves a ref; the caller applies the new values at once, in one transaction.
//
// Objects are handled as bytes (read as latin1, one character per byte), so names, messages and
// headers in any encoding come back exactly as they were unless they hold what is forgotten.
import { FORGOTTEN_NOTE, literal, wholeWord, withoutWord } from "./forgotten.ts";
import { type Git, RECORDED_COMMITTER, ZERO as ZERO_ID } from "./git.ts";
import { writeObject } from "./objects.ts";
import {
  joinRecords,
  listRecords,
  PRIVACY_LOST_REF,
  PRIVACY_REF,
  readRecordBlob,
} from "./privacy-records.ts";

export type ForgetTarget = { path: string } | { text: string };

/** What stands in for forgotten text. */
export const FORGOTTEN = "[forgotten]";

export interface Rewritten {
  /** Each ref that changed: its old and new value. */
  refs: Array<{ ref: string; old: string; new: string }>;
  /** Old object to new, for every object that changed. */
  objects: Map<string, string>;
  /** Blobs a forgotten note had, which must not stay in the store unless something else uses them. */
  dropped: Set<string>;
  /** Refs outside branches and tags that reach what is forgotten, which Pompom does not rewrite. */
  unreached: string[];
}

/** A string's UTF-8 bytes as a latin1 string, to search latin1-read objects. */
const bytesOf = (text: string) => Buffer.from(text, "utf8").toString("latin1");

/**
 * The byte strings to look for. Text with line breaks is also looked for with Windows line
 * endings, so a secret pasted either way is found.
 */
export function needles(target: ForgetTarget): string[] {
  if ("path" in target) return [];
  const all = new Set([target.text, target.text.replace(/\r?\n/g, "\n")]);
  for (const t of [...all]) if (t.includes("\n")) all.add(t.replace(/\n/g, "\r\n"));
  return [...all].map(bytesOf).sort((a, b) => b.length - a.length);
}

function replaceIn(text: string, finds: string[], by: string): string {
  let out = text;
  for (const f of finds) out = out.split(f).join(by);
  return out;
}

/** Scripts written without spaces between words: a title in one of them is found anywhere. */
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/**
 * Pompom's own lines at the end of a commit that moved files into the trash (`trashMarkers` in
 * history.ts), with the ids it makes. A save point's name that reads like one is only a name.
 */
const TRASH_LINES = /\n(?:\nPompom-Trash: \d{8}-\d{6}-[0-9a-z]{4})+\n$/;

/**
 * A forgotten note's title or path taken out of a message or a save point's name, as a whole word
 * only: forgetting `art` leaves "Restart" and "Party" as they were, and forgetting `art.md` leaves
 * "Start.md" (12 December 2026). Chinese is written without spaces, so a Chinese title goes
 * wherever it stands (`anywhere`). `text` is bytes as latin1.
 */
function wordReplacer(title: string, anywhere: boolean): (text: string) => string {
  const bytes = bytesOf(title);
  return (text) => {
    if (!text.includes(bytes)) return text;
    const raw = Buffer.from(text, "latin1");
    const read = raw.toString("utf8");
    // In another encoding the bytes cannot be read as letters: only plain ones join a word there.
    const known = Buffer.from(read, "utf8").equals(raw);
    const find = anywhere
      ? null
      : known
        ? wholeWord(title)
        : new RegExp(`(?<![A-Za-z0-9_])${literal(bytes)}(?![A-Za-z0-9_])`, "g");
    const whole = known ? read : text;
    const out = find
      ? withoutWord(whole, find).text
      : whole.split(known ? title : bytes).join(FORGOTTEN_NOTE);
    return known ? bytesOf(out) : out;
  };
}

/** The names Pompom writes for its own authors (`authorName` in history.ts), and its addresses. */
const OWN_AUTHORS = /^(?:You|Pompom|Another app) $/;
const OWN_ADDRESSES = new Set([
  ...["you", "pompom", "another-app"].map((name) => `${name}@pompom.invalid`),
  RECORDED_COMMITTER,
]);
/** The headers git gives a commit or a tag; any other holds words. */
const KNOWN_HEADERS = new Set([
  ...["tree", "parent", "object", "type", "tag", "author", "committer", "tagger"],
  ...["encoding", "gpgsig", "gpgsig-sha256", "mergetag"],
]);
/** The name of a save point's tag, made from its time (`savepoint` in history.ts). */
const SAVEPOINT_TAG = /^pompom\/\d{8}T\d{6}-[0-9a-f]{4}$/;

/**
 * Who and when on a commit or tag, each part on its own: the date, Pompom's own author names and
 * its own addresses are never touched; any other name or address is cleaned.
 */
function inIdentity(value: string, clean: (text: string) => string): string {
  const [, name, address, when] = /^([^<]*)<([^>]*)>(.*)$/s.exec(value) ?? [];
  if (name === undefined || address === undefined) return clean(value);
  const who = OWN_AUTHORS.test(name) ? name : clean(name);
  return `${who}<${OWN_ADDRESSES.has(address) ? address : clean(address)}>${when}`;
}

interface Entry {
  mode: string;
  /** The name's bytes, as latin1. */
  name: string;
  id: string;
}

function parseTree(bytes: Buffer): Entry[] {
  const out: Entry[] = [];
  let at = 0;
  while (at < bytes.length) {
    const space = bytes.indexOf(0x20, at);
    const nul = bytes.indexOf(0x00, space);
    out.push({
      mode: bytes.subarray(at, space).toString("latin1"),
      name: bytes.subarray(space + 1, nul).toString("latin1"),
      id: bytes.subarray(nul + 1, nul + 21).toString("hex"),
    });
    at = nul + 21;
  }
  return out;
}

/** Modes are read as numbers: older trees write a folder as "040000". */
const isFolder = (mode: string) => Number.parseInt(mode, 8) === 0o40000;
const isGitlink = (mode: string) => Number.parseInt(mode, 8) === 0o160000;

/** Forgotten text in a file's name: refused, so names never collide; forget the file by path. */
export class NameHoldsText extends Error {}

function treeBytes(entries: Entry[]): Buffer {
  return Buffer.concat(
    entries.flatMap((e) => [
      Buffer.from(`${e.mode} ${e.name}\0`, "latin1"),
      Buffer.from(e.id, "hex"),
    ]),
  );
}

/** A tag's message may end in a signature, which no longer matches once the tag changes. */
function withoutSignature(message: string): string {
  const at = message.search(/-----BEGIN (PGP|SSH) SIGNATURE-----/);
  return at < 0 ? message : message.slice(0, at);
}

/**
 * Build the forgotten history: every object reachable from branches and tags, with what is
 * forgotten left out, and new values for every branch and tag that changes.
 */
export async function rewrite(git: Git, target: ForgetTarget): Promise<Rewritten> {
  const { out } = await git.run(["for-each-ref", "--format=%(refname)%00%(objectname)"]);
  const refs = out
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [ref, id] = line.split("\0") as [string, string];
      return { ref, id };
    });
  const ours = refs.filter(
    (r) => r.ref.startsWith("refs/heads/") || r.ref.startsWith("refs/tags/"),
  );
  const result: Rewritten = { refs: [], objects: new Map(), dropped: new Set(), unreached: [] };
  const finds = needles(target);
  const by = bytesOf(FORGOTTEN);
  const path = "path" in target ? bytesOf(target.path) : null;
  const title = "path" in target ? (target.path.split("/").pop() ?? "").replace(/\.md$/i, "") : "";
  // Words in messages and names that point at what is forgotten: the text, or a note's path, and
  // its title in messages alone, as a whole word.
  const mentions = path ? [path] : finds;
  const holds = (s: string) => mentions.some((m) => s.includes(m));
  const clean =
    "path" in target ? wordReplacer(target.path, false) : (s: string) => replaceIn(s, mentions, by);
  const withoutTitle =
    title.length < 3 ? (s: string) => s : wordReplacer(title, NO_SPACES.test(title));
  const reader = await git.objectReader();
  const done = new Map<string, string>();
  try {
    const read = async (id: string) => {
      const o = await reader.get(id);
      if (!o) throw new Error(`Object ${id} could not be read`);
      return o;
    };
    const put = (old: string, type: string, text: string): string => {
      const id = writeObject(git.gitDir, type, Buffer.from(text, "latin1"));
      if (id !== old) result.objects.set(old, id);
      return id;
    };
    // When a path is forgotten, a tree is rewritten per place: the same tree can hold the note in
    // one folder and not in another.
    const tree = async (id: string, prefix: string): Promise<string> => {
      const key = path ? `${id}:${prefix}` : id;
      const known = done.get(key);
      if (known) return known;
      const o = await read(id);
      const kept: Entry[] = [];
      let changed = false;
      for (const e of parseTree(o.bytes)) {
        const full = `${prefix}${e.name}`;
        let next = e;
        if (isFolder(e.mode)) {
          if (!path || path.startsWith(`${full}/`))
            next = { ...e, id: await tree(e.id, `${full}/`) };
        } else if (path) {
          if (full === path) {
            if (!isGitlink(e.mode)) result.dropped.add(e.id);
            changed = true;
            continue;
          }
        } else if (!isGitlink(e.mode)) next = { ...e, id: await object(e.id) };
        if (!path && finds.some((f) => e.name.includes(f)))
          throw new NameHoldsText(
            `The text is part of a file's name in history (${Buffer.from(full, "latin1").toString("utf8")}). Forget that file by its path instead.`,
          );
        if (next.id !== e.id) changed = true;
        kept.push(next);
      }
      // Entries keep their order: only ids change, or an entry goes.
      const out = changed ? put(id, "tree", treeBytes(kept).toString("latin1")) : id;
      done.set(key, out);
      return out;
    };
    /** Any object: commits, tags (of anything, tags included), trees and blobs. */
    const object = async (id: string): Promise<string> => {
      const known = done.get(id);
      if (known) return known;
      const o = await read(id);
      let out = id;
      if (o.type === "blob") {
        const text = o.bytes.toString("latin1");
        if (finds.some((f) => text.includes(f))) out = put(id, "blob", replaceIn(text, finds, by));
      } else if (o.type === "tree") out = await tree(id, "");
      else if (o.type === "commit" || o.type === "tag") out = await headed(id, o.type, o.bytes);
      done.set(id, out);
      return out;
    };
    /** A commit or tag: the objects it names rewritten, its words cleaned where they hold it. */
    const headed = async (id: string, type: string, bytes: Buffer): Promise<string> => {
      const text = bytes.toString("latin1");
      const split = text.indexOf("\n\n");
      const head = split < 0 ? text : text.slice(0, split);
      let message = split < 0 ? null : text.slice(split + 2);
      const lines: string[] = [];
      let changed = false;
      let signature = false;
      let words = false;
      const said = (value: string) => (path ? withoutTitle(clean(value)) : clean(value));
      for (const line of head.split("\n")) {
        if (line.startsWith(" ")) {
          // The rest of a multi-line header: cleaned as its first line is.
          const next = words ? ` ${said(line.slice(1))}` : line;
          if (next !== line && !signature) changed = true;
          if (!signature) lines.push(next);
          continue;
        }
        const space = line.indexOf(" ");
        const key = line.slice(0, space);
        const value = line.slice(space + 1);
        words = !KNOWN_HEADERS.has(key);
        signature = key === "gpgsig" || key === "gpgsig-sha256" || key === "mergetag";
        if (signature) {
          lines.push(line);
          continue;
        }
        if (key === "tree" || key === "parent" || key === "object") {
          const next = key === "tree" ? await tree(value, "") : await object(value);
          if (next !== value) changed = true;
          lines.push(`${key} ${next}`);
        } else if (key !== "type" && key !== "encoding") {
          // The address that marks a commit made with privacy records is Pompom's own, never the
          // user's words: it is kept whole, so forgetting text it happens to hold cannot unmark
          // the commit. Everything around it is cleaned as usual.
          const mark = `<${RECORDED_COMMITTER}>`;
          const next = path
            ? key === "author" || key === "committer" || key === "tagger"
              ? inIdentity(value, clean)
              : key === "tag"
                ? // Git's own name for it, which the title alone never takes words out of.
                  SAVEPOINT_TAG.test(value)
                  ? value
                  : clean(value)
                : said(value)
            : key === "committer" && value.includes(mark)
              ? value.split(mark).map(clean).join(mark)
              : clean(value);
          if (next !== value) changed = true;
          lines.push(`${key} ${next}`);
        } else lines.push(line);
      }
      if (message !== null) {
        const own = path && type === "commit" ? message.search(TRASH_LINES) : -1;
        const words = own < 0 ? message : message.slice(0, own);
        const next = withoutTitle(clean(words)) + message.slice(words.length);
        if (next !== message) changed = true;
        message = next;
      }
      if (!changed) return id;
      // A signature no longer matches what it signed: in a commit's header, or a tag's message.
      const unsigned = lines.filter((l, i) => {
        if (/^(gpgsig|gpgsig-sha256|mergetag) /.test(l)) return false;
        if (!l.startsWith(" ")) return true;
        for (let j = i - 1; j >= 0; j--) {
          const before = lines[j] as string;
          if (!before.startsWith(" ")) return !/^(gpgsig|gpgsig-sha256|mergetag) /.test(before);
        }
        return true;
      });
      if (type === "tag" && message !== null) message = withoutSignature(message);
      return put(id, type, `${unsigned.join("\n")}${message === null ? "" : `\n\n${message}`}`);
    };
    // Oldest first, so parents are known before their children and recursion stays shallow.
    const roots = [...new Set(ours.map((r) => r.id))];
    if (roots.length) {
      const order = (await git.run(["rev-list", "--topo-order", "--reverse", ...roots])).out
        .toString("utf8")
        .split("\n")
        .filter(Boolean);
      for (const id of order) await object(id);
    }
    for (const r of ours) {
      const next = await object(r.id);
      if (next !== r.id) result.refs.push({ ref: r.ref, old: r.id, new: next });
    }
    // The privacy records go with the commits they describe: each moves to its rewritten commit,
    // entries and moves naming what is forgotten are dropped, and the records start a history of
    // their own with no parent, so the old ones become unreachable and are cleared with the rest.
    const notes = refs.find((r) => r.ref === PRIVACY_REF);
    if (notes) {
      const { map: entries } = await listRecords(git, notes.id);
      const lines: string[] = [];
      // A path names a forgotten note only when it is that note's: another note whose name holds
      // the title keeps its record, so its past does not turn unknown.
      const named = (p: string) => (path ? bytesOf(p) === path : holds(bytesOf(p)));
      for (const [commit, blobs] of entries) {
        const record = joinRecords(await Promise.all(blobs.map((b) => readRecordBlob(git, b))));
        if (!record) continue;
        for (const [p, f] of Object.entries(record.files ?? {})) {
          if (named(p)) delete record.files?.[p];
          // An id that holds forgotten text goes too; the entry stays, without it. With a path
          // forgotten, its own record is gone, and another note's id is what its past is found by.
          else if (!path && f.id && holds(bytesOf(f.id))) delete f.id;
        }
        if (record.moves) record.moves = record.moves.filter(([a, b]) => !named(a) && !named(b));
        const kept = writeObject(git.gitDir, "blob", Buffer.from(JSON.stringify(record), "utf8"));
        lines.push(`100644 blob ${kept}\t${result.objects.get(commit) ?? commit}`);
      }
      const tree = (await git.run(["mktree", "-z"], { input: `${lines.join("\0")}\0` })).out
        .toString()
        .trim();
      const fresh = (
        await git.run(["commit-tree", tree, "-m", "Privacy records, after forgetting"], {
          identity: { author: "pompom" },
        })
      ).out
        .toString()
        .trim();
      result.refs.push({ ref: PRIVACY_REF, old: notes.id, new: fresh });
    }

    // Other refs (a stash, remote-tracking branches, notes) are not rewritten. Those that reach a
    // changed or dropped object still hold what was forgotten, and are named.
    const marked = new Set([...result.objects.keys(), ...result.dropped]);
    // Copies of records set aside for looking at may name what is forgotten: they go.
    for (const r of refs)
      if (r.ref.startsWith("refs/pompom/privacy-set-aside/"))
        result.refs.push({ ref: r.ref, old: r.id, new: ZERO_ID });
    for (const r of refs) {
      if (
        ours.includes(r) ||
        r.ref === PRIVACY_REF ||
        r.ref === PRIVACY_LOST_REF ||
        r.ref.startsWith("refs/pompom/privacy-set-aside/")
      )
        continue;
      const { out: reach } = await git.run(["rev-list", "--objects", r.id], { ok: [128] });
      const ids = reach
        .toString("utf8")
        .split("\n")
        .map((l) => l.slice(0, 40));
      if (ids.some((id) => marked.has(id))) result.unreached.push(r.ref);
    }
  } finally {
    await reader.close();
  }
  return result;
}
