// A change to a whole folder (rename, move, trash), planned once and whole: the full old-to-new
// mapping, every link resolved against the vault as it will be, the pins that follow, and every
// note whose privacy would change. Nothing here writes; the command applies the plan as one
// journalled change.
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CommandError } from "../commands/registry.ts";
import { followRename } from "../graph/own-names.ts";
import { LinkResolver } from "../links/resolve.ts";
import { parseNote } from "../markdown/parse.ts";
import { answerOf } from "../privacy/answers.ts";
import { classifyNote, type PrivacyPolicy, readPolicy } from "../privacy/classify.ts";
import { inAgentsFolder, type SearchIndex } from "../search/store.ts";
import { pathKey } from "../vault/paths.ts";
import { inPrivateFolder } from "../vault/private.ts";
import { entryKind, type Vault } from "../vault/vault.ts";
import type { ChangeOp } from "../write/journal.ts";
import { sha256 } from "../write/records.ts";
import type { VaultWriter } from "../write/writer.ts";
import { tokenOf } from "./block-move.ts";
import { filesReached } from "./links-now.ts";
import { planMoves } from "./move.ts";
import { folderOf } from "./names.ts";
import { notPrivateAfter, notPrivateOps } from "./not-private.ts";
import { type PinView, pinsAfter, pinsOps, readPinSnapshot } from "./pins.ts";
import { type Entry, trashFolderOps } from "./trash.ts";
import { POMPOM_FOLDERS } from "./tree.ts";

/** What one folder change may hold in 0.1: past these the preview says to split it. */
export const LIMITS = { notes: 2000, bytes: 500 * 1024 * 1024, backlinks: 5000 } as const;

const isNote = (path: string) => /\.md$/i.test(path);

/** How private a file is at a path: a note by the Private folder and its tags, any other file by
 * the folder alone. "unknown" when the settings that say which tags are private cannot be read. */
export function privacyAt(path: string, text: string | null, policy: PrivacyPolicy) {
  if (!isNote(path)) return inPrivateFolder(path) ? "private" : "public";
  return classifyNote(path, text, policy);
}

/** The folder Pompom's features look in that this path is, if it is one: only the top of the vault. */
export function pompomFolder(path: string): string | undefined {
  return POMPOM_FOLDERS.find((f) => f.toLowerCase() === path.normalize("NFC").toLowerCase());
}

/** What is on disk in a folder: the files that move with it, and what stays behind. */
export interface Walked {
  exists: boolean;
  files: Array<{ path: string; size: number }>;
  /** Hidden entries (other than a `.DS_Store`): they are not part of the vault and stay where they are. */
  hidden: string[];
  /** Links to somewhere else: never moved. */
  links: string[];
  /** The walk stopped because the folder is past what one change may hold. */
  over: boolean;
}

/** Every file of a folder, read from the disk so a file the index has not seen yet is not missed. */
export function walkFolder(vault: Vault, folder: string): Walked {
  const out: Walked = { exists: false, files: [], hidden: [], links: [], over: false };
  let notes = 0;
  let bytes = 0;
  try {
    const st = lstatSync(vault.resolve(folder));
    if (st.isSymbolicLink()) {
      out.links.push(folder);
      return { ...out, exists: true };
    }
    out.exists = st.isDirectory();
  } catch {
    return out;
  }
  if (!out.exists) return out;
  const stack = [folder];
  while (stack.length > 0 && !out.over) {
    const dir = stack.pop() as string;
    for (const e of readdirSync(join(vault.root, dir), { withFileTypes: true })) {
      const path = `${dir}/${e.name}`;
      const kind = entryKind(join(vault.root, dir), e);
      if (e.name.startsWith(".")) {
        if (e.name !== ".DS_Store") out.hidden.push(path);
      } else if (kind === "link") out.links.push(path);
      else if (kind === "folder") stack.push(path);
      else if (kind === "file") {
        const size = lstatSync(join(vault.root, path)).size;
        out.files.push({ path, size });
        bytes += size;
        if (isNote(path)) notes++;
        if (notes > LIMITS.notes || bytes > LIMITS.bytes) {
          out.over = true;
          break;
        }
      }
    }
  }
  out.files.sort((a, b) => (a.path < b.path ? -1 : 1));
  return out;
}

/**
 * The hash of every note outside `files` that embeds one of the files that is not a note, by path:
 * an attachment's privacy is judged from them, so a plan binds them (Codex, 18 November 2026).
 */
export function embedderHashes(
  index: SearchIndex,
  writer: VaultWriter,
  files: string[],
): Array<[string, string | null]> {
  const inside = new Set(files);
  const embedders = index.db.prepare(
    "select distinct n.path from links l join notes n on n.id = l.src where l.dest = ?",
  );
  const out = new Map<string, string | null>();
  for (const f of files) {
    if (isNote(f)) continue;
    for (const r of embedders.all(f) as { path: string }[]) {
      if (inside.has(r.path) || out.has(r.path)) continue;
      const bytes = writer.read(r.path);
      out.set(r.path, bytes ? sha256(bytes) : null);
    }
  }
  return [...out].sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

/**
 * Whose privacy a set of moves changes, judged across every file at once so a move into or out of
 * Private asks once for all. A note is judged by its words and its place; an attachment by the
 * notes that embed it, as the index judges it, so a picture a public note shows is not turned
 * private by its folder alone. `embedders` are the notes outside the moves it was judged from,
 * with their hashes, for the plan's token.
 */
export function judgeMoves(
  o: {
    index: SearchIndex;
    writer: VaultWriter;
    policy: PrivacyPolicy;
    texts: Map<string, string>;
    /** Notes the change puts in the trash: after it they show nothing (finding 5 below). */
    gone?: Set<string>;
    /** The links as they resolve once `gone` is trashed (`index.resolverWithout`), made when asked. */
    after?: () => LinkResolver;
  },
  moves: Array<{ from: string; to: string }>,
  restored: Array<{ to: string; text: string }> = [],
): {
  becomesPublic: string[];
  becomesPrivate: string[];
  embedders: Array<[string, string | null]>;
  /** Each file left where it is that becomes public, with its hash now, for the token. */
  exposed: Array<[string, string | null]>;
} {
  const { index, texts, policy: policyNow } = o;
  const becomesPublic: string[] = [];
  const becomesPrivate: string[] = [];
  const moved = new Map(moves.map((m) => [m.from, m.to]));
  // Notes outside the moves read to judge a picture, each read once: judged and bound by one read.
  const outside = new Map<string, { text: string; hash: string } | null>();
  // In path order, so the notes read before a public one settles the answer are always the same.
  const embedders = index.db.prepare(
    "select distinct n.path from links l join notes n on n.id = l.src where l.dest = ? and n.answer is null order by n.path",
  );
  // A note the index holds (a change in flight) or failed to read counts as unknown there, so a
  // file it links is never given to a reader (store.ts, COUNTS_AS_REFERRER). Read again here, an
  // app's such note would look public and say nothing, and moving another app's note out of
  // `Agents/` would make the file public with no question (Codex, 6 December 2026, finding 1).
  const aside = index.db.prepare(
    "select 1 from failed where path = ? union all select 1 from held where path = ?",
  );
  const setAside = (path: string) => !!aside.get(path, path);
  // An index that has not read every note (or failed one) may not yet know a private note linking
  // the file: it gives the file to no reader meanwhile, so a move treats it as private too
  // (Codex, 6 December 2026, finding 2: an empty set of referrers means public only when complete).
  const complete = index.complete();
  // Whether a note's words as they are now still link to a file: the index names the notes that
  // did, and can lag an edit that took the link away, so each is read again (pre-existing, found in
  // the files-many review, 18 November 2026). Read as the index reads it: its links, and the
  // files its page draws by raw HTML or by a reference (hunt P), or a public note showing a picture
  // by an <img> would be missed and the picture judged private (Claude review). Parsed once a note.
  const resolver = index.resolver();
  // Once files are trashed, a surviving link by name that reached one finds a namesake left, and
  // one by its whole path reaches nothing: the after side resolves without them (Codex, 7 December
  // 2026, findings 1 and 7, round 2).
  const trashed = o.gone && o.gone.size > 0 ? o.gone : undefined;
  let afterResolver: LinkResolver | undefined;
  const resolverFor = (after: boolean) => {
    if (!after || !trashed) return resolver;
    if (!afterResolver) afterResolver = o.after ? o.after() : index.resolverWithout(trashed);
    return afterResolver;
  };
  const linksNow = new Map<string, Set<string>>();
  // A file left where it is, of a name that a file moved now will have too.
  const names = new Set(moves.filter((m) => !isNote(m.to)).map((m) => LinkResolver.keyOf(m.to)));
  const taken = (f: string) => !moved.has(f) && names.has(LinkResolver.keyOf(f));
  // `at` is the note's place after the move. A move rewrites a moving note's own Markdown and wiki
  // links that reached something so each reaches what it reached before (move.ts), but never its
  // raw HTML or a reference, nor a link broken before, which is left as written: those resolve
  // from the new folder. A private note's <img src="./p.png"> moved away no longer shows ./p.png
  // (Stream A, 23 November 2026), and a public note's broken ![](./q.png) moved next to a q.png
  // shows it (Claude review, 24 November 2026).
  const linksOf = (note: string, text: string, at: string = note, after = false): Set<string> => {
    const cached = `${note}\u0000${at}\u0000${after && trashed ? 1 : 0}`;
    let to = linksNow.get(cached);
    if (!to) {
      // A public note's Markdown links count from its new place too: rather a question too many.
      const every = at !== note && classifyNote(at, text, policyNow) === "public";
      to = filesReached(
        resolverFor(after),
        note,
        text,
        at,
        every,
        at === note || every ? undefined : taken,
      );
      linksNow.set(cached, to);
    }
    return to;
  };
  /** Whether a note's words link to a file, as they stand now or, `after`, once the change is made. */
  const stillLinks = (note: string, text: string, file: string, after = false) =>
    linksOf(note, text, after ? (moved.get(note) ?? note) : note, after).has(file);
  // The moving notes read as they are now: one that links to a picture since the index last
  // looked judges it too (Codex's recheck, 18 November 2026).
  // A saved answer is left out, as the index leaves it out (Codex's second recheck).
  const movingNotes = moves
    .filter((m) => isNote(m.from) && texts.has(m.from))
    .map((m) => m.from)
    .filter((n) => !answerOf(parseNote(n, texts.get(n) as string)));
  const goneNotes = [...(o.gone ?? [])]
    .filter((n) => isNote(n) && texts.has(n))
    .filter((n) => !answerOf(parseNote(n, texts.get(n) as string)));
  const movingSet = new Set(movingNotes);
  // What the moving notes' words reach (and, before, the trashed notes'), by file: worked out once,
  // so judging each file reads only the notes that reach it, not every note of the change for
  // every file (2,000 notes each linking its own picture: 4 million pairs; Codex, 7 December 2026,
  // finding 8).
  const reachOf = (after: boolean) => {
    const m = new Map<string, string[]>();
    for (const n of after ? movingNotes : [...movingNotes, ...goneNotes])
      for (const f of linksOf(n, texts.get(n) as string, after ? (moved.get(n) ?? n) : n, after)) {
        const had = m.get(f);
        if (had) had.push(n);
        else m.set(f, [n]);
      }
    return m;
  };
  const reach: { before?: Map<string, string[]>; after?: Map<string, string[]> } = {};
  const reaching = (file: string, after: boolean) => {
    const side = after ? "after" : "before";
    reach[side] ??= reachOf(after);
    return reach[side].get(file) ?? [];
  };
  // A note outside the change, read once from its bytes on disk now: the same bytes its hash in the
  // token and the write's guard is read from, never the index, which can lag an edit (Codex).
  const outsideText = (r: string): string | undefined => {
    if (!outside.has(r)) {
      const bytes = o.writer.read(r);
      outside.set(r, bytes ? { text: bytes.toString("utf8"), hash: sha256(bytes) } : null);
    }
    return outside.get(r)?.text;
  };
  // The notes that survive the trash but linked something trashed: their links resolve again
  // without it, by name to a namesake left (a picture, or a note when the name was a note's), so
  // what they reach after is judged again and they count there (findings 1 and 7, round 2). Their
  // index rows say what they reached; their words say what they will.
  const heirs = new Map<string, string[]>();
  if (trashed) {
    const linking = index.db.prepare(
      "select distinct n.path from links l join notes n on n.id = l.src where l.dest = ? and n.answer is null",
    );
    const found = new Set<string>();
    for (const g of trashed) {
      // Only a name a picture or PDF left behind shares can lead a link anywhere new: a hub note
      // trashed with 10,000 backlinks reads none of them (Claude review, round 3).
      if (!resolver.namesakes(g).some((p) => !isNote(p) && !trashed.has(p))) continue;
      for (const r of linking.all(g) as { path: string }[])
        if (!trashed.has(r.path) && !moved.has(r.path)) found.add(r.path);
    }
    for (const n of [...found].sort()) {
      const text = outsideText(n);
      if (text === undefined || answerOf(parseNote(n, text))) continue;
      for (const f of linksOf(n, text, n, true)) {
        const had = heirs.get(f);
        if (had) had.push(n);
        else heirs.set(f, [n]);
      }
    }
  }
  const attachmentAt = (file: string, newPath: string, after: boolean): "public" | "private" => {
    if (inPrivateFolder(newPath)) return "private";
    // Out of the Private folder, a picture is taken to be public, whatever notes show it now: a
    // link the move does not rewrite (raw HTML, a reference), an undo restoring a link that now
    // resolves elsewhere, or a public link written while the index catches up would each leave it
    // public with no question (Codex, 18 November 2026). Fail closed, as before Files judged groups.
    // A picture that moves at all is asked about the same way: a private note's link the move does
    // not rewrite, or an undo's restored link finding another file, would leave it public unseen
    // (Codex's recheck). Only a picture that stays put is judged by the notes showing it after.
    if (after && newPath !== file) return "public";
    const refs = (embedders.all(file) as { path: string }[]).map((r) => r.path);
    const indexed = new Set(refs);
    const listed = new Set(refs);
    // Moving notes that reach it, and before the trash, a trashed note read as it is now, judge the
    // file like the index's referrers.
    for (const n of reaching(file, after))
      if (!listed.has(n)) {
        listed.add(n);
        refs.push(n);
      }
    // After the trash, surviving notes whose links find it once something trashed is gone.
    if (after)
      for (const n of heirs.get(file) ?? [])
        if (!listed.has(n)) {
          listed.add(n);
          refs.push(n);
        }
    const seen: Array<"public" | "private" | "unknown"> = [];
    for (const r of refs) {
      // A note put in the trash shows nothing once the change is made.
      if (after && o.gone?.has(r)) continue;
      // An outside app's own note in `Agents/` is never evidence that the file is public, as the
      // index reads it (the security review, area 3, finding 1; Codex, 26 November 2026), but a
      // private one still keeps it private (Claude review, round 3): judged where it is on each
      // side, so an app note moved out of `Agents/` counts like any note after and asks first.
      const app = inAgentsFolder(after ? (moved.get(r) ?? r) : r);
      // A note outside the moves is judged from its bytes on disk now (outsideText).
      let text = texts.get(r);
      if (text === undefined) {
        text = outsideText(r);
        // A note gone from the disk, the index not yet told, shows nothing: as the index will
        // judge it once caught up (Claude review). Its absence is bound in the token.
        if (text === undefined) continue;
      }
      // A note the index holds (a change in flight) or failed to read counts as unknown there by
      // its row, whatever its words now say, so it keeps the file from readers, any note, an app's
      // or not; after the change too, while it stays where it is (Codex, 6 December 2026, finding
      // 1; 7 December 2026, finding 3). Read first, so its hash guards the write (round 2).
      if (indexed.has(r) && setAside(r) && (!after || !moved.has(r))) {
        seen.push("unknown");
        continue;
      }
      // A note whose words no longer link to the file (nor, after the trash, to the namesake gone
      // whose name it took) does not judge it.
      if (!stillLinks(r, text, file, after)) continue;
      const one = classifyNote(after ? (moved.get(r) ?? r) : r, text, policyNow);
      // An app's public note says nothing; any other public note showing it settles it: no need
      // to read the rest (a logo in 5,000 notes).
      if (one === "public") {
        if (app) continue;
        return "public";
      }
      seen.push(one);
    }
    if (seen.length > 0) return "private";
    // Nothing known to show it: public, unless the index does not yet know every note. After the
    // change, public all the same: a note the index does not know yet holds nothing back for long,
    // and the referrers the change takes away are gone for good, so judging the after side by the
    // index's state now would let the file go public once an unrelated failure clears (Codex,
    // 7 December 2026, finding 2).
    return complete || after ? "public" : "private";
  };
  // A note the index holds, failed to read or cannot tell from another counts as unknown until it is
  // read again, whatever its words say: a move must not make it public unasked (Codex, 13 December
  // 2026). It can only add the question, never skip one. A new name in the same folder moves nothing.
  const unsettled = moves.some((m) => isNote(m.from)) ? index.unsettledKeys() : new Set<string>();
  for (const m of moves) {
    const text = texts.get(m.from) ?? null;
    const note = isNote(m.from);
    const words = note ? privacyAt(m.from, text, policyNow) : null;
    const was =
      words === null
        ? attachmentAt(m.from, m.from, false)
        : words === "public" &&
            unsettled.has(pathKey(m.from)) &&
            folderOf(m.from) !== folderOf(m.to)
          ? "unknown"
          : words;
    const will = note ? privacyAt(m.to, text, policyNow) : attachmentAt(m.from, m.to, true);
    const leaving =
      was !== "public" &&
      (will === "public" ||
        (will === "unknown" && inPrivateFolder(m.from) && !inPrivateFolder(m.to)));
    const entering = was === "public" && will !== "public";
    if (leaving) becomesPublic.push(m.from);
    else if (entering) becomesPrivate.push(m.from);
  }
  // A picture or PDF that stays where it is, but that a moving note embeds, is judged again too:
  // its only private embedder leaving Private makes it public (Claude review, 18 November 2026).
  const embedded = index.db.prepare(
    "select distinct l.dest as path from links l join notes n on n.id = l.src join files f on f.path = l.dest where n.path = ? and f.kind = 'file'",
  );
  const stays = new Set<string>();
  for (const m of moves)
    if (isNote(m.from)) {
      for (const r of embedded.all(m.from) as { path: string }[])
        if (!isNote(r.path) && !moved.has(r.path)) stays.add(r.path);
      const text = texts.get(m.from);
      if (text !== undefined && movingSet.has(m.from))
        // As they stand and once moved: a picture its raw HTML reaches from the new folder.
        for (const f of [...linksOf(m.from, text), ...linksOf(m.from, text, m.to)])
          if (!isNote(f) && !moved.has(f)) stays.add(f);
    }
  // A picture or PDF left behind by notes put in the trash: its only private referrer gone, it
  // would be public once the index catches up, so the trash asks first (Codex's merge review of
  // a-folder-fast, finding 5, 6 December 2026). What the trashed notes' words reach now counts too.
  for (const n of o.gone ?? []) {
    if (!isNote(n)) continue;
    for (const r of embedded.all(n) as { path: string }[])
      if (!isNote(r.path) && !o.gone?.has(r.path)) stays.add(r.path);
    const text = texts.get(n);
    if (text !== undefined)
      for (const f of linksOf(n, text)) if (!isNote(f) && !o.gone?.has(f)) stays.add(f);
  }
  for (const f of heirs.keys()) if (!isNote(f) && !trashed?.has(f) && !moved.has(f)) stays.add(f);
  for (const file of [...stays].sort()) {
    const was = attachmentAt(file, file, false);
    const will = attachmentAt(file, file, true);
    if (was !== "public" && will === "public") becomesPublic.push(file);
    else if (was === "public" && will !== "public") becomesPrivate.push(file);
  }
  // Notes put back (from the trash, or by undoing their deletion) show again what their links
  // reach where they land: a picture now shown only by private notes, that a public note put back
  // shows, would be public again with no question (G2, Stream C's list, 23 November 2026). A
  // picture in the Private folder stays private whoever shows it.
  const judgedAgain = new Set([...becomesPublic, ...becomesPrivate]);
  for (const r of restored) {
    if (privacyAt(r.to, r.text, policyNow) !== "public") continue;
    // A saved answer shows nothing the index counts, as with the moving notes (Claude review).
    if (answerOf(parseNote(r.to, r.text))) continue;
    // Nor does an app's public note put back into `Agents/`: it is never evidence that a file is
    // public (Codex's merge review of a-folder-fast, finding 7: a false question only).
    if (inAgentsFolder(r.to)) continue;
    for (const f of [...linksOf(r.to, r.text)].sort()) {
      if (isNote(f) || inPrivateFolder(f) || moved.has(f) || judgedAgain.has(f)) continue;
      judgedAgain.add(f);
      if (attachmentAt(f, f, false) !== "public") becomesPublic.push(f);
    }
  }
  return {
    becomesPublic,
    becomesPrivate,
    embedders: [...outside]
      .map(([path, seen]): [string, string | null] => [path, seen?.hash ?? null])
      .sort((a, b) => (a[0] < b[0] ? -1 : 1)),
    // A file that becomes public is bound by its bytes: replaced after the question, the answer
    // given was not about it (Codex, 7 December 2026, finding 5).
    exposed: becomesPublic
      .filter((f) => !isNote(f) && !moved.has(f))
      .sort()
      .map((f): [string, string | null] => {
        const bytes = o.writer.read(f);
        return [f, bytes ? sha256(bytes) : null];
      }),
  };
}

/**
 * The move plan must be of the very bytes privacy was judged from: a file or an outside note that
 * changed between the two reads (an edit, a sync) refuses rather than moving words nobody was
 * asked about (Codex, 18 November 2026).
 */
export function sameBytes(
  plan: {
    moves: Array<{ from: string; hash: string }>;
    rewrites: Array<{ path: string; hash: string }>;
  },
  hashes: Map<string, string>,
  embedders: Array<[string, string | null]>,
): void {
  const judged = new Map(embedders);
  const changed =
    plan.moves.find((m) => hashes.has(m.from) && hashes.get(m.from) !== m.hash)?.from ??
    plan.rewrites.find((r) => judged.has(r.path) && judged.get(r.path) !== r.hash)?.path;
  if (changed) throw new CommandError("conflict", `${changed} changed just now. Try again.`);
}

/** The outside notes a change's privacy was judged from that the change itself does not write. */
export function depsOutside(
  embedders: Array<[string, string | null]>,
  ops: ChangeOp[],
): Array<[string, string | null]> {
  const touched = new Set(ops.flatMap((op) => (op.op === "move" ? [op.from, op.to] : [op.path])));
  return embedders.filter(([path]) => !touched.has(path));
}

export type FolderChangeKind = "rename" | "move" | "trash";

export interface FolderPlan {
  kind: FolderChangeKind;
  from: string;
  to: string | null;
  notes: number;
  files: number;
  bytes: number;
  /** The journalled change's parts, backlink rewrites and pin changes included. */
  ops: ChangeOp[];
  updated: Array<{ path: string; links: number }>;
  /** Pins that follow the folder or go with it. */
  pins: Array<{ from: string; to: string | null }>;
  /** Notes whose privacy would change. */
  becomesPublic: string[];
  becomesPrivate: string[];
  /** Why the change cannot be made at all, in plain words; null when it can. */
  blocked: string | null;
  /** Binds an approval to exactly this plan: every path, hash, destination, rewrite and the policy. */
  token: string;
  /** The privacy policy the plan was judged under, as the settings hold it. */
  policy: string;
  /** For a trash: the deletion's id. */
  id?: string;
  /** Outside notes its privacy was judged from, with their hashes, for the change's guard. */
  deps?: Array<[string, string | null]>;
}

/**
 * Plan a change to the folder `from`: `to` is where it goes (null: the trash). Everything is worked
 * out against the disk and the index now; a plan that cannot be made is `blocked` with the reason,
 * and a folder that must not be touched is refused outright.
 */
export function planFolder(
  o: {
    index: SearchIndex;
    writer: VaultWriter;
    vault: Vault;
    now: number;
    author: string;
  },
  kind: FolderChangeKind,
  from: string,
  to: string | null,
): FolderPlan {
  const { index, writer, vault } = o;
  const walked = walkFolder(vault, from);
  if (!walked.exists) throw new CommandError("not_found", `There is no folder called ${from}.`);
  if (walked.links.length > 0)
    throw new CommandError(
      "refused",
      `${from} holds a link to somewhere else (${walked.links[0]}), which Pompom does not move. Take it out first.`,
    );
  const policyNow = readPolicy(vault);
  const policy = JSON.stringify(policyNow);
  const base = {
    kind,
    from,
    to,
    notes: walked.files.filter((f) => isNote(f.path)).length,
    files: walked.files.length,
    bytes: walked.files.reduce((n, f) => n + f.size, 0),
    ops: [] as ChangeOp[],
    updated: [] as FolderPlan["updated"],
    pins: [] as FolderPlan["pins"],
    becomesPublic: [] as string[],
    becomesPrivate: [] as string[],
    policy,
  };
  const blocked = (reason: string): FolderPlan => ({
    ...base,
    blocked: reason,
    token: tokenOf({ blocked: reason, from, to }),
  });
  if (walked.files.length === 0)
    throw new CommandError("not_found", `${from} has no notes or files in it.`);
  const split = "Split it into parts first: move some of its folders out, then change each.";
  if (walked.over)
    return blocked(
      walked.files.filter((f) => isNote(f.path)).length > LIMITS.notes
        ? `${from} holds more than ${LIMITS.notes.toLocaleString("en-GB")} notes, more than one change may hold in this release. ${split}`
        : `${from} holds more than ${LIMITS.bytes / 1024 / 1024} MB, more than one change may hold in this release. ${split}`,
    );
  if (to !== null && pathKey(from) === pathKey(to) && walked.hidden.length > 0)
    throw new CommandError(
      "refused",
      `${from} holds hidden files (${walked.hidden[0]}), which would keep its old capitals. Take them out first.`,
    );

  // Each file as it is now: its words, to judge privacy and to bind the approval to.
  const texts = new Map<string, string>();
  const hashes = new Map<string, string>();
  for (const f of walked.files) {
    const bytes = writer.read(f.path);
    if (!bytes) throw new CommandError("conflict", `${f.path} changed just now. Try again.`);
    hashes.set(f.path, sha256(bytes));
    if (isNote(f.path)) texts.set(f.path, bytes.toString("utf8"));
  }
  const moves = walked.files.map((f) => ({
    from: f.path,
    to: to === null ? null : `${to}${f.path.slice(from.length)}`,
  }));

  const snap = readPinSnapshot(writer);
  const isHit = (p: string) => p === from || p.startsWith(`${from}/`);
  const hit = [...snap.pins.public, ...snap.pins.private].filter(isHit);
  const mapTo = new Map(moves.map((m) => [m.from, m.to as string]));
  const remap = (p: string) => mapTo.get(p) ?? p;
  // The notes that move are judged by their words from where they go, so a note newly reaching a
  // pinned picture from there counts (Codex, 7 December 2026, finding 4); what goes to the trash
  // shows nothing after (finding 7).
  const pinView: PinView = {
    index,
    vault,
    remap,
    ...(to === null
      ? trashView(index, new Set(walked.files.map((f) => f.path)))
      : { moving: new Map([...texts].filter(([p]) => isNote(p))) }),
  };
  const pins = pinsAfter(pinView, snap, { from, to }, (oldPath) => texts.get(oldPath) ?? undefined);
  // The user's topic names anchored to notes in the folder follow them (the Graph).
  const named = followRename(writer, { from, to });
  const pinChanges = notPrivateOps(
    notPrivateAfter(pinView, snap, [{ from, to }], (oldPath) => texts.get(oldPath)),
    snap,
    [...pinsOps(pins, snap, named.edit.edit), ...named.edit.ops],
  );
  const pinList = hit.map((p) => ({
    from: p,
    to: to === null ? null : `${to}${p.slice(from.length)}`,
  }));

  if (to === null) {
    const unsettled = index.unsettledKeys();
    const entries: Entry[] = walked.files.map((f) => {
      const text = texts.get(f.path) ?? null;
      return {
        path: f.path,
        hash: hashes.get(f.path) as string,
        // Anything not known to be public stays private in the trash; a file by the attachment
        // rules too, so one only private notes embed stays private.
        private:
          privacyAt(f.path, text, policyNow) !== "public" ||
          (isNote(f.path) && unsettled.has(pathKey(f.path))) ||
          (!isNote(f.path) && index.attachmentPrivacy(f.path) !== "public"),
      };
    });
    // What the folder's notes leave behind: a picture outside it whose only private referrer goes
    // to the trash would be public after, so the trash asks first (finding 5).
    const left = judgeMoves(
      {
        index,
        writer,
        policy: policyNow,
        texts,
        gone: new Set(walked.files.map((f) => f.path)),
        ...(pinView.after ? { after: pinView.after } : {}),
      },
      [],
    );
    base.becomesPublic.push(...left.becomesPublic);
    base.becomesPrivate.push(...left.becomesPrivate);
    const { id, ops } = trashFolderOps(from, entries, {
      author: o.author,
      now: o.now,
      pins: [
        ...snap.pins.public.filter(isHit).map((path) => ({ path, private: false })),
        ...snap.pins.private.filter(isHit).map((path) => ({ path, private: true })),
      ],
    });
    const all = [...ops, ...pinChanges];
    return {
      ...base,
      ops: all,
      // The notes outside the folder that kept a picture private, guarded to the write like a
      // move's: one losing its link meanwhile, or before a crash's recovery ends the trash, refuses
      // (Codex, 7 December 2026, finding 6).
      // And the files it makes public, so one replaced before a crash's recovery refuses (round 2).
      deps: depsOutside([...left.embedders, ...left.exposed], all),
      pins: pinList,
      blocked: null,
      id,
      token: tokenOf({
        kind,
        from,
        entries: entries.map((e) => [e.path, e.hash, e.private]),
        pins: pinChanges.map((p) => ("content" in p ? sha256(Buffer.from(p.content)) : "")),
        embedders: embedderHashes(
          index,
          writer,
          walked.files.map((f) => f.path),
        ),
        // The notes outside the folder that a left-behind picture was judged from, and what was.
        left: [left.embedders, left.becomesPublic, left.becomesPrivate, left.exposed],
        policy,
      }),
    };
  }

  const judged = judgeMoves(
    { index, writer, policy: policyNow, texts },
    moves as Array<{ from: string; to: string }>,
  );
  base.becomesPublic.push(...judged.becomesPublic);
  base.becomesPrivate.push(...judged.becomesPrivate);

  const plan = planMoves(index, writer, moves as Array<{ from: string; to: string }>);
  sameBytes(plan, hashes, judged.embedders);
  const backlinks = plan.updated.reduce((n, u) => n + u.links, 0);
  const full: FolderPlan = {
    ...base,
    ops: [...plan.ops, ...pinChanges],
    deps: depsOutside([...judged.embedders, ...judged.exposed], plan.ops),
    updated: plan.updated,
    pins: pinList,
    blocked:
      backlinks > LIMITS.backlinks
        ? `Changing ${from} would rewrite ${backlinks.toLocaleString("en-GB")} links, more than one change may hold in this release (${LIMITS.backlinks.toLocaleString("en-GB")}). ${split}`
        : null,
    token: tokenOf({
      kind,
      from,
      to,
      moves: plan.moves.map((m) => [m.from, m.to, m.hash]),
      rewrites: plan.rewrites.map((r) => [r.path, r.hash]),
      pins: pinChanges.map((p) => ("content" in p ? sha256(Buffer.from(p.content)) : "")),
      // The notes outside the folder that a picture's privacy was judged from (Codex, 18 November
      // 2026): one changed since the question changes what was asked about. And what was judged.
      embedders: judged.embedders,
      becomes: [judged.becomesPublic, judged.becomesPrivate],
      exposed: judged.exposed,
      policy,
    }),
  };
  return full;
}

/**
 * What a pin's side and a trash's privacy go by once `gone` is trashed: the notes gone, and the
 * links as they will resolve without them, made once for both (Codex, 7 December 2026, round 2).
 */
export function trashView(index: SearchIndex, gone: Set<string>) {
  let made: LinkResolver | undefined;
  const after = () => {
    if (!made) made = index.resolverWithout(gone);
    return made;
  };
  return { gone, after };
}
