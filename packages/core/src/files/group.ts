// Several notes and folders picked together, moved or trashed as one change (`files move`,
// docs/files-many-plan.md, "One change in core"): one map of every file that moves, every link
// resolved against the vault as it will be after all of them, the pins and names that follow, and
// every note whose privacy would change, bound by one token. Nothing here writes; the command
// applies the plan as one journalled change with one undo.
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { CommandError, PlainError } from "../commands/registry.ts";
import { followRename } from "../graph/own-names.ts";
import { type PrivacyPolicy, readPolicy } from "../privacy/classify.ts";
import type { SearchIndex } from "../search/store.ts";
import { GUIDELINES_FIXED, GUIDELINES_PATH, isGuidelines } from "../vault/guidelines.ts";
import { clashKey, pathKey } from "../vault/paths.ts";
import { inPrivateFolder } from "../vault/private.ts";
import type { Vault } from "../vault/vault.ts";
import type { ChangeOp } from "../write/journal.ts";
import { sha256 } from "../write/records.ts";
import type { VaultWriter } from "../write/writer.ts";
import { tokenOf } from "./block-move.ts";
import {
  depsOutside,
  embedderHashes,
  judgeMoves,
  LIMITS,
  pompomFolder,
  privacyAt,
  sameBytes,
  trashView,
  type Walked,
  walkFolder,
} from "./folder.ts";
import { planMoves } from "./move.ts";
import { folderOf, nameOf } from "./names.ts";
import { notPrivateAfter, notPrivateOps } from "./not-private.ts";
import { type Pins, type PinView, pinsAfter, pinsOps, readPinSnapshot } from "./pins.ts";
import { commonFolder, type Entry, type PickedRoot, trashPickedOps } from "./trash.ts";
import { emptyFolderBlocker, emptyFolderOnDisk } from "./tree.ts";

const isNote = (path: string) => /\.md$/i.test(path);

/** A note that would arrive at the top as AGENTS.md: refused, so it never becomes it by a move. */
const GUIDELINES_INTO =
  "A note called AGENTS.md at the top of your vault is the one AI tools read first, so Pompom does not move one there. Rename it first.";

/** A day's note: `Daily/YYYY-MM-DD.md`. */
export const isDailyNote = (path: string) => /^daily\/\d{4}-\d{2}-\d{2}\.md$/.test(pathKey(path));

/** One note, file or folder of the group, and where it goes (null: the trash). */
export interface GroupRoot {
  path: string;
  folder: boolean;
  to: string | null;
}

/** An empty folder of the group: no file the change could journal, so made and removed apart. */
export interface EmptyRoot {
  from: string;
  to: string | null;
  /** Its empty folders, by their path below it, so a move makes them again at the new place. */
  below: string[];
}

export interface GroupPlan {
  /** What moves or goes to the trash, in the order given, each once. */
  roots: GroupRoot[];
  /** Given, but already in the folder they would move to: left where they are. */
  there: string[];
  /** Given, but inside another one given: they go with it, counted once. */
  inside: string[];
  /** The empty folders among `roots`. */
  empty: EmptyRoot[];
  to: string | null;
  notes: number;
  files: number;
  bytes: number;
  ops: ChangeOp[];
  updated: Array<{ path: string; links: number }>;
  pins: Array<{ from: string; to: string | null }>;
  becomesPublic: string[];
  becomesPrivate: string[];
  /** Day notes the move takes out of Daily: asked first (`--daily accept`). */
  dailyOut: string[];
  /** The AGENTS note is among a trash: asked first (`--guidelines accept`). */
  guidelines: boolean;
  /** Why it cannot be made at all, in plain words; null when it can. */
  blocked: string | null;
  /** Binds an approval to exactly this plan. */
  token: string;
  policy: string;
  /** For a trash: the deletion's id (absent when only empty folders go). */
  id?: string;
  /** Outside notes its privacy was judged from, with their hashes, for the change's guard. */
  deps: Array<[string, string | null]>;
}

const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** "3 notes and 2 folders", for what was picked: notes, other files and folders counted apart. */
export function groupName(roots: Array<{ path: string; folder: boolean }>): string {
  const folders = roots.filter((r) => r.folder).length;
  const notes = roots.filter((r) => !r.folder && isNote(r.path)).length;
  const files = roots.length - folders - notes;
  return [
    notes ? many(notes, "note") : "",
    files ? many(files, "file") : "",
    folders ? many(folders, "folder") : "",
  ]
    .filter(Boolean)
    .join(files && notes && folders ? ", " : " and ")
    .replace(/, ([^,]*)$/, " and $1");
}

/** The words for one of Pompom's own folders given as a root. */
const OWN = (own: string, what: string) =>
  `${own} is made by Pompom, which looks for it by name, so it cannot be ${what}. Notes and folders inside it can be.`;

/** What a path is on disk, by its exact spelling: a folder, a file, a link, or nothing. */
function kindAt(vault: Vault, path: string): "folder" | "file" | "link" | "none" {
  try {
    const full = vault.resolve(path);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) return "link";
    // The disk's own spelling, so a case-insensitive disk's other spelling is not this one.
    if (realpathSync.native(full) !== join(realpathSync.native(vault.root), path)) return "none";
    return st.isDirectory() ? "folder" : st.isFile() ? "file" : "none";
  } catch {
    return "none";
  }
}

/** Every empty folder below an empty folder, by its path below it, shallowest first. */
function emptyBelow(vault: Vault, folder: string): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    for (const e of readdirSync(join(vault.resolve(folder), rel), { withFileTypes: true })) {
      if (!e.isDirectory() || e.isSymbolicLink() || e.name.startsWith(".")) continue;
      const p = rel ? `${rel}/${e.name}` : e.name;
      out.push(p);
      walk(p);
    }
  };
  walk("");
  return out;
}

/**
 * Plan moving `from` (exact vault paths of notes, files and folders) into the folder `to`, or to
 * the trash (null). Refuses outright what must never be done (one of Pompom's own folders, the
 * AGENTS note moved, a folder into itself, a link to somewhere else); a plan that cannot be made
 * as it stands is `blocked` with the reason (a name taken, past the limits).
 */
export function planGroup(
  o: { index: SearchIndex; writer: VaultWriter; vault: Vault; now: number; author: string },
  from: string[],
  to: string | null,
): GroupPlan {
  const { index, writer, vault } = o;
  const what = to === null ? "trashed" : "moved";

  // Each given path once, as it is on disk; those inside another given folder go with it.
  const given: Array<{ path: string; folder: boolean }> = [];
  for (const raw of from) {
    const path = raw.replace(/^\/+|\/+$/g, "");
    if (path === "") throw new CommandError("usage", "Say which notes and folders.");
    // Each part a name, as the index knows paths: `A//B` or `A/./B` never reaches the disk.
    if (path.split("/").some((p) => p === "" || p === "." || p === ".."))
      throw new CommandError("usage", `${path} is not a path in the vault.`);
    const kind = kindAt(vault, path);
    if (kind === "none") throw new CommandError("not_found", `There is nothing at ${path}.`);
    if (kind === "link")
      throw new CommandError(
        "refused",
        `${path} is a link to somewhere else, which Pompom does not move. Take it out first.`,
      );
    // Compared exactly: kindAt has checked each is the disk's own spelling, so on a disk that
    // tells case apart `a.md` and `A.md` are two notes, and on one that does not they never both pass.
    if (given.some((g) => g.path.normalize("NFC") === path.normalize("NFC"))) continue;
    given.push({ path, folder: kind === "folder" });
  }
  if (given.length === 0) throw new CommandError("usage", "Say which notes and folders.");
  const under = (p: string, folder: string) =>
    p.normalize("NFC").startsWith(`${folder.normalize("NFC")}/`);
  // Into itself is judged loosely, in any case or form: refusing too much is safe there.
  const underLoose = (p: string, folder: string) => pathKey(p).startsWith(`${pathKey(folder)}/`);
  const inside = given.filter((g) => given.some((f) => f.folder && under(g.path, f.path)));
  let picked = given.filter((g) => !inside.includes(g));

  for (const g of picked) {
    const own = g.folder && !g.path.includes("/") ? pompomFolder(g.path) : undefined;
    if (own) throw new CommandError("refused", OWN(own, what));
    if (to !== null && isGuidelines(g.path))
      throw new PlainError("guidelines_fixed", GUIDELINES_FIXED);
  }

  // Where each goes; already there, left; into itself, refused.
  const there: string[] = [];
  if (to !== null) {
    for (const g of picked)
      if (g.folder && (pathKey(to) === pathKey(g.path) || underLoose(to, g.path)))
        throw new CommandError("usage", `A folder cannot be moved into itself: ${g.path}.`);
    for (const g of picked) if (pathKey(folderOf(g.path)) === pathKey(to)) there.push(g.path);
    picked = picked.filter((g) => !there.includes(g.path));
    if (picked.length === 0)
      throw new CommandError(
        "usage",
        given.length - inside.length === 1 ? "It is already there." : "They are already there.",
      );
  }
  const dest = (p: string) => (to === null ? null : to ? `${to}/${nameOf(p)}` : nameOf(p));
  const roots: GroupRoot[] = picked.map((g) => ({ ...g, to: dest(g.path) }));

  const policyNow: PrivacyPolicy = readPolicy(vault);
  const policy = JSON.stringify(policyNow);
  const out: GroupPlan = {
    roots,
    there,
    inside: inside.map((g) => g.path),
    empty: [],
    to,
    notes: 0,
    files: 0,
    bytes: 0,
    ops: [],
    updated: [],
    pins: [],
    becomesPublic: [],
    becomesPrivate: [],
    dailyOut: [],
    guidelines: to === null && roots.some((r) => isGuidelines(r.path)),
    blocked: null,
    token: "",
    policy,
    deps: [],
  };
  const blocked = (reason: string): GroupPlan => ({
    ...out,
    blocked: reason,
    token: tokenOf({ blocked: reason, from: roots.map((r) => r.path), to }),
  });

  // The folder they go into, part by part as the disk has it: a link anywhere on the way is
  // refused, and a part spelt another way (`archive` beside `Archive`) blocks, so empty folders
  // made outside the writer go exactly where the writer would put files (Codex, 18 November 2026).
  if (to) {
    let dir = "";
    for (const part of to.split("/")) {
      let names: string[];
      try {
        names = readdirSync(dir ? vault.resolve(dir) : vault.root);
      } catch {
        break; // not there yet: the rest is made new
      }
      const here = dir ? `${dir}/${part}` : part;
      if (names.includes(part)) {
        const twin = names.find((n) => n !== part && clashKey(n) === clashKey(part));
        if (twin)
          return blocked(
            `${dir || "The top of the vault"} has both ${part} and ${twin}, which Pompom cannot tell apart. Rename one first; nothing was moved.`,
          );
        if (kindAt(vault, here) !== "folder")
          throw new CommandError("refused", `${here} is not a folder Pompom can move things into.`);
        dir = here;
        continue;
      }
      const other = names.find((n) => clashKey(n) === clashKey(part));
      if (other)
        return blocked(
          `${dir || "The top of the vault"} already has ${other}, spelt differently from ${part}. Choose ${dir ? `${dir}/` : ""}${other} instead; nothing was moved.`,
        );
      break;
    }
  }

  // Names: each destination against the disk and against the others, by the writer's own clash
  // rule (`ς` and `σ` clash), so two never land on one path and two folders never merge.
  if (to !== null) {
    let names: string[] = [];
    try {
      names = readdirSync(to ? vault.resolve(to) : vault.root);
    } catch {
      // Not there yet: made by the move.
    }
    const seen = new Map<string, string>();
    for (const r of roots) {
      const name = nameOf(r.path);
      if (!to && r.folder && pompomFolder(name))
        throw new CommandError(
          "refused",
          `${pompomFolder(name)} is a name Pompom keeps for its own folder, so no other folder can have it.`,
        );
      // A note arriving at the top as AGENTS.md would become the note agents read first.
      if (!to && !r.folder && clashKey(name) === clashKey(GUIDELINES_PATH))
        throw new PlainError("guidelines_fixed", GUIDELINES_INTO);
      const onDisk = names.find((n) => clashKey(n) === clashKey(name));
      const where = to || "The top of the vault";
      if (onDisk)
        return blocked(
          `${where} already has ${r.folder ? "a folder" : isNote(name) ? "a note" : "a file"} called ${onDisk.replace(/\.md$/i, "")}. Rename one first; nothing was moved.`,
        );
      const other = seen.get(clashKey(name));
      if (other)
        return blocked(
          `${other} and ${r.path} would have the same name in ${to || "the top of the vault"}. Rename one first; nothing was moved.`,
        );
      seen.set(clashKey(name), r.path);
    }
  }

  // Every file that goes, read from the disk; empty folders apart; the limits as one running total.
  const split = "Split them into smaller groups first.";
  const files: Array<{ path: string; size: number; to: string | null }> = [];
  for (const r of roots) {
    if (!r.folder) {
      files.push({ path: r.path, size: lstatSync(vault.resolve(r.path)).size, to: r.to });
      continue;
    }
    const walked: Walked = walkFolder(vault, r.path);
    if (walked.links.length > 0)
      throw new CommandError(
        "refused",
        `${r.path} holds a link to somewhere else (${walked.links[0]}), which Pompom does not move. Take it out first.`,
      );
    if (walked.over) return blocked(`${r.path} holds more than one change may hold. ${split}`);
    // Hidden files are not part of the vault and Pompom does not move them: the whole group
    // stops, as the plan says, rather than leaving the folder behind holding them (Codex).
    if (walked.files.length > 0 && walked.hidden.length > 0)
      return blocked(
        `${r.path} holds a hidden file (${walked.hidden[0]}), which Pompom does not ${to === null ? "remove" : "move"}. Take it out first.`,
      );
    if (walked.files.length === 0) {
      // Nothing in it but empty folders (and a Finder `.DS_Store`): made again where it goes.
      const hidden = emptyFolderOnDisk(vault, r.path)
        ? emptyFolderBlocker(vault, r.path)
        : walked.hidden[0];
      if (hidden)
        return blocked(
          `${r.path} holds a hidden file (${hidden}), which Pompom does not ${to === null ? "remove" : "move"}. Take it out first.`,
        );
      out.empty.push({ from: r.path, to: r.to, below: emptyBelow(vault, r.path) });
      continue;
    }
    for (const f of walked.files)
      files.push({
        ...f,
        to: r.to === null ? null : `${r.to}${f.path.slice(r.path.length)}`,
      });
  }
  out.files = files.length;
  out.notes = files.filter((f) => isNote(f.path)).length;
  out.bytes = files.reduce((n, f) => n + f.size, 0);
  if (out.notes > LIMITS.notes)
    return blocked(
      `These hold more than ${LIMITS.notes.toLocaleString("en-GB")} notes, more than one change may hold in this release. ${split}`,
    );
  if (out.bytes > LIMITS.bytes)
    return blocked(
      `These hold more than ${LIMITS.bytes / 1024 / 1024} MB, more than one change may hold in this release. ${split}`,
    );

  // Each file as it is now: its words, to judge privacy and to bind the approval to.
  const texts = new Map<string, string>();
  const hashes = new Map<string, string>();
  for (const f of files) {
    const bytes = writer.read(f.path);
    if (!bytes) throw new CommandError("conflict", `${f.path} changed just now. Try again.`);
    hashes.set(f.path, sha256(bytes));
    if (isNote(f.path)) texts.set(f.path, bytes.toString("utf8"));
  }
  if (to !== null)
    out.dailyOut = files
      .filter((f) => isDailyNote(f.path) && !isDailyNote(f.to as string))
      .map((f) => f.path);

  // Pins and names follow, or go with them; a pin is matched as each root is.
  const snap = readPinSnapshot(writer);
  const isHit = (p: string) => roots.some((r) => p === r.path || p.startsWith(`${r.path}/`));
  const rootOf = (p: string) =>
    roots.find((r) => p === r.path || p.startsWith(`${r.path}/`)) as GroupRoot;
  const mapTo = new Map(files.map((f) => [f.path, f.to]));
  // Moving notes judged from where they go (Codex, 7 December 2026, finding 4); what goes to the
  // trash shows nothing after (finding 7).
  const pinView: PinView = {
    index,
    vault,
    remap: (p: string) => mapTo.get(p) ?? p,
    ...(to === null
      ? trashView(index, new Set(files.map((f) => f.path)))
      : { moving: new Map([...texts].filter(([p]) => isNote(p))) }),
  };
  let pins: Pins = snap.pins;
  for (const r of roots)
    pins = pinsAfter(
      pinView,
      { ...snap, pins },
      { from: r.path, to: r.to },
      (oldPath) => texts.get(oldPath) ?? undefined,
    );
  const named = followRename(
    writer,
    to === null
      ? { from: roots.map((r) => r.path), to: null }
      : { moves: roots.map((r) => ({ from: r.path, to: r.to as string })) },
  );
  const pinChanges = notPrivateOps(
    notPrivateAfter(
      pinView,
      snap,
      roots.map((r) => ({ from: r.path, to: r.to })),
      (oldPath) => texts.get(oldPath),
    ),
    snap,
    [...pinsOps(pins, snap, named.edit.edit), ...named.edit.ops],
  );
  const hit = [...snap.pins.public, ...snap.pins.private].filter(isHit);
  out.pins = hit.map((p) => {
    const r = rootOf(p);
    return { from: p, to: r.to === null ? null : `${r.to}${p.slice(r.path.length)}` };
  });
  const pinHashes = pinChanges.map((p) => ("content" in p ? sha256(Buffer.from(p.content)) : ""));
  const emptyKey = out.empty.map((e) => [e.from, e.to, e.below]);

  if (to === null) {
    if (files.length === 0)
      return {
        ...out,
        token: tokenOf({ group: "trash", empty: emptyKey, policy }),
      };
    const unsettled = index.unsettledKeys();
    const entries: Entry[] = files.map((f) => ({
      path: f.path,
      hash: hashes.get(f.path) as string,
      // Anything not known to be public stays private in the trash; a file by the attachment
      // rules too, so one only private notes embed stays private.
      private: isNote(f.path)
        ? privacyAt(f.path, texts.get(f.path) ?? null, policyNow) !== "public" ||
          unsettled.has(pathKey(f.path))
        : inPrivateFolder(f.path) || index.attachmentPrivacy(f.path) !== "public",
    }));
    // What the picked notes leave behind: a picture outside them whose only private referrer goes
    // to the trash would be public after, so the trash asks first (Codex's merge review of
    // a-folder-fast, finding 5, 6 December 2026).
    const left = judgeMoves(
      {
        index,
        writer,
        policy: policyNow,
        texts,
        gone: new Set(files.map((f) => f.path)),
        ...(pinView.after ? { after: pinView.after } : {}),
      },
      [],
    );
    out.becomesPublic = left.becomesPublic;
    out.becomesPrivate = left.becomesPrivate;
    const pickedRoots: PickedRoot[] = roots
      .filter((r) => !out.empty.some((e) => e.from === r.path))
      .map((r) => ({ path: r.path, folder: r.folder }));
    const { id, ops } = trashPickedOps(entries, {
      path: commonFolder(roots.map((r) => r.path)),
      author: o.author,
      now: o.now,
      pins: [
        ...snap.pins.public.filter(isHit).map((path) => ({ path, private: false })),
        ...snap.pins.private.filter(isHit).map((path) => ({ path, private: true })),
      ],
      roots: pickedRoots,
    });
    const all = [...ops, ...pinChanges];
    return {
      ...out,
      ops: all,
      // Outside notes that kept a picture private, guarded to the write (finding 6).
      deps: depsOutside([...left.embedders, ...left.exposed], all),
      id,
      token: tokenOf({
        group: "trash",
        roots: roots.map((r) => [r.path, r.folder]),
        entries: entries.map((e) => [e.path, e.hash, e.private]),
        empty: emptyKey,
        pins: pinHashes,
        embedders: embedderHashes(
          index,
          writer,
          files.map((f) => f.path),
        ),
        left: [left.embedders, left.becomesPublic, left.becomesPrivate, left.exposed],
        guidelines: out.guidelines,
        policy,
      }),
    };
  }

  const moves = files.map((f) => ({ from: f.path, to: f.to as string }));
  const judged = judgeMoves({ index, writer, policy: policyNow, texts }, moves);
  out.becomesPublic = judged.becomesPublic;
  out.becomesPrivate = judged.becomesPrivate;
  const plan =
    moves.length > 0
      ? planMoves(index, writer, moves)
      : { ops: [], updated: [], moves: [], rewrites: [] };
  sameBytes(plan, hashes, judged.embedders);
  const backlinks = plan.updated.reduce((n, u) => n + u.links, 0);
  return {
    ...out,
    ops: [...plan.ops, ...pinChanges],
    deps: depsOutside([...judged.embedders, ...judged.exposed], plan.ops),
    updated: plan.updated,
    blocked:
      backlinks > LIMITS.backlinks
        ? `Moving these would rewrite ${backlinks.toLocaleString("en-GB")} links, more than one change may hold in this release (${LIMITS.backlinks.toLocaleString("en-GB")}). ${split}`
        : null,
    token: tokenOf({
      group: "move",
      to,
      roots: roots.map((r) => [r.path, r.folder, r.to]),
      moves: plan.moves.map((m) => [m.from, m.to, m.hash]),
      rewrites: plan.rewrites.map((r) => [r.path, r.hash]),
      empty: emptyKey,
      pins: pinHashes,
      embedders: judged.embedders,
      becomes: [judged.becomesPublic, judged.becomesPrivate],
      exposed: judged.exposed,
      dailyOut: out.dailyOut,
      policy,
    }),
  };
}
