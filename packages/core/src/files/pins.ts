import { LinkResolver } from "../links/resolve.ts";
import { parseNote } from "../markdown/parse.ts";
import { answerOf } from "../privacy/answers.ts";
import {
  classifyNote,
  classifyTags,
  type Privacy,
  type PrivacyPolicy,
  readPolicy,
  storedPrivacyTags,
} from "../privacy/classify.ts";
import { drawnFiles } from "../render/render.ts";
import { inAgentsFolder, type SearchIndex } from "../search/store.ts";
import { decodeUrlPath } from "../vault/paths.ts";
import { inPrivateFolder } from "../vault/private.ts";
import { parseSettings, readSettings, SETTINGS_FILE } from "../vault/settings.ts";
import type { Vault } from "../vault/vault.ts";
import type { ChangeOp } from "../write/journal.ts";
import { sha256 } from "../write/records.ts";
import type { VaultWriter } from "../write/writer.ts";
import { type Document, isMap, parse, parseDocument } from "../yaml-quiet.ts";
import { filesReached } from "./links-now.ts";

/** Public pins live in the vault's settings file. */
export const PUBLIC_PINS = SETTINGS_FILE;
/** Pins of private notes and folders live inside the Private folder, so the Private rule covers them. */
export const PRIVATE_PINS = "Private/pins.yaml";

export interface Pins {
  public: string[];
  private: string[];
}

const clean = (xs: unknown): string[] =>
  Array.isArray(xs)
    ? [...new Set(xs.filter((x): x is string => typeof x === "string" && x !== ""))]
    : [];

/**
 * The pins as the two files hold them now. `publicOnly`: the private file is never read, for a
 * reader without access to Private (Codex, 7 November 2026: a warning while reading it could carry
 * its words).
 */
export function readPins(vault: Vault, o: { publicOnly?: boolean } = {}): Pins {
  let priv: string[] = [];
  if (!o.publicOnly)
    try {
      // Silent: a parse warning would carry the file's own words to the log.
      const doc = parse(vault.read(PRIVATE_PINS), { logLevel: "silent" }) as {
        pins?: unknown;
      } | null;
      priv = clean(doc?.pins);
    } catch {
      priv = [];
    }
  return { public: readSettings(vault).settings.pins, private: priv };
}

/**
 * The two pin files as one read of them, with the hashes they had. Every change built from it
 * expects those hashes, so a pin list changed meanwhile (by hand, or by another change) is
 * refused and never written over from an older reading.
 */
export interface PinSnapshot {
  pins: Pins;
  settings: { text: string; hash: string | null; unreadable: boolean };
  privateHash: string | null;
}

/**
 * `publicOnly`: the private file is never read, for a caller without access to Private, so neither
 * its contents nor its state (missing, a folder, a link) can change what that caller is told; its
 * list reads as empty and no change built from this snapshot touches it.
 */
export function readPinSnapshot(
  writer: VaultWriter,
  o: { publicOnly?: boolean } = {},
): PinSnapshot {
  const settingsBytes = writer.read(SETTINGS_FILE);
  const read = parseSettings(settingsBytes);
  const privateBytes = o.publicOnly ? null : writer.read(PRIVATE_PINS);
  let priv: string[] = [];
  try {
    priv = clean(
      (
        parse(privateBytes?.toString("utf8") ?? "", { logLevel: "silent" }) as {
          pins?: unknown;
        } | null
      )?.pins,
    );
  } catch {
    priv = [];
  }
  return {
    pins: { public: read.settings.pins, private: priv },
    settings: {
      text: settingsBytes?.toString("utf8") ?? "",
      hash: read.hash,
      unreadable: read.problems.some((p) => p.includes("could not be read")),
    },
    privateHash: privateBytes ? sha256(privateBytes) : null,
  };
}

/** What a judgement of a pin goes by, beyond what the index holds. */
export interface PinView {
  index: SearchIndex;
  vault: Vault;
  /** The private tags in force once the change is made, when it changes them. */
  policy?: PrivacyPolicy;
  /** What notes written in the same change will hold, by path. */
  texts?: Map<string, string>;
  /** Where a note the index still holds at its old path will be once the change is made. */
  remap?: (path: string) => string;
  /**
   * Notes a move takes elsewhere, by their old path, with their words: one that reaches a file only
   * from its new place counts there too (Codex, 7 December 2026, finding 4).
   */
  moving?: Map<string, string>;
  /** Notes the change puts in the trash: they show nothing after (finding 7). */
  gone?: ReadonlySet<string>;
  /**
   * The links as they resolve once `gone` is trashed: a surviving link by name finds a namesake
   * left, so a note that showed something trashed may show the pinned file after (round 2).
   */
  after?: () => LinkResolver;
}

export type PinSide = "private" | "public" | "gone";

const readOrNull = (vault: Vault, path: string): string | null => {
  try {
    return vault.read(path);
  } catch {
    return null;
  }
};

/**
 * Which pin file a pin belongs in. Fail closed: a note is public only if its words, as they stand
 * or will stand, say so and the index does not call it unknown (a name clash, a failed read); a
 * folder only if it holds a public note or a file a reader may see; a file only if a public note
 * refers to it, or, once the whole vault is read, none does. `at` is where the index knows the pin
 * now, when it is about to move; `gone` is a pin to something no longer there.
 */
export function pinSide(
  view: PinView,
  path: string,
  o: { at?: string; text?: string | null } = {},
): PinSide {
  if (inPrivateFolder(path)) return "private";
  const at = o.at ?? path;
  const policy = view.policy ?? readPolicy(view.vault);
  if (/\.md$/i.test(path)) {
    if (view.index.privacyOf(at) === "unknown") return "private";
    const text =
      o.text !== undefined
        ? o.text
        : view.texts?.has(path)
          ? (view.texts.get(path) ?? null)
          : readOrNull(view.vault, path);
    if (text === null) return "gone";
    if (classifyNote(path, text, policy) !== "public") return "private";
    return answerHeldBack(view, at, text) ? "private" : "public";
  }
  const db = view.index.db;
  if (at !== "" && db.prepare("select 1 from folders where path = ?").get(at))
    return folderSide(view, at, policy);
  if (db.prepare("select 1 from files where path = ?").get(at)) return fileSide(view, at, policy);
  return "gone";
}

/** How a note the index holds counts under `policy`, or by the words it is about to hold. */
function noteSeen(
  view: PinView,
  n: { path: string; tags: string; held: string | null; tags_sure: number },
  policy: PrivacyPolicy,
): Privacy {
  const text = view.texts?.get(n.path);
  const where = view.remap?.(n.path) ?? n.path;
  if (text !== undefined) {
    const seen = classifyNote(where, text, policy);
    return seen === "public" && answerHeldBack(view, n.path, text) ? "private" : seen;
  }
  const indexed = view.index.privacyOf(n.path);
  if (indexed === "unknown") return "unknown";
  // A saved answer private through what it was made from (docs/answer-privacy-plan.md).
  if (indexed === "private" && view.index.answerFacts(n.path)?.answer) return "private";
  // Its tags and the `#` words read as no tag, as the index judges privacy (privacyTags).
  return classifyTags(where, storedPrivacyTags(n), policy);
}

/**
 * Whether a saved answer whose own place and tags are public is held back by what it was made
 * from (docs/answer-privacy-plan.md): the index's derived privacy at `at`, or, for words that are
 * an answer the index has not judged yet, held back until it has.
 */
function answerHeldBack(view: PinView, at: string, text: string): boolean {
  const facts = view.index.answerFacts(at);
  if (facts?.answer) return view.index.privacyOf(at) !== "public";
  return (
    answerOf(parseNote(at, text)) !== null && facts?.hash !== sha256(Buffer.from(text, "utf8"))
  );
}

/**
 * Whether a note's words, as they are about to be, reach exactly `target` from where the note will
 * be, as the index reads them: its links, and a picture its raw HTML or a reference draws (Codex's
 * merge review of a-folder-fast, findings 2 and 4, 6 December 2026). A saved answer reaches
 * nothing here, as the index counts no answer's links when it judges a file.
 */
function linksTo(view: PinView, path: string, text: string, target: string): boolean {
  try {
    if (answerOf(parseNote(path, text))) return false;
    return filesReached(view.index.resolver(), path, text, view.remap?.(path) ?? path).has(target);
  } catch {
    return false;
  }
}

/** The keys links are found under, in a note's words as they are about to be. */
function linkKeys(path: string, text: string): string[] {
  try {
    const parsed = parseNote(path, text);
    const keys = parsed.links.map((l) =>
      LinkResolver.keyOf(l.source === "markdown" ? decodeUrlPath(l.target) : l.target),
    );
    // And what the page draws by raw HTML or by a reference, as the index keeps it.
    if (parsed.drawsMore)
      for (const d of drawnFiles(path, text))
        keys.push(LinkResolver.keyOf(decodeUrlPath(d.target)));
    return keys;
  } catch {
    return [];
  }
}

/**
 * Whether a note about to be saved may change which files a reader sees below a folder: it links
 * (now, or in the words it replaces) a file lying there. An unrelated save does not, so it leaves
 * the marks the index holds for that folder trusted.
 */
function textsTouchFilesIn(view: PinView, folder: string): boolean {
  if (!view.texts || view.texts.size === 0) return false;
  const db = view.index.db;
  const keys = new Set<string>();
  const old = db.prepare(
    "select key from links where src = (select id from notes where path = ?) and key is not null",
  );
  for (const [path, text] of view.texts) {
    for (const r of old.all(path) as { key: string }[]) keys.add(r.key);
    for (const k of linkKeys(path, text)) keys.add(k);
  }
  if (keys.size === 0) return false;
  const files = db
    .prepare("select path from files where folder = ? or (folder >= ? and folder < ?)")
    .iterate(folder, `${folder}/`, `${folder}0`) as Iterable<{ path: string }>;
  for (const f of files) if (keys.has(LinkResolver.keyOf(f.path))) return true;
  return false;
}

const changesWhatIsSeen = (view: PinView, folder: string) =>
  (view.policy !== undefined && view.policy.revision !== view.index.policyRevision()) ||
  textsTouchFilesIn(view, folder);

function folderSide(view: PinView, folder: string, policy: PrivacyPolicy): PinSide {
  const db = view.index.db;
  const notes = db
    .prepare(
      "select path, tags, held, tags_sure from notes where folder = ? or (folder >= ? and folder < ?)",
    )
    .iterate(folder, `${folder}/`, `${folder}0`) as Iterable<{
    path: string;
    tags: string;
    held: string | null;
    tags_sure: number;
  }>;
  for (const n of notes) if (noteSeen(view, n, policy) === "public") return "public";
  // Files only a reader may see keep a folder public. Their marks are of the index as it is, so
  // when this change alters what is seen they are not trusted.
  if (changesWhatIsSeen(view, folder)) return "private";
  const row = db.prepare("select pub_files, free_files from folders where path = ?").get(folder) as
    | { pub_files: number; free_files: number }
    | undefined;
  return row && (row.pub_files > 0 || (row.free_files > 0 && view.index.complete()))
    ? "public"
    : "private";
}

/** What the moving notes reach from where they go, and the trash's surviving heirs after it. */
interface Reach {
  moving: Map<string, { text: string; files: Set<string> }>;
  heirs: Map<string, { text: string; files: Set<string> }>;
}
const reaches = new WeakMap<PinView, Reach>();

function reachOf(view: PinView): Reach {
  const had = reaches.get(view);
  if (had) return had;
  const out: Reach = { moving: new Map(), heirs: new Map() };
  for (const [notePath, text] of view.moving ?? []) {
    if (view.gone?.has(notePath) || view.texts?.has(notePath)) continue;
    out.moving.set(notePath, { text, files: reached(view, notePath, text) });
  }
  if (view.gone && view.gone.size > 0 && view.after) {
    const linking = view.index.db.prepare(
      "select distinct n.path from links l join notes n on n.id = l.src where l.dest = ? and n.answer is null",
    );
    const found = new Set<string>();
    const gone = view.gone;
    const now = view.index.resolver();
    for (const g of gone) {
      // Only a name a file left behind shares can lead a link anywhere new (as judgeMoves).
      if (!now.namesakes(g).some((p) => !p.toLowerCase().endsWith(".md") && !gone.has(p))) continue;
      for (const r of linking.all(g) as { path: string }[])
        if (!gone.has(r.path) && !view.texts?.has(r.path)) found.add(r.path);
    }
    for (const notePath of [...found].sort()) {
      let text: string;
      try {
        text = view.vault.readExact(notePath).toString("utf8");
      } catch {
        continue;
      }
      out.heirs.set(notePath, { text, files: reached(view, notePath, text, view.after()) });
    }
  }
  reaches.set(view, out);
  return out;
}

/** The files a note's words reach from where it will be, as `linksTo` judges one; an answer none. */
function reached(view: PinView, path: string, text: string, resolver?: LinkResolver): Set<string> {
  try {
    if (answerOf(parseNote(path, text))) return new Set();
    return filesReached(resolver ?? view.index.resolver(), path, text, view.remap?.(path) ?? path);
  } catch {
    return new Set();
  }
}

function fileSide(view: PinView, path: string, policy: PrivacyPolicy): PinSide {
  const rows = view.index.db
    .prepare(
      `select distinct n.path, n.tags, n.held, n.tags_sure from links l join notes n on n.id = l.src
       where l.dest = ? and n.answer is null`,
    )
    .all(path) as { path: string; tags: string; held: string | null; tags_sure: number }[];
  // A saved answer is left out, as `attachmentPrivacy` leaves it out: a public answer showing the
  // file in its body never makes it public (Codex's merge review of a-folder-fast, finding 4).
  // A note about to be saved is judged by the words it will hold: it refers to the file only if
  // one of its links resolves to this very file. A link that only shares the file's name (another
  // folder's report.pdf), or that resolves to nothing, never counts, so a public note can never
  // pull a private file's pin into the public file (Codex, 14 October 2026).
  // An outside app's own note in `Agents/` is never evidence that the file is public, as
  // `attachmentPrivacy` reads it (the security review, area 3, finding 1; Codex, 26 November 2026);
  // a private one still keeps it private (Claude review, round 3). Judged where the note will be:
  // one a move takes out of `Agents/` counts like any note (Codex's recheck).
  const app = (notePath: string) => inAgentsFolder(view.remap?.(notePath) ?? notePath);
  // A note a move takes elsewhere is judged by what its words reach from there: its raw HTML or a
  // reference may no longer draw the file, nor a broken link newly reach it (finding 2). Words that
  // cannot be read keep the index's row.
  const reachesAfterMove = (notePath: string) => {
    const to = view.remap?.(notePath) ?? notePath;
    if (to === notePath) return true;
    let text: string;
    try {
      text = view.vault.readExact(notePath).toString("utf8");
    } catch {
      return true;
    }
    return linksTo(view, notePath, text, path);
  };
  const all = rows.filter(
    (n) => !view.gone?.has(n.path) && !view.texts?.has(n.path) && reachesAfterMove(n.path),
  );
  for (const [notePath, text] of view.texts ?? [])
    if (!view.gone?.has(notePath) && linksTo(view, notePath, text, path))
      all.push({ path: notePath, tags: "[]", held: null, tags_sure: 0 });
  // A moving note the index has no row for here, that reaches the file from where it goes, and,
  // once something is trashed, a surviving note whose link finds the file in its place: each
  // judged by the very words that reach it, as a note about to be saved is (Codex, 7 December 2026,
  // findings 4 and 7, round 2). What each reaches is worked out once a change, not once a pin.
  const words = new Map(view.texts ?? []);
  const counted = new Set(all.map((n) => n.path));
  const extra = (notePath: string, text: string) => {
    if (counted.has(notePath) || view.gone?.has(notePath)) return;
    counted.add(notePath);
    words.set(notePath, text);
    all.push({ path: notePath, tags: "[]", held: null, tags_sure: 0 });
  };
  const known = new Set(rows.map((n) => n.path));
  for (const [notePath, reached] of reachOf(view).moving)
    if (!known.has(notePath) && reached.files.has(path)) extra(notePath, reached.text);
  for (const [notePath, reached] of reachOf(view).heirs)
    if (reached.files.has(path)) extra(notePath, reached.text);
  const judged = words.size === (view.texts?.size ?? 0) ? view : { ...view, texts: words };
  const seen = all.map((n) => ({ app: app(n.path), side: noteSeen(judged, n, policy) }));
  const refs = seen.filter((n) => !(n.app && n.side === "public"));
  if (refs.length === 0) return view.index.complete() ? "public" : "private";
  return refs.some((n) => n.side === "public") ? "public" : "private";
}

/**
 * The parts of a change that bring the two pin files to `next`, from the reading `from`. Only a
 * file whose pins differ is written, expecting the hash it had when read. `pompom.yaml` keeps
 * everything else as written; the Private file is Pompom's own. `edit` is a change to the same
 * settings file that goes in the same write.
 */
export function pinsOps(next: Pins, from: PinSnapshot, edit?: (doc: Document) => void): ChangeOp[] {
  const ops: ChangeOp[] = [];
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

  const publicChanged = !same(from.pins.public, next.public);
  if (publicChanged || edit) {
    if (from.settings.unreadable)
      throw new Error(`${SETTINGS_FILE} does not read as settings; fix it by hand first.`);
    const doc = parseDocument(from.settings.text.trim() === "" ? "{}\n" : from.settings.text);
    if (isMap(doc.contents) && doc.contents.items.length === 0) doc.contents.flow = false;
    edit?.(doc);
    if (publicChanged) {
      if (next.public.length === 0) doc.delete("pins");
      else doc.set("pins", next.public);
    }
    ops.push(
      from.settings.hash === null
        ? { op: "create", path: SETTINGS_FILE, content: doc.toString() }
        : {
            op: "write",
            path: SETTINGS_FILE,
            content: doc.toString(),
            expected: from.settings.hash,
          },
    );
  }

  if (!same(from.pins.private, next.private)) {
    const content =
      next.private.length === 0
        ? "pins: []\n"
        : `pins:\n${next.private.map((p) => `  - ${JSON.stringify(p)}`).join("\n")}\n`;
    ops.push(
      from.privateHash === null
        ? { op: "create", path: PRIVATE_PINS, content }
        : { op: "write", path: PRIVATE_PINS, content, expected: from.privateHash },
    );
  }
  return ops;
}

/** Where a pin goes after files moved: `from` and everything below it now sit under `to`. */
export function remapPath(pin: string, from: string, to: string): string {
  if (pin === from) return to;
  return pin.startsWith(`${from}/`) ? `${to}${pin.slice(from.length)}` : pin;
}

/**
 * The two runs as they are listed and kept in order: each path once, a path found in both files (a
 * hand edit, a sync) on the side its privacy gives, or the private side when what it names is gone.
 * The next write of both files from Pompom's own screens, or a terminal with access to Private,
 * tidies it.
 */
export function pinRuns(view: PinView, pins: Pins): Pins {
  const priv = new Set(pins.private);
  const both = pins.public.filter((p) => priv.has(p));
  if (both.length === 0) return pins;
  const pub = new Set(both.filter((p) => pinSide(view, p) === "public"));
  return {
    public: pins.public.filter((p) => !priv.has(p) || pub.has(p)),
    private: pins.private.filter((p) => !pub.has(p)),
  };
}

/**
 * Lists built pin by pin: a pin that changes side goes to the end of its new run, several in their
 * old order, and every other pin keeps its place (docs/at-hand-tab-plan.md, section 2).
 */
function sorter() {
  const kept: Pins = { public: [], private: [] };
  const moved: Pins = { public: [], private: [] };
  return {
    place(path: string, wasPrivate: boolean, side: PinSide) {
      const priv = side === "gone" ? wasPrivate : side === "private";
      (priv === wasPrivate ? kept : moved)[priv ? "private" : "public"].push(path);
    },
    done(): Pins {
      return {
        public: [...new Set([...kept.public, ...moved.public])],
        private: [...new Set([...kept.private, ...moved.private])],
      };
    },
  };
}

/**
 * The pins after `from` was renamed or moved to `to` (null: trashed), each on the side its
 * privacy now puts it on, as judged by `view`, so a pin never sits in the wrong file. `textOf`
 * gives the words of a note that is moving; a pin to something that is gone keeps its side. A pin
 * keeps its place unless it changes side; then it goes to the end of its new run.
 */
export function pinsAfter(
  view: PinView,
  from: PinSnapshot,
  change: { from: string; to: string | null },
  textOf: (oldPath: string, newPath: string) => string | null | undefined = () => undefined,
): Pins {
  const out = sorter();
  // A path in both files is first given its side as things stand, under the settings in force, so
  // a change of side moves it as one pin (Codex, 7 November 2026).
  const before = pinRuns({ index: view.index, vault: view.vault }, from.pins);
  for (const [list, wasPrivate] of [
    [before.public, false],
    [before.private, true],
  ] as const)
    for (const pin of list) {
      const hit = pin === change.from || pin.startsWith(`${change.from}/`);
      if (!hit) {
        out.place(pin, wasPrivate, pinSide(view, pin));
        continue;
      }
      if (change.to === null) continue; // trashed: the pin goes with it
      const next = remapPath(pin, change.from, change.to);
      const text = textOf(pin, next);
      out.place(
        next,
        wasPrivate,
        pinSide(view, next, { at: pin, ...(text !== undefined ? { text } : {}) }),
      );
    }
  return out.done();
}

/**
 * Every pin on the side its privacy puts it on: the same lists, a pin that changed side moved to
 * the end of its new run.
 */
export function reconciledPins(view: PinView, from: PinSnapshot): Pins {
  const out = sorter();
  // A path in both files is first given its side as things stand, under the settings in force, so
  // a change of side moves it as one pin (Codex, 7 November 2026).
  const before = pinRuns({ index: view.index, vault: view.vault }, from.pins);
  for (const [list, wasPrivate] of [
    [before.public, false],
    [before.private, true],
  ] as const)
    for (const p of list) out.place(p, wasPrivate, pinSide(view, p));
  return out.done();
}
