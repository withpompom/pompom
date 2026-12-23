// The vault's long history: git checkpoints, made by Pompom with an index file of its own.
// Recent undo (every save, for 7 days) stays in the records; a checkpoint is what lets it expire.
//
// git never reads the vault's files. Pompom reads each file itself, under the same rules as its
// safe writes, stores the bytes as git objects directly, and stages object ids. So no setting,
// attribute or filter in a repository can run a program or change what is stored, and a file is
// stored byte for byte. Which files changed is known from Pompom's own record of what the branch
// holds and how each file looked when it was read.

import {
  closeSync,
  constants,
  type Dirent,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { basename, join } from "node:path";
import { type Privacy, stricter } from "../privacy/classify.ts";
import { diagnostic } from "../privacy/diagnostic.ts";
import { pathKey } from "../vault/paths.ts";
import { isPrivateNote } from "../vault/private.ts";
import { readSettings } from "../vault/settings.ts";
import { entryKind, Vault } from "../vault/vault.ts";
import type { DueCheckpoint, GitFile, Records } from "../write/records.ts";
import { sha256 } from "../write/records.ts";
import {
  FORGOTTEN,
  type ForgetTarget,
  NameHoldsText,
  needles,
  type Rewritten,
  rewrite,
} from "./forget.ts";
import {
  EMPTY_TREE,
  Git,
  type GitOptions,
  joinZ,
  RECORDED_COMMITTER,
  splitZ,
  UnsafeConfig,
  ZERO,
} from "./git.ts";
import { blobId, packOf, writeBlob, writeObject, writeWhole } from "./objects.ts";
import { type NowLookup, PRIVACY_LOST_REF, PrivacyRecords } from "./privacy-records.ts";
import { hiddenOrOdd, type Listings, type Snapshot, snapshot } from "./snapshot.ts";

/** Files larger than this keep recent undo only. */
export const MAX_TRACKED = 20 * 1024 * 1024;
/** An editing session ends this long after its last save. */
export const SESSION_IDLE_MS = 5 * 60 * 1000;
/** Recent undo keeps every save this long, once a checkpoint holds what came after. */
export const RECENT_UNDO_MS = 7 * 24 * 60 * 60 * 1000;
/** Rows written to the records in one go, between pauses. */
const CHUNK = 1000;
/** How often, at most, the user's own index is brought in step during a session. */
const PERSON_EVERY_MS = 60 * 1000;
/** Above this many new objects, one pack is written instead of one file each. */
const PACK_FROM = 32;

const BRANCH = "refs/heads/main";
/** Files git leaves while someone is part-way through an operation on the repository. */
const IN_PROGRESS = [
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "BISECT_LOG",
  "rebase-merge",
  "rebase-apply",
];

/** The reason history gives before anything has opened it: not a sign that git is unusable. */
export const NOT_OPENED = "History has not been opened yet.";

export type HistoryState =
  | { state: "off"; reason: string }
  | { state: "ready"; git: string }
  | { state: "stopped"; reason: string };

/** A named mark on the vault's history, which the whole vault can be put back to. */
export interface SavePoint {
  id: string;
  name: string;
  commit: string;
  at: number;
}

/** A forget noted before the branches moved, with only object ids: never the text itself. */
interface PendingForget {
  refs: Array<{ ref: string; old: string; new: string }>;
  tip: string | null;
  person: Record<string, string>;
  old: string[];
}

/** Forgetting, checked and built, ready to apply. */
export interface PreparedForget {
  target: ForgetTarget;
  tip: string | null;
  rewritten: Rewritten;
}

export interface ForgetResult {
  /** Commits rebuilt. */
  commits: number;
  /** Branches and tags moved. */
  refs: number;
  /** Commits or objects that still hold what was forgotten: 0 when it is gone. */
  left: number;
  /** Refs outside branches and tags that still reach it, such as a stash. */
  unreached: string[];
}

export interface Checkpoint {
  commit: string;
  at: number;
  author: string;
  message: string;
}

/** A commit as `walk` reads it: who and when, and what it did to each file. */
export interface WalkedCommit {
  commit: string;
  at: number;
  author: string;
  changes: {
    kind: "add" | "change" | "delete" | "rename";
    path: string;
    from?: string;
    /** The file's blob before and after, when it had one. */
    was?: string;
    now?: string;
  }[];
}

/** `git log -z --raw --format=%x01%H %at %an` read into commits. */
export function parseWalk(out: Buffer): WalkedCommit[] {
  const parts = splitZ(out);
  const commits: WalkedCommit[] = [];
  let current: WalkedCommit | undefined;
  for (let i = 0; i < parts.length; i++) {
    const part = (parts[i] as string).replace(/^\n/, "");
    if (part.startsWith("\x01")) {
      const m = /^([0-9a-f]{40}) (\d+) ?(.*)$/s.exec(part.slice(1));
      if (!m) {
        current = undefined;
        continue;
      }
      current = {
        commit: m[1] as string,
        at: Number(m[2]) * 1000,
        author: m[3] ?? "",
        changes: [],
      };
      commits.push(current);
      continue;
    }
    if (!part.startsWith(":") || !current) continue;
    const fields = part.split(" ");
    const status = fields.at(-1) ?? "";
    const blob = (id: string | undefined) => (id && !/^0+$/.test(id) ? id : undefined);
    const ids = { was: blob(fields[2]), now: blob(fields[3]) };
    const known = Object.fromEntries(Object.entries(ids).filter(([, v]) => v)) as {
      was?: string;
      now?: string;
    };
    const letter = status[0];
    if (letter === "R" || letter === "C") {
      const from = parts[++i] as string;
      const to = parts[++i] as string;
      if (letter === "R") current.changes.push({ kind: "rename", path: to, from, ...known });
      else current.changes.push({ kind: "add", path: to, ...known });
      continue;
    }
    const path = parts[++i] as string;
    if (letter === "A") current.changes.push({ kind: "add", path, ...known });
    else if (letter === "D") current.changes.push({ kind: "delete", path, ...known });
    else current.changes.push({ kind: "change", path, ...known });
  }
  return commits;
}

/** History cannot move forward until the repository is back as Pompom expects. */
export class HistoryStopped extends Error {}

/**
 * Up to this many files are read in one step to decide their author. A larger batch, such as a
 * whole folder copied in by another app, is read with pauses so the user is never held up.
 */
const CAPTURE_AT_ONCE = 2000;

export interface HistoryOptions extends GitOptions {
  /**
   * The tags that make a note private, or null when they cannot be known. Read from the vault's
   * settings when not given.
   */
  privateTags?: () => string[] | null;
  now?: () => number;
  log?: (message: string) => void;
  /**
   * Resolves when the user is not waiting on anything. Long history work waits on it between
   * steps, so it never slows typing or searching.
   */
  quiet?: () => Promise<void>;
  /** Told after each checkpoint is made, so a screen showing history can refresh. */
  onCheckpoint?: (commit: string) => void;
  /**
   * Told when commits were given privacy records late (a record that failed to write at its
   * checkpoint, commits made outside Pompom), so the check for private passages, which waits for a
   * commit's record before judging it, reads them now rather than at the next change.
   */
  onRecorded?: () => void;
}

/** What a checkpoint did with the paths it was given. */
interface Made {
  commit: string | null;
  /** Paths the branch now holds as they are on disk: their earlier versions may expire. */
  held: string[];
  /** Paths history does not keep (a link, too large, in another repository): not retried. */
  kept: string[];
}

type FileSnapshot = Extract<Snapshot, { kind: "file" }>;

/**
 * A save point's name in one form, for storing and showing alike: spaces and line breaks made
 * single spaces, no control characters, at most 200 characters. Empty is refused when `strict`.
 */
export function savepointName(text: string, strict = true): string {
  const name = text
    .replace(/\p{Cc}+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  if (strict && name === "") throw new Error("A save point needs a name.");
  return name;
}

/**
 * A long loop over the vault hands control back every few milliseconds, so the server keeps
 * answering searches while history reads thousands of files.
 */
function breather(quiet?: () => Promise<void>, everyMs = 15): () => Promise<void> {
  let last = performance.now();
  return async () => {
    if (performance.now() - last < everyMs) return;
    await new Promise((r) => setImmediate(r));
    await quiet?.();
    last = performance.now();
  };
}

/** Display names for the authors Pompom records. */
function authorName(author: string): string {
  if (author === "you") return "You";
  if (author === "pompom") return "Pompom";
  if (author === "another app") return "Another app";
  return author;
}

export class VaultHistory {
  readonly git: Git;
  /** Which files were private when each commit saved them, as git notes beside history. */
  readonly privacy: PrivacyRecords;
  /** The last tip known to have a privacy record for every commit up to it. */
  #recordedUpTo: string | undefined;
  readonly #root: string;
  readonly #records: Records;
  /** The vault folder history opened, by identity. */
  readonly #folder: { dev: number; ino: number } | undefined;
  /** The vault folder went: history is off for good. */
  #gone = false;
  /** Pompom is closing: nothing more is read or written, and the vault is as it was. */
  #closing = false;
  readonly #privateTags: () => string[] | null;
  /** The private tags last read without a problem, used while the settings cannot be read. */
  #lastTags: string[] | null = null;
  readonly #now: () => number;
  readonly #log: (message: string) => void;
  readonly #quiet: (() => Promise<void>) | undefined;
  readonly #onCheckpoint: ((commit: string) => void) | undefined;
  readonly #onRecorded: (() => void) | undefined;

  /** A pause-maker for one long loop, giving way to the user between steps. */
  #breather(): () => Promise<void> {
    return breather(this.#quiet);
  }
  #state: HistoryState = { state: "off", reason: NOT_OPENED };
  #version = "";
  #queue: Promise<unknown> = Promise.resolve();
  #lastPrune = 0;
  #lastCompact = 0;
  #compacted = false;
  #toldTooLarge = false;
  /** When the user's index was last brought in step. */
  #personSynced = 0;
  /** The tree of the newest checkpoint Pompom made, so the next one need not ask git for it. */
  #treeOf: { commit: string; tree: string } | undefined;
  #readOk: boolean | undefined;
  /** A checkpoint failed after staging: the own index must be set back to the branch first. */
  #staged = false;
  /** Things worth telling the user, such as files too large to keep in history. */
  readonly notices = new Set<string>();

  constructor(root: string, cacheDir: string, records: Records, o: HistoryOptions = {}) {
    this.#root = root;
    this.#records = records;
    const st = statSync(root, { throwIfNoEntry: false });
    this.#folder = st ? { dev: st.dev, ino: st.ino } : undefined;
    this.git = new Git(root, cacheDir, o);
    this.privacy = new PrivacyRecords(this.git);
    this.#privateTags =
      o.privateTags ??
      (() => {
        try {
          const r = readSettings(new Vault(root));
          const unsure =
            r.hash === null ||
            r.problems.some(
              (p) => p.includes("could not be read as settings") || p.startsWith('"private_tags"'),
            );
          return unsure ? null : r.settings.private_tags;
        } catch {
          return null;
        }
      });
    this.#now = o.now ?? Date.now;
    this.#log = o.log ?? (() => {});
    this.#quiet = o.quiet;
    this.#onCheckpoint = o.onCheckpoint;
    this.#onRecorded = o.onRecorded;
  }

  get state(): HistoryState {
    return this.#state;
  }

  /**
   * Reading history: refs and objects only, so it runs alongside whatever history is writing and
   * never waits behind a long checkpoint.
   */
  #read<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
  }

  /** One git operation at a time in this process; the vault lock keeps other processes out. */
  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(fn, fn);
    this.#queue = run.catch(() => {});
    return run;
  }

  /**
   * Check git, make the repository if the vault has none, and set Pompom's own index and record to
   * the branch. The caller holds the vault lock. History being off or stopped never stops the vault:
   * recent undo carries on.
   */
  open(): Promise<HistoryState> {
    return this.#serial(async () => {
      const v = await this.git.version();
      if (!v.ok) {
        this.#state = { state: "off", reason: v.reason };
        return this.#state;
      }
      try {
        if (!this.git.exists) {
          await this.git.run(["init", "--quiet", "--template=", "--initial-branch=main"]);
          this.#records.setMeta("git-head", "");
        }
        const format = await this.git.objectFormat();
        if (format !== "sha1") {
          this.#state = {
            state: "off",
            reason: `The vault's history uses ${format} objects, which Pompom does not write.`,
          };
          return this.#state;
        }
        // Only Pompom uses its own index file, and only while holding the vault lock, which the
        // caller holds: a lock left beside it is from a Pompom that stopped.
        rmSync(`${this.git.indexFile}.lock`, { force: true });
        this.#clearOwnPersonLock();
        this.#version = v.version;
        this.#state = { state: "ready", git: v.version };
        // A forget interrupted after moving the branches finishes before anything else.
        await this.#resumeForget();
        await this.#where({ reset: true });
        for (const key of await this.git.watchedConfig())
          this.notices.add(`The vault's git settings include ${key}, which Pompom does not use.`);
      } catch (error) {
        this.#stop(error);
      }
      return this.#state;
    });
  }

  /** A lock on the user's index that Pompom made and a crash left: it is still the same file. */
  #clearOwnPersonLock(): void {
    const ino = this.#records.meta("person-lock");
    if (!ino) return;
    const lock = join(this.git.gitDir, "index.lock");
    const st = lstatSync(lock, { throwIfNoEntry: false });
    if (st?.isFile() && String(st.ino) === ino) unlinkSync(lock);
    this.#records.setMeta("person-lock", null);
  }

  /** Which of these paths the last checkpoint holds as executable, read byte for byte. */
  async #executables(tip: string | null, paths: string[]): Promise<Set<string>> {
    const found = new Set<string>();
    if (tip === null) return found;
    // In groups whose command line stays well under Windows' limit of 32,767 characters.
    for (const group of byLength(paths, COMMAND_LINE_ROOM)) {
      const { out } = await this.git.run([
        "--literal-pathspecs",
        "ls-tree",
        "-z",
        tip,
        "--",
        ...group,
      ]);
      for (const entry of splitZ(out)) {
        const tab = entry.indexOf("\t");
        if (tab > 0 && entry.startsWith("100755 ")) found.add(entry.slice(tab + 1));
      }
    }
    return found;
  }

  /**
   * Nothing more is read or written: whatever git still runs for a page that has gone ends before
   * this does, so none outlives Pompom. What is due is checkpointed first, by `flushDue`.
   *
   * Work of several steps that a page asked for just before, such as a save point, queues each step
   * as the one before it ends: it is let finish whole, never cut between two (Claude review, 12
   * December 2026). Nothing new is asked by then; the rounds are limited all the same.
   */
  async close(): Promise<void> {
    for (let round = 0; round < 20; round++) {
      const last = this.#queue;
      await last;
      // What went on from that step queues its next one now.
      await new Promise((r) => setImmediate(r));
      if (last === this.#queue) break;
    }
    this.#closing = true;
    this.#gone = true;
    await this.git.close();
  }

  /** Switch history off for good: the vault folder went, so nothing more is committed to it. */
  switchOff(reason: string): void {
    this.#gone = true;
    this.#state = { state: "off", reason };
  }

  /**
   * The vault folder is still the one history opened. Checked before each commit and before the
   * branch moves: a folder removed or made again at the same path is never written to.
   */
  #checkFolder(): void {
    if (this.#closing) throw new HistoryStopped("Pompom is closing.");
    if (this.#gone) throw new HistoryStopped("The vault folder was removed or replaced.");
    if (!this.#folder) return;
    const st = statSync(this.#root, { throwIfNoEntry: false });
    if (st && st.dev === this.#folder.dev && st.ino === this.#folder.ino) return;
    this.switchOff("The vault folder was removed or replaced.");
    throw new HistoryStopped("The vault folder was removed or replaced.");
  }

  #stop(error: unknown): void {
    if (this.#gone) return;
    // Fixed text and the error's kind only: the reason is logged, and git's own message can name a
    // private file.
    const reason =
      error instanceof UnsafeConfig ? error.message : `An error stopped it (${diagnostic(error)}).`;
    this.#state = { state: "stopped", reason };
    this.#log(`History stopped: ${reason}`);
  }

  async #tip(): Promise<string | null> {
    return (
      (await this.git.text(["rev-parse", "-q", "--verify", `${BRANCH}^{commit}`], { ok: [1] })) ||
      null
    );
  }

  /**
   * The commit Pompom builds on next, or null before the first. Pompom builds on its own last
   * checkpoint, or on commits someone added after it; anything else stops history until the
   * repository is back as expected. Adopting a commit sets the own index to it, and marks the
   * files it changed to be read again.
   */
  async #where(o: { reset?: boolean } = {}): Promise<string | null> {
    for (const name of IN_PROGRESS)
      if (existsSync(join(this.git.gitDir, name)))
        throw new HistoryStopped(
          "Someone is part-way through a git operation in the vault. History waits until it is finished.",
        );
    const head = await this.git.text(["symbolic-ref", "-q", "HEAD"], { ok: [1] });
    if (head !== BRANCH)
      throw new HistoryStopped(
        `The vault's history is on ${head ? head.replace("refs/heads/", "branch ") : "no branch"}, not main. History waits until main is checked out again.`,
      );
    const tip = await this.#tip();
    const mine = this.#records.meta("git-head");
    let adopt = o.reset === true || mine === undefined || this.#staged;
    let since: string | null = mine ? mine : null;
    if (mine !== undefined && mine !== (tip ?? "")) {
      if (tip === null)
        throw new HistoryStopped("The main branch of the vault's history was removed.");
      if (mine !== "") {
        const { code } = await this.git.run(["merge-base", "--is-ancestor", mine, tip], {
          ok: [1],
        });
        if (code !== 0)
          throw new HistoryStopped(
            "The vault's history was rewritten outside Pompom. History waits until it is put back.",
          );
      }
      adopt = true; // commits someone added after Pompom's: build on them
      // A person who committed did so from their own index, which then matches their commit.
      if (this.#records.meta("person-tip") === mine) this.#records.setMeta("person-tip", tip);
    } else since = tip;
    if (!adopt) return tip;
    if (tip) await this.git.run(["read-tree", tip]);
    else await this.git.run(["read-tree", "--empty"]);
    await this.#syncRecord(mine === undefined ? null : since, tip);
    this.#records.setMeta("git-head", tip ?? "");
    if (this.#records.meta("person-tip") === undefined)
      this.#records.setMeta("person-tip", tip ?? "");
    this.#staged = false;
    return tip;
  }

  /**
   * Bring Pompom's record of what the branch holds in line with `tip`. With no record, or none to
   * compare from, every file in the branch is listed to be read again; otherwise only the files
   * changed between `since` and `tip`.
   */
  async #syncRecord(since: string | null, tip: string | null): Promise<void> {
    const known = this.#records.gitFiles();
    if (tip === null) {
      if (known.size) this.#records.setGitFiles([], [...known.keys()]);
      return;
    }
    let changed: string[] | undefined;
    if (known.size > 0 && since !== null) {
      if (since === tip) return;
      changed = splitZ(
        (await this.git.run(["diff-tree", "-r", "-z", "--no-renames", "--name-only", since, tip]))
          .out,
      );
      if (changed.length === 0) return;
    }
    const listed = await this.#lsTree(tip, changed);
    const set: GitFile[] = [...listed].map(([path, e]) => ({
      path,
      key: pathKey(path),
      blob: e.id,
      size: -1,
      ctime: -1,
      ino: -1,
    }));
    const drop = (changed ?? [...known.keys()]).filter((p) => !listed.has(p));
    this.#records.setGitFiles(set, drop);
  }

  /** Files in a commit, with their mode and blob id; only `paths` when given. */
  async #lsTree(
    commit: string,
    paths?: string[],
  ): Promise<Map<string, { mode: string; id: string }>> {
    const out = new Map<string, { mode: string; id: string }>();
    if (paths && paths.length === 0) return out;
    const { out: raw } = await this.git.run([
      "ls-tree",
      "-r",
      "-z",
      "--full-tree",
      commit,
      ...(paths ? ["--", ...paths.map((p) => `:(literal)${p}`)] : []),
    ]);
    for (const line of splitZ(raw)) {
      const tab = line.indexOf("\t");
      const [mode, type, id] = line.slice(0, tab).split(" ");
      if (type === "blob" && mode && id) out.set(line.slice(tab + 1), { mode, id });
    }
    return out;
  }

  /** Store these blobs: one file each when few, one pack that git checks when many. */
  async #store(blobs: Uint8Array[]): Promise<void> {
    if (blobs.length <= PACK_FROM) {
      for (const b of blobs) writeBlob(this.git.gitDir, b);
      return;
    }
    const { pack } = await packOf(blobs, this.#breather());
    // Checked again after the pauses of building the pack, right before git stores it.
    this.#checkFolder();
    await this.git.run(["index-pack", "--stdin"], { input: pack });
  }

  /**
   * Make one checkpoint of these paths as they are on disk now, by `author`. Moves the branch only
   * if it is still where Pompom left it.
   */
  async #commit(
    paths: string[],
    /** `plain`: the message names no file, so it stands even when a private note is included. */
    o: {
      author: string;
      message?: string;
      plain?: boolean;
      /** What to commit for these paths instead of the disk: bytes, or null for removed. */
      contents?: Map<string, Buffer | null>;
      /** The files as read at the moment their author was decided, used instead of reading again. */
      captured?: Map<string, Snapshot>;
      /** Moves the change made, from and to: lineage for the privacy record. */
      moves?: [string, string][];
      /** Lines after the message, such as the trash's marker; never holding a note's words. */
      trailers?: string[];
      /** How private each of these files was when it was saved, recorded in place of its session's. */
      privacy?: Map<string, Privacy>;
      /** The change and step this commit is, recorded before the branch moves (trash plan 4.12). */
      step?: { change: number; step: string };
      /**
       * The version the branch must hold at a path for it to be included (null: no file): a path
       * committed elsewhere since it was decided on is left as the branch has it.
       */
      expect?: Map<string, string | null>;
      /** Filled with the paths `expect` left out. */
      moved?: Set<string>;
    },
  ): Promise<Made> {
    this.#checkFolder();
    const tip = await this.#where();
    const now = this.#now();
    if (o.expect?.size) {
      const held = this.#records.gitFilesFor([...o.expect.keys()]);
      const moved = new Set(
        [...o.expect].filter(([p, blob]) => (held.get(p)?.blob ?? null) !== blob).map(([p]) => p),
      );
      if (moved.size) paths = paths.filter((p) => !moved.has(p));
      for (const p of moved) o.moved?.add(p);
    }
    const files = new Map<string, FileSnapshot>();
    const gone = new Set<string>();
    const kept: string[] = [];
    const listings: Listings = new Map();
    const breathe = this.#breather();
    for (const path of new Set(paths)) {
      await breathe();
      if (hiddenOrOdd(path)) continue;
      const given = o.contents?.get(path);
      if (given === null) {
        gone.add(path);
        continue;
      }
      if (given) {
        // Not the disk's: recorded so the file is read again at the next comparison.
        files.set(path, {
          kind: "file",
          bytes: given,
          executable: false,
          size: -1,
          ctime: 0,
          ino: 0,
        });
        continue;
      }
      const s = o.captured?.get(path) ?? snapshot(this.#root, path, MAX_TRACKED, listings);
      if (s.kind === "file") files.set(path, s);
      else if (s.kind === "gone") gone.add(path);
      else {
        if (s.reason) this.notices.add(s.reason);
        if (s.kept === false) kept.push(path);
      }
    }
    // A change of case or Unicode form alone: the old spelling, which the disk no longer has, goes.
    for (const path of files.keys()) {
      await breathe();
      for (const other of this.#records.gitFilesByKey(pathKey(path)))
        if (other.path !== path && !files.has(other.path)) gone.add(other.path);
    }
    // What the branch holds for just these paths, not the whole record.
    const known = new Map<string, GitFile>();
    const wanted = [...files.keys(), ...gone];
    for (let i = 0; i < wanted.length; i += 500) {
      await breathe();
      for (const [p, f] of this.#records.gitFilesFor(wanted.slice(i, i + 500))) known.set(p, f);
    }
    const ids = new Map<string, string>();
    const fresh: Uint8Array[] = [];
    for (const [path, s] of files) {
      await breathe();
      const id = blobId(s.bytes);
      ids.set(path, id);
      if (known.get(path)?.blob !== id) fresh.push(s.bytes);
    }
    this.#staged = true;
    this.#checkFolder();
    await this.#store(fresh);
    // Where the system keeps no executable bit (Windows), a file keeps the mode history has.
    const keep = [...files].filter(([, s]) => s.kind === "file" && s.executable === null);
    const executables = keep.length
      ? await this.#executables(
          tip,
          keep.map(([p]) => p),
        )
      : new Set();
    const mode = (path: string, s: { executable: boolean | null }) =>
      (s.executable ?? executables.has(path)) ? "100755" : "100644";
    const info = [
      ...[...files].map(([path, s]) => `${mode(path, s)} ${ids.get(path)}\t${path}\0`),
      ...[...gone].map((path) => `0 ${ZERO}\t${path}\0`),
    ].join("");
    if (info) await this.git.run(["update-index", "-z", "--index-info"], { input: info });
    const tree = await this.git.text(["write-tree"]);
    const before = !tip
      ? EMPTY_TREE
      : this.#treeOf?.commit === tip
        ? this.#treeOf.tree
        : await this.git.text(["rev-parse", `${tip}^{tree}`]);
    let commit: string | null = null;
    if (tree !== before) {
      const message = o.plain
        ? (o.message as string)
        : await this.#describe(before, tree, files, known, o.message, o.privacy);
      const trailers = o.trailers?.length ? `\n\n${o.trailers.join("\n")}` : "";
      this.#checkFolder();
      commit = await this.git.text(["commit-tree", tree, ...(tip ? ["-p", tip] : []), "-F", "-"], {
        input: `${message}${trailers}\n`,
        identity: { author: authorName(o.author), at: now },
      });
      // How private each file was when saved, kept before the branch moves, until the commit's
      // privacy record is written: a failure or a crash between cannot lose it. The empty path
      // marks that Pompom made this commit, even when nothing was due.
      const saved = new Map<string, Privacy>([["", "public"]]);
      for (const d of this.#records.due())
        if (
          files.has(d.path) &&
          (d.privacy === "public" || d.privacy === "private" || d.privacy === "unknown")
        )
          saved.set(d.path, d.privacy);
      // The stricter of the two: a session only grows more private, and erring private is safe.
      for (const [path, privacy] of o.privacy ?? [])
        if (files.has(path)) saved.set(path, stricter(saved.get(path) ?? privacy, privacy));
      this.#records.setPrivacyPending(commit, saved);
      if (o.step) this.#records.setChangeStep(o.step.change, o.step.step, commit);
      this.#checkFolder();
      await this.git.run(["update-ref", "-m", "pompom: checkpoint", BRANCH, commit, tip ?? ZERO]);
      // Its privacy record, at once. If this fails, or the process stops before it, the commit
      // has no record and counts as unknown until the next fill gives it one.
      try {
        await this.privacy.recordNow(commit, o.moves, this.#records.privacyPending(commit));
        this.#records.clearPrivacyPending([commit]);

        if (this.#recordedUpTo === (tip ?? undefined)) this.#recordedUpTo = commit;
      } catch {
        // Filled in later.
      }
    }
    // What was read is what the branch now holds, recorded with its new tip in one step. A crash
    // between moving the branch and this is found at the next start: the branch is then ahead of
    // the record, and the files it changed are read again. A file changed within the last two
    // seconds may change again without its time moving, so it is read again next time too.
    const rows = [...files].map(([path, s]) => ({
      path,
      key: pathKey(path),
      blob: ids.get(path) as string,
      size: Date.now() - s.ctime < 2000 ? -1 : s.size,
      ctime: s.ctime,
      ino: s.ino,
    }));
    // In chunks, so a large checkpoint never holds the server up; the new tip is recorded with
    // the last one. A crash between chunks leaves the record behind the branch, and the files the
    // branch changed are read again at the next start.
    const drops = [...gone];
    for (let i = 0; i < Math.max(rows.length, drops.length); i += CHUNK) {
      await breathe();
      const last = i + CHUNK >= Math.max(rows.length, drops.length);
      this.#records.recordCheckpoint(
        last ? commit : null,
        rows.slice(i, i + CHUNK),
        drops.slice(i, i + CHUNK),
      );
    }
    if (rows.length === 0 && drops.length === 0) this.#records.recordCheckpoint(commit, [], []);
    this.#staged = false;
    if (commit) {
      this.#treeOf = { commit, tree };
      try {
        this.#onCheckpoint?.(commit);
      } catch {
        // A listener's trouble is never history's.
      }
      // The user's own index is rewritten whole each time, which costs more as the vault grows,
      // so it follows at most once a minute; it always catches up from where it was last in step.
      if (this.#now() - this.#personSynced >= PERSON_EVERY_MS) {
        this.#personSynced = this.#now();
        await this.#keepPersonInStep(tip, commit, [
          ...[...files].map(([path, s]): [string, string] => [
            path,
            `${mode(path, s)} ${ids.get(path)}\t${path}\0`,
          ]),
          ...[...gone].map((path): [string, string] => [path, `0 ${ZERO}\t${path}\0`]),
        ]);
      }
    }
    return { commit, held: [...files.keys(), ...gone], kept };
  }

  /**
   * The checkpoint's description, in plain words and without a model. A checkpoint that touches a
   * private note, as it was or as it is, says only that, so it never names or quotes one.
   */
  async #describe(
    before: string,
    after: string,
    files: Map<string, FileSnapshot>,
    known: Map<string, GitFile>,
    given?: string,
    /** How private files were recorded as, when saved: a file recorded private is never named. */
    recorded?: Map<string, Privacy>,
  ): Promise<string> {
    const { out } = await this.git.run([
      "diff-tree",
      "-r",
      "-z",
      "--no-renames",
      "--name-status",
      before,
      after,
    ]);
    const parts = splitZ(out);
    const changed: Array<{ status: string; path: string }> = [];
    for (let i = 0; i + 1 < parts.length; i += 2)
      changed.push({ status: parts[i] as string, path: parts[i + 1] as string });
    const tags = this.#privateTags() ?? this.#lastTags;
    if (tags) this.#lastTags = tags;
    const earlier = await this.#blobs(
      changed.filter((c) => c.status !== "A").map((c) => known.get(c.path)?.blob ?? ""),
    );
    const hidden = changed.filter((c) => {
      const now = files.get(c.path)?.bytes ?? null;
      const was = earlier.get(known.get(c.path)?.blob ?? "") ?? null;
      // Unknown private tags, or a note whose earlier text cannot be read: counted as private, as
      // a description can always say less.
      if (tags === null && /\.md$/i.test(c.path)) return true;
      if (recorded?.get(c.path) === "private") return true;
      if (c.status !== "A" && was === null && /\.md$/i.test(c.path)) return true;
      return isPrivateNote(c.path, now, tags ?? []) || isPrivateNote(c.path, was, tags ?? []);
    }).length;
    if (hidden > 0)
      return hidden === 1 && changed.length === 1
        ? "A private note changed"
        : "Private notes changed";
    if (given) return given;
    const title = (p: string) => p.slice(p.lastIndexOf("/") + 1).replace(/\.md$/i, "");
    const list = (names: string[]) =>
      names.length === 1
        ? names[0]
        : names.length <= 3
          ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
          : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
    const groups: Array<[string, string]> = [
      ["M", "edited"],
      ["A", "added"],
      ["D", "deleted"],
    ];
    const line = groups
      .map(([status, verb]) => {
        const names = changed.filter((c) => c.status === status).map((c) => title(c.path));
        return names.length ? `${verb} ${list(names)}` : "";
      })
      .filter(Boolean)
      .join("; ");
    return line ? line.charAt(0).toUpperCase() + line.slice(1) : "Changed files";
  }

  /** The bytes of these blobs, read in one go; unknown ids are left out. */
  async #blobs(ids: string[]): Promise<Map<string, Buffer>> {
    const out = new Map<string, Buffer>();
    for (const [id, o] of await this.#objects(ids)) if (o.type === "blob") out.set(id, o.bytes);
    return out;
  }

  /** Objects of any type, read in one go; unknown ids are left out. */
  async #objects(ids: string[]): Promise<Map<string, { type: string; bytes: Buffer }>> {
    const wanted = [...new Set(ids.filter((id) => /^[0-9a-f]{40}$/.test(id)))];
    const out = new Map<string, { type: string; bytes: Buffer }>();
    if (wanted.length === 0) return out;
    const { out: raw } = await this.git.run(["cat-file", "--batch"], {
      input: wanted.map((id) => `${id}\n`).join(""),
    });
    let at = 0;
    while (at < raw.length) {
      const nl = raw.indexOf(0x0a, at);
      if (nl < 0) break;
      const [id, type, size] = raw.subarray(at, nl).toString("utf8").split(" ");
      if (type === "missing" || size === undefined) {
        at = nl + 1;
        continue;
      }
      const n = Number(size);
      if (id && type) out.set(id, { type, bytes: raw.subarray(nl + 1, nl + 1 + n) });
      at = nl + 1 + n + 1;
    }
    return out;
  }

  /**
   * The user's own index (`.git/index`), for their own git use, follows each checkpoint, so their
   * `git status` shows what changed since, not Pompom's checkpoints undone. Done under git's own
   * lock on that index, taken exclusively, on a copy that replaces it whole. Only files changed
   * since the user's index was last in step are touched, and none the user has staged. If their
   * git is busy, the next checkpoint catches up from the same place.
   */
  async #keepPersonInStep(
    parent: string | null,
    commit: string,
    /** What this checkpoint staged, path and index line, when known. */
    staging?: Array<[string, string]>,
  ): Promise<void> {
    this.#checkFolder();
    const index = join(this.git.gitDir, "index");
    const lock = `${index}.lock`;
    const from = this.#records.meta("person-tip") || null;
    let fd: number;
    try {
      fd = openSync(lock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o644);
    } catch {
      return; // the user's git holds it
    }
    // Noted, so a lock left by a crash here is recognised as Pompom's own at the next start.
    this.#records.setMeta("person-lock", String(fstatSync(fd).ino));
    const temp = `${this.git.indexFile}.person`;
    const theirs = { index: temp, settings: ["core.splitIndex=false"] };
    let done = false;
    try {
      rmSync(temp, { force: true });
      if (existsSync(index)) {
        writeFlushed(temp, readFileSync(index));
        // Staged by the user: their index differs both from where it was last in step and from
        // the branch before this checkpoint, so it is neither a stale entry nor their own commit.
        const differs = async (rev: string) =>
          new Set(
            splitZ(
              (
                await this.git.run(
                  ["diff-index", "--cached", "--name-only", "-z", "--no-renames", rev],
                  theirs,
                )
              ).out,
            ),
          );
        const sinceStep = from ? await differs(from) : new Set<string>();
        const sinceParent = parent && parent !== from ? await differs(parent) : sinceStep;
        const staged = [...sinceStep].filter((p) => sinceParent.has(p));
        // A file and a folder of the same name replace each other in an index, so anything above
        // or below a staged path is left alone too.
        const touches = (p: string) =>
          staged.some((s) => s === p || s.startsWith(`${p}/`) || p.startsWith(`${s}/`));
        // When the user's index was in step with this checkpoint's parent, what changed is
        // exactly what the checkpoint staged; otherwise it is read from the branch.
        let entries: Array<[string, string]>;
        if (staging && from !== null && from === parent) entries = staging;
        else {
          const changed = splitZ(
            (
              await this.git.run([
                "diff-tree",
                "-r",
                "-z",
                "--no-renames",
                "--name-only",
                from ?? EMPTY_TREE,
                commit,
              ])
            ).out,
          );
          const now = await this.#lsTree(commit, changed);
          entries = changed.map((p) => {
            const e = now.get(p);
            return [p, e ? `${e.mode} ${e.id}\t${p}\0` : `0 ${ZERO}\t${p}\0`];
          });
        }
        const info = entries
          .filter(([p]) => !touches(p))
          .map(([, line]) => line)
          .join("");
        if (info)
          await this.git.run(["update-index", "-z", "--index-info"], { ...theirs, input: info });
      } else if (from === null) {
        await this.git.run(["read-tree", commit], theirs);
      } else {
        return; // the user removed their index: theirs to make again
      }
      writeWhole(fd, readFileSync(temp));
      fsyncSync(fd);
      closeSync(fd);
      fd = -1;
      renameSync(lock, index);
      done = true;
      this.#records.setMeta("person-tip", commit);
      this.#records.setMeta("person-lock", null);
    } catch (error) {
      this.#log(`The person's git index was not updated: ${diagnostic(error)}`);
    } finally {
      if (fd >= 0) closeSync(fd);
      if (!done) {
        try {
          unlinkSync(lock); // the lock Pompom made above, never another
          this.#records.setMeta("person-lock", null);
        } catch {
          // already gone
        }
      }
      rmSync(temp, { force: true });
    }
  }

  /** The user's index brought in step if it is behind: now, or once its minute has passed. */
  async #personCatchUp(now: boolean): Promise<void> {
    if (!now && this.#now() - this.#personSynced < PERSON_EVERY_MS) return;
    const tip = await this.#tip();
    if (!tip || this.#records.meta("person-tip") === tip) return;
    this.#personSynced = this.#now();
    await this.#keepPersonInStep(tip, tip);
  }

  /** Run `fn` if history is ready; any failure stops history and is logged, never thrown. */
  async #guard<T>(fn: () => Promise<T>): Promise<T | undefined> {
    if (this.#state.state === "off" || this.#gone) return undefined;
    try {
      const r = await fn();
      if (this.#state.state === "stopped") this.#state = { state: "ready", git: this.#version };
      return r;
    } catch (error) {
      this.#stop(error);
      return undefined;
    }
  }

  /** Make a checkpoint, then clear what it settled from due and let earlier versions expire. */
  async #checkpoint(
    paths: string[],
    o: {
      author: string;
      message?: string;
      plain?: boolean;
      contents?: Map<string, Buffer | null>;
      captured?: Map<string, Snapshot>;
      /** Settle due entries only up to this sequence; later saves stay due. */
      upto?: number;
      /** Moves the change made, from and to: lineage for the privacy record. */
      moves?: [string, string][];
      trailers?: string[];
      privacy?: Map<string, Privacy>;
      step?: { change: number; step: string };
      expect?: Map<string, string | null>;
      moved?: Set<string>;
    },
  ): Promise<Made & { settled: string[] }> {
    const marks = this.#records.marks();
    const seq = o.upto ?? this.#records.seqNow();
    const made = await this.#commit(paths, o);
    const settled = [...made.held, ...made.kept];
    const breathe = this.#breather();
    for (let i = 0; i < settled.length; i += CHUNK) {
      await breathe();
      this.#records.clearDue(settled.slice(i, i + CHUNK), seq);
      this.#records.markCheckpointed(settled.slice(i, i + CHUNK), marks);
    }
    return { ...made, settled };
  }

  /** Commit these paths now as one checkpoint, such as after restoring a version. */
  checkpoint(
    paths: string[],
    o: {
      author: string;
      message?: string;
      /** The bytes to commit for these paths instead of the disk, as a write left them. */
      contents?: Map<string, Buffer | null>;
    },
  ): Promise<string | null> {
    // Changes made after this was asked for are newer than what it commits.
    const asked = this.#records.highestChangeId();
    return this.#serial(
      async () =>
        (await this.#guard(async () => {
          // Finished changes first, so a write's checkpoint never lands ahead of a change made
          // before it, such as a trash whose versions are still to be committed.
          await this.#flushChanges();
          // A path a later change touched (taken to the trash meanwhile, say) is history's from
          // that change: committing what this was given for it would bring the old version back.
          const later = this.#records.pathsChangedAfter(asked);
          const keep = paths.filter((p) => !later.has(p));
          if (keep.length === 0) return null;
          const contents = o.contents
            ? new Map([...o.contents].filter(([p]) => !later.has(p)))
            : undefined;
          return (await this.#checkpoint(keep, { ...o, ...(contents ? { contents } : {}) })).commit;
        })) ?? null,
    );
  }

  /**
   * Commit what is due: editing sessions idle for `idleMs` or longer (all of them when omitted), or
   * only `paths`. One checkpoint per author. A file no longer as Pompom left it was changed by
   * another app since: Pompom's own save goes in first, then that app's version, named so.
   * `compact` lets an older records file have its one rewrite when nothing is being edited.
   */
  flushDue(o: { idleMs?: number; paths?: string[]; compact?: boolean } = {}): Promise<void> {
    return this.#serial(async () => {
      await this.#guard(async () => {
        const since = await this.#flushChanges();
        const now = this.#now();
        // Only what was due when this began is settled: a save Pompom makes while these commits
        // run stays due for its own session, and is never taken for another app's.
        const upto = this.#records.seqNow();
        const due = this.#records
          .due()
          .filter(
            (d) =>
              (o.paths === undefined || o.paths.includes(d.path)) &&
              (o.idleMs === undefined || now - d.last_at >= o.idleMs),
          );
        await this.#commitDue(due, upto, false, since);
        this.#settleUnheld(upto);
        await this.#personCatchUp(o.idleMs === undefined);
        this.#prune();
        if (o.compact) this.#compact();
      });
    });
  }

  /**
   * Every finished change across several files becomes its own checkpoint, named by its reason and
   * holding exactly what the change left, from its own record: never a later save, and never
   * another app's edit made since. Those follow as checkpoints of their own.
   */
  async #flushChanges(): Promise<number> {
    const marks = this.#records.marks();
    const waiting = this.#records.changesNotCheckpointed(marks.change);
    // The record of what the branch holds, up to date first: a second Mac's commit is seen.
    if (waiting.length) await this.#where();
    for (const first of waiting) {
      const done = this.#records.changeSteps(first.id);
      // Whether a step recorded before a stop or a crash is already in the branch.
      const made = async (label: string) => {
        const commit = done.get(label);
        if (!commit) return false;
        const tip = await this.#tip();
        if (!tip) return false;
        if (commit === tip) return true;
        // 128: git no longer has that commit, so it is not in the branch.
        const { code } = await this.git.run(["merge-base", "--is-ancestor", commit, tip], {
          ok: [1, 128],
        });
        return code === 0;
      };
      // Files the change took to the trash: the versions they held go in first, under their own
      // authors and privacy, so the commit after removes exactly those (trash plan 4.12).
      const left = new Set<string>();
      const expect = new Map<string, string | null>();
      // The change's own commit already in the branch (a crash before it was marked): what went
      // before it is in too, including a version skipped because history held it then.
      const ownMade = (await made("own:done")) || (await made("own:reversed"));
      for (const group of ownMade ? [] : await this.#departed(first.id, left, expect)) {
        if (await made(group.label)) continue;
        await this.#checkpoint([...group.contents.keys()], {
          author: group.author,
          ...(group.reason ? { message: group.reason } : {}),
          contents: group.contents,
          privacy: group.privacy,
          step: { change: first.id, step: group.label },
          upto: 0,
        });
      }
      // The change as it stands now: an Undo may have landed while those were committed.
      const state = this.#records.changeState(first.id) ?? "done";
      const change =
        this.#records.changesNotCheckpointed(first.id).find((c) => c.id === first.id) ?? first;
      const own = `own:${state}`;
      const contents = new Map<string, Buffer | null>();
      for (const [path, hash] of this.#records.changeResult(change.id)) {
        try {
          contents.set(path, hash === null ? null : this.#records.blob(hash));
        } catch {
          // Not kept: what the file holds now stands for it.
        }
      }
      // A path history committed since the file went (a second Mac) is left as the branch has it.
      for (const path of left) contents.delete(path);
      const moves = this.#records.changeMoves(change.id);
      if (!(await made(own)))
        // Due entries are left to their sessions: later saves and other apps' edits follow.
        await this.#checkpoint(
          change.paths.filter((p) => !left.has(p)),
          {
            step: { change: change.id, step: own },
            author: change.author,
            message: change.reason,
            contents,
            // Moves between ordinary paths, kept with the privacy record as lineage. A move into
            // the trash is not lineage: the trash keeps its own private mark.
            moves: moves.filter(([a, b]) => !a.startsWith(".") && !b.startsWith(".")),
            // A change that moved files into the trash names the deletion, so emptying the trash
            // and Older and elsewhere can find the commit that removed them (trash plan 4.7, 4.8).
            trailers: trashMarkers(moves),
            // Each file that went is removed only while the branch holds the version that went:
            // a commit made elsewhere since then is left as it is.
            expect,
            moved: left,
            upto: 0,
          },
        );
      this.#records.markChangeCheckpointed(change.id, state);
    }
    return marks.change;
  }

  /**
   * The commits that go before a change's own for the files it took to the trash, in a fixed
   * order whatever the branch holds now, so a step recorded before a crash keeps its number: first
   * Pompom's saves another app overwrote, then the versions that went, each grouped by author.
   * Each version comes from what the change stored, never from the disk, and one over history's
   * size limit is never committed. A path the branch now holds at a version none of these is
   * (committed since, from a second Mac) goes into `left`: its versions still go in, so history
   * holds every one, and then the version committed elsewhere is put back as it was, so the branch
   * ends as that commit left it and the change's own commit does not touch it.
   */
  async #departed(
    changeId: number,
    left: Set<string>,
    /** Filled with the version the branch holds at each path once these are committed. */
    expect: Map<string, string | null>,
  ): Promise<
    Array<{
      label: string;
      author: string;
      reason: string;
      contents: Map<string, Buffer | null>;
      privacy: Map<string, Privacy>;
    }>
  > {
    const departures = this.#records.departures(changeId);
    if (departures.length === 0) return [];
    const before = this.#records.changeBefore(changeId);
    const now = this.#records.gitFilesFor(departures.map((d) => d.path));
    type Group = {
      label: string;
      author: string;
      reasons: Set<string>;
      contents: Map<string, Buffer | null>;
      privacy: Map<string, Privacy>;
    };
    const over = new Map<string, Group>();
    const went = new Map<string, Group>();
    const add = (
      groups: Map<string, Group>,
      kind: string,
      author: string,
      reason: string,
      path: string,
      bytes: Buffer,
      privacy: Privacy,
    ) => {
      const g = groups.get(author) ?? {
        label: `${kind}:${author}`,
        author,
        reasons: new Set<string>(),
        contents: new Map(),
        privacy: new Map(),
      };
      g.contents.set(path, bytes);
      g.privacy.set(path, privacy);
      g.reasons.add(reason);
      groups.set(author, g);
    };
    let large = false;
    let lost = false;
    const kept = (hash: string | null | undefined): Buffer | null => {
      if (!hash) return null;
      try {
        const b = this.#records.blob(hash);
        if (b.length <= MAX_TRACKED) return b;
        large = true;
        return null;
      } catch {
        lost = true;
        return null;
      }
    };
    // What earlier changes of Pompom's, still being committed, leave at these paths.
    const earlierAll = this.#records.resultsBefore(
      changeId,
      departures.map((d) => d.path),
    );
    const elsewhere = new Map<string, string | null>();
    for (const d of departures) {
      const bytes = kept(before.get(d.path));
      const overBytes = kept(d.over?.hash);
      const held = now.get(d.path)?.blob ?? null;
      const wentId = bytes ? blobId(bytes) : null;
      const overId = overBytes ? blobId(overBytes) : null;
      // What history may hold here without anyone else having committed: what it held when the
      // file went, what an earlier change of Pompom's still being committed leaves there, or one
      // of the versions below. No file at the path matches only a file that was never there.
      const known: Array<string | null> = [d.gitBlob ?? null];
      if (wentId) known.push(wentId);
      if (overId) known.push(overId);
      const earlier = earlierAll.get(d.path);
      if (earlierAll.has(d.path)) {
        if (earlier === null || earlier === undefined) known.push(null);
        else
          try {
            known.push(blobId(this.#records.blob(earlier)));
          } catch {
            // Not kept: that change's version cannot be told apart.
          }
      }
      // A version found committed elsewhere, stored when found, stands only while the branch
      // holds one of this change's own versions (they went in over it); otherwise what the branch
      // holds now decides again, so a newer commit there is never put back over.
      const ours = held !== null && (held === wentId || held === overId);
      if (d.elsewhere !== undefined && ours) elsewhere.set(d.path, d.elsewhere || null);
      else if (!known.includes(held)) elsewhere.set(d.path, held);
      else expect.set(d.path, wentId ?? overId ?? held);
      // Already what history holds, with nothing of Pompom's overwritten: nothing to add.
      if (!overBytes && wentId === held) continue;
      if (d.over && overBytes)
        add(over, "over", d.over.author, d.over.reason, d.path, overBytes, d.over.privacy);
      if (bytes)
        add(
          went,
          "went",
          d.author,
          d.author === "another app" ? "" : d.reason,
          d.path,
          bytes,
          d.privacy,
        );
    }
    // The versions committed elsewhere, to put back after these. One git cannot give back is not
    // put back: this change's versions still go in, and its removal after them, so none is lost.
    const back: Group = {
      label: "back",
      author: "pompom",
      reasons: new Set(["Kept the version committed elsewhere"]),
      contents: new Map(),
      privacy: new Map(),
    };
    // Stored before anything is committed: a resume after this change's versions still puts it back.
    if (elsewhere.size) this.#records.setElsewhere(changeId, elsewhere);
    const bytesOf = await this.#blobs([...elsewhere.values()].filter((b): b is string => !!b));
    let unreadable = false;
    for (const [path, blob] of elsewhere) {
      const there = blob === null ? null : bytesOf.get(blob);
      if (there === undefined) {
        unreadable = true;
        const last = [...went.values(), ...over.values()].find((g) => g.contents.has(path));
        const bytes = last?.contents.get(path);
        expect.set(path, bytes ? blobId(bytes) : (now.get(path)?.blob ?? null));
        continue;
      }
      left.add(path);
      back.contents.set(path, there);
    }
    if (unreadable)
      this.#log(
        "A version committed elsewhere could not be read back, so the trash's removal follows it in history.",
      );
    if (lost)
      this.#log("A version that went to the trash was not kept, so history does not hold it.");
    if (large)
      this.#log(
        "A file that went to the trash is over history's size limit, so history does not hold it.",
      );
    // A group's own reason names it only when it is one file's, as a session's checkpoint is.
    return [...over.values(), ...went.values(), ...(back.contents.size ? [back] : [])]
      .filter((g) => g.contents.size > 0)
      .map((g) => ({
        label: g.label,
        author: g.author,
        reason:
          g === back
            ? "Kept the version committed elsewhere"
            : g.contents.size === 1
              ? ([...g.reasons][0] ?? "")
              : "",
        contents: g.contents,
        privacy: g.privacy,
      }));
  }

  /**
   * Read due files and decide, from exactly the bytes read, which are as Pompom's last landed save
   * left them and which another app has changed since; for those, what Pompom left, from the bytes
   * kept when it wrote, so a save is never lost from history because something overwrote it first.
   * A file holding the bytes of a write under way is Pompom's. A session none of whose saves landed
   * has nothing of Pompom's in it. Reads happen with no pause, so the files read are what is
   * committed; Pompom's own saves that landed after `upto` are left for their own sessions.
   */
  #classify(
    due: DueCheckpoint[],
    upto: number,
  ): {
    captured: Map<string, Snapshot>;
    changed: Set<string>;
    later: Set<string>;
    byAuthor: Map<string, Map<string, Buffer | null>>;
  } {
    const seqs = new Map(this.#records.due().map((d) => [d.path, d.seq]));
    const listings: Listings = new Map();
    const captured = new Map<string, Snapshot>();
    const changed = new Set<string>();
    const later = new Set<string>();
    const byAuthor = new Map<string, Map<string, Buffer | null>>();
    for (const d of due) {
      if ((seqs.get(d.path) ?? 0) > upto) {
        later.add(d.path);
        continue;
      }
      if (hiddenOrOdd(d.path)) continue;
      const snap = snapshot(this.#root, d.path, MAX_TRACKED, listings);
      captured.set(d.path, snap);
      const now = snap.kind === "file" ? sha256(snap.bytes) : snap.kind === "gone" ? "" : null;
      if (d.pending && now === d.pending) continue;
      if (d.hash !== null && now === d.hash) continue;
      changed.add(d.path);
      if (d.hash === null) continue;
      let bytes: Buffer | null;
      try {
        bytes = d.hash === "" ? null : this.#records.blob(d.hash);
      } catch {
        continue;
      }
      const m = byAuthor.get(d.author) ?? new Map<string, Buffer | null>();
      m.set(d.path, bytes);
      byAuthor.set(d.author, m);
    }
    return { captured, changed, later, byAuthor };
  }

  /**
   * Commit due files: first Pompom's own saves that another app overwrote, each under its author,
   * then the files exactly as read, each under the author decided from those bytes. Read again
   * after the first commits, so an overwrite meanwhile is caught too; a file still changing after
   * that is left for the next round. In batches, with pauses between, so the user is never held
   * up; each batch is read and decided in one step.
   */
  async #commitDue(
    due: DueCheckpoint[],
    upto: number,
    /** Only files another app changed: Pompom's own saves wait for their sessions to end. */
    onlyChanged = false,
    /**
     * The last change checkpointed before these were read: a file a later change touched (taken
     * to the trash, say) is left alone, since what was read of it may come from after that change
     * and must not go into history ahead of it. The next run, after that change, takes it.
     */
    since?: number,
  ): Promise<Set<string>> {
    const skipped = new Set<string>();
    // How private each session's saves were, as read now: a trash ending the session while these
    // commits wait on git must not take its privacy away from bytes read before it.
    const privacy = new Map<string, Privacy>();
    for (const d of due)
      if (d.privacy === "public" || d.privacy === "private" || d.privacy === "unknown")
        privacy.set(d.path, d.privacy);
    const privacyOf = (paths: Iterable<string>) =>
      new Map([...paths].flatMap((p) => (privacy.has(p) ? [[p, privacy.get(p) as Privacy]] : [])));
    const stale = () => {
      const s = since === undefined ? new Set<string>() : this.#records.pathsChangedAfter(since);
      for (const p of s) skipped.add(p);
      return s;
    };
    // Pompom's own saves that went in, by path and the hash of the save. Only files with a save of
    // Pompom's that landed can need one, so only those are read here.
    const done = new Map<string, string | null>();
    const mine = due.filter((d) => d.hash !== null);
    const byPath = new Map(mine.map((d) => [d.path, d]));
    for (let round = 0; round < 3 && mine.length; round++) {
      let any = false;
      const classified = this.#classify(mine, upto);
      const later = stale();
      for (const [author, contents] of classified.byAuthor) {
        const fresh = new Map(
          [...contents].filter(([p]) => !later.has(p) && done.get(p) !== byPath.get(p)?.hash),
        );
        if (fresh.size === 0) continue;
        any = true;
        await this.#commit([...fresh.keys()], {
          author,
          contents: fresh,
          privacy: privacyOf(fresh.keys()),
        });
        for (const p of fresh.keys()) done.set(p, byPath.get(p)?.hash ?? null);
      }
      if (!any) break;
    }
    const groups = new Map<string, string[]>();
    const captured = new Map<string, Snapshot>();
    const breathe = this.#breather();
    for (let i = 0; i < due.length; i += CAPTURE_AT_ONCE) {
      const batch = due.slice(i, i + CAPTURE_AT_ONCE);
      const c = this.#classify(batch, upto);
      const later = stale();
      for (const d of batch) {
        if (later.has(d.path)) continue;
        const snap = c.captured.get(d.path);
        // Overwritten just now, before Pompom's own save went in: the next round.
        if (!snap) continue;
        if (c.byAuthor.get(d.author)?.has(d.path) && done.get(d.path) !== d.hash) continue;
        if (onlyChanged && !c.changed.has(d.path)) continue;
        captured.set(d.path, snap);
        const author = c.changed.has(d.path) ? "another app" : d.author;
        groups.set(author, [...(groups.get(author) ?? []), d.path]);
      }
      await breathe();
    }
    for (const [author, paths] of groups)
      await this.#checkpoint(paths, { author, upto, captured, privacy: privacyOf(paths) });
    return new Set(due.map((d) => d.path).filter((p) => skipped.has(p)));
  }

  /** Commit finished changes across several files, one checkpoint each. */
  flushChanges(): Promise<void> {
    return this.#serial(async () => {
      await this.#guard(() => this.#flushChanges());
    });
  }

  /**
   * Files the watcher saw change. Those still as Pompom left them, or being written by Pompom now,
   * wait for their session; the rest are another app's, committed now, after any save of Pompom's
   * they overwrote. `"all"` compares the vault.
   */
  outside(paths: string[] | "all"): Promise<void> {
    return this.#serial(async () => {
      await this.#guard(async () => {
        await this.#where();
        // Finished changes first, so another app's edit always follows the change it came after.
        const since = await this.#flushChanges();
        const list = paths === "all" ? await this.#differences() : paths;
        // Only what was due when this began is settled: a save Pompom makes while these commits
        // run stays due for its own session.
        const upto = this.#records.seqNow();
        const due = new Map(this.#records.due().map((d) => [d.path, d]));
        // A file with no save of Pompom's waiting is another app's.
        const rows = list.map(
          (path): DueCheckpoint =>
            due.get(path) ?? {
              path,
              author: "another app",
              reason: "",
              first_at: 0,
              last_at: 0,
              seq: 0,
              hash: null,
              pending: null,
            },
        );
        // A file a change touched while it was read is read again after that change is in.
        let left = await this.#commitDue(rows, upto, true, since);
        for (let round = 0; round < 3 && left.size; round++) {
          const after = await this.#flushChanges();
          const again = this.#records.seqNow();
          const fresh = new Map(this.#records.due().map((d) => [d.path, d]));
          left = await this.#commitDue(
            rows.filter((r) => left.has(r.path)).map((r) => fresh.get(r.path) ?? r),
            again,
            true,
            after,
          );
        }
      });
    });
  }

  /**
   * Every file that may differ from the last checkpoint: new, changed in size, time or identity,
   * or gone. Found by walking the vault, never through git.
   */
  async #differences(): Promise<string[]> {
    const known = this.#records.gitFiles();
    const seen = new Set<string>();
    const out: string[] = [];
    const breathe = this.#breather();
    const walk = async (dir: string, prefix: string) => {
      await breathe();
      let entries: Dirent[];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      if (prefix && entries.some((e) => e.name === ".git")) {
        this.notices.add(
          `${prefix.slice(0, -1)} is a git repository of its own, so its files are not in the vault's history.`,
        );
        return;
      }
      for (const e of entries) {
        await breathe();
        if (e.name.startsWith(".")) continue;
        const path = `${prefix}${e.name}`;
        const kind = entryKind(dir, e);
        if (kind === "folder") await walk(join(dir, e.name), `${path}/`);
        else if (kind === "file") {
          seen.add(path);
          const row = known.get(path);
          const st = lstatSync(join(dir, e.name), { throwIfNoEntry: false });
          if (!st) continue;
          if (!row || row.size !== st.size || row.ctime !== st.ctimeMs || row.ino !== st.ino)
            out.push(path);
        } else if (kind === "link")
          this.notices.add(`${path} is a link, which history does not follow.`);
      }
    };
    await walk(this.#root, "");
    for (const path of known.keys()) if (!seen.has(path)) out.push(path);
    return out;
  }

  /**
   * At start: the vault as it is becomes the first checkpoint if there is none; then what a crash
   * or a stop left due, under its own authors; then anything else that differs, as another app's.
   */
  async catchUp(): Promise<void> {
    await this.#serial(async () => {
      await this.#guard(async () => {
        if ((await this.#where()) !== null) return;
        const marks = this.#records.marks();
        // The vault as it is. Pompom's saves waiting for their sessions are left due, so the flush
        // below still puts in any that another app overwrote first.
        await this.#checkpoint(await this.#differences(), {
          author: "pompom",
          message: "Started history",
          plain: true,
          upto: 0,
        });
        // An earlier change is held by it only where what it left is what was committed: compared
        // with the checkpoint itself, never with the files, which may have changed since.
        const held = (path: string, hash: string | null) => {
          const committed = this.#records.gitFilesFor([path]).get(path);
          if (hash === null) return committed === undefined;
          try {
            return committed?.blob === blobId(this.#records.blob(hash));
          } catch {
            return false;
          }
        };
        this.#records.markChangesCheckpointed(
          this.#records
            .changesNotCheckpointed(marks.change)
            .filter((c) => [...this.#records.changeResult(c.id)].every(([p, h]) => held(p, h)))
            .map((c) => c.id),
        );
      });
    });
    await this.flushDue();
    await this.outside("all");
    // Records that cannot be filled now never stop history: commits without one are unknown.
    try {
      await this.recordPrivacy();
    } catch (error) {
      this.#log(`Privacy records could not be brought up to date: ${diagnostic(error)}`);
    }
    // A person's index left behind earlier, when their git was busy or it waited, catches up now.
    await this.#serial(async () => {
      await this.#guard(() => this.#personCatchUp(true));
    });
  }

  /**
   * Give a privacy record to every commit on the branch that lacks one: history from before the
   * records, commits made outside Pompom, and a crash between a commit and its record.
   */
  async recordPrivacy(): Promise<number> {
    const n = await this.#serial(async () => {
      const tip = (await this.git.run(["rev-parse", "--verify", "-q", BRANCH], { ok: [0, 1] })).out
        .toString()
        .trim();
      if (!tip || tip === this.#recordedUpTo) return 0;
      // Only what is new since the last fill, when that is still part of the branch.
      const since =
        this.#recordedUpTo &&
        (
          await this.git.run(["merge-base", "--is-ancestor", this.#recordedUpTo, tip], {
            ok: [0, 1, 128],
          })
        ).code === 0
          ? this.#recordedUpTo
          : undefined;
      const n = await this.privacy.fill(tip, since, async (c) => {
        const pending = this.#records.privacyPending(c);
        if (pending) return pending;
        // Made by Pompom with privacy records, yet with no record and no mark kept: what it was
        // when saved is lost, so it is unknown. Older commits, and other people's, are read from
        // the commit itself.
        const by = (await this.git.text(["log", "-1", "--format=%ce", c])).trim();
        if (by === RECORDED_COMMITTER) return "lost";
        // Records were lost once: no commit without a record can be rebuilt, whoever made it.
        const lost = await this.git.run(["rev-parse", "--verify", "-q", PRIVACY_LOST_REF], {
          ok: [0, 1, 128],
        });
        return lost.code === 0 && lost.out.toString().trim() ? "lost" : "none";
      });
      this.#recordedUpTo = tip;
      return n;
    });
    if (n > 0)
      try {
        this.#onRecorded?.();
      } catch {
        // A listener's trouble is never history's.
      }
    return n;
  }

  /** The tip of history now, or undefined if there is none. */
  async tip(): Promise<string | undefined> {
    const t = (await this.git.run(["rev-parse", "--verify", "-q", BRANCH], { ok: [0, 1] })).out
      .toString()
      .trim();
    return t || undefined;
  }

  /** How private a path was at a revision: as recorded when saved, or now, whichever is stricter. */
  async versionPrivacy(path: string, rev: string, now: NowLookup): Promise<Privacy> {
    const tip = (await this.git.run(["rev-parse", "--verify", "-q", BRANCH], { ok: [0, 1] })).out
      .toString()
      .trim();
    return this.privacy.versionPrivacy(path, rev, tip || rev, now);
  }

  /**
   * Due entries at paths history never holds (the trash's own `.trash/`, any hidden or odd name):
   * nothing can commit them, so they are settled as they are, whatever their idle time, and their
   * versions expire after the recent-undo days like any held version. Left due, they kept every
   * version and its bytes for good: the user's records reached 456 MB (21 November 2026). What went to
   * the trash is in history already, from the change that took it there, and in the trash itself.
   * A save still being written (pending) waits for the next run.
   */
  #settleUnheld(upto: number): void {
    const paths = this.#records
      .due()
      .filter((d) => d.seq <= upto && d.pending === null && hiddenOrOdd(d.path))
      .map((d) => d.path);
    if (paths.length === 0) return;
    const marks = this.#records.marks();
    for (let i = 0; i < paths.length; i += CHUNK) {
      const some = paths.slice(i, i + CHUNK);
      // Together or not at all: an entry cleared but its versions left unmarked would never be
      // looked at again, and its bytes kept for good (Codex review, 21 November 2026).
      this.#records.db.transaction(() => {
        this.#records.clearDue(some, upto);
        this.#records.markCheckpointed(some, marks);
      })();
    }
  }

  /**
   * The records file's one rewrite (`Records.compact`), tried at most hourly and only when asked
   * (the server's idle beat) with no editing session open, so no save or start-up waits on it.
   */
  #compact(): void {
    if (this.#compacted) return;
    const now = this.#now();
    if (now - this.#lastCompact < 60 * 60 * 1000) return;
    if (this.#records.due().length > 0) return;
    this.#lastCompact = now;
    const mb = (n: number) => (n / (1024 * 1024)).toFixed(1);
    const how = this.#records.compact();
    const sizes = this.#records.compactSizes;
    // Said in the log, so a file that shrinks, or cannot, is never a surprise (Stream A's count after
    // the install of 22 November 2026: 456 MB to 1.7 MB with nothing in the log).
    if (how === "done") {
      this.#compacted = true;
      this.#say(
        sizes?.after != null
          ? `The records file gave back its free space: ${mb(sizes.before)} MB to ${mb(sizes.after)} MB.`
          : "The records file gave back its free space.",
      );
    } else if (how === "failed") {
      this.#say(
        "The records file could not give back its free space just now (the disk was short of room, or the file was busy); it tries again in an hour.",
      );
    } else if (how === "too-large" && !this.#toldTooLarge) {
      this.#toldTooLarge = true;
      this.#say(
        `The records file is large${sizes ? ` (${mb(sizes.before)} MB)` : ""} and partly free space, but keeps more than can be rewritten without a pause; it reuses that space instead of shrinking.`,
      );
    }
  }

  /** A line for the log that never stops history, however the log fails (Codex review). */
  #say(message: string): void {
    try {
      this.#log(message);
    } catch {
      // Nothing to do: the log is for reading later, not for history to depend on.
    }
  }

  /** Let recent undo go past 7 days, now that checkpoints hold what came after. At most hourly. */
  #prune(): void {
    const now = this.#now();
    if (now - this.#lastPrune < 60 * 60 * 1000) return;
    this.#lastPrune = now;
    try {
      this.#records.prune(now - RECENT_UNDO_MS);
    } catch (error) {
      this.#log(`Recent undo could not be tidied: ${diagnostic(error)}`);
    }
  }

  /**
   * Whether history can be read: reading needs no lock and changes nothing, so it does not need
   * `open`, only a repository and a git that is new enough.
   */
  async #readable(): Promise<boolean> {
    if (this.#state.state !== "off") return true;
    if (!this.git.exists) return false;
    this.#readOk ??= (await this.git.version()).ok;
    return this.#readOk;
  }

  /** Checkpoints that changed a path, newest first. */
  log(path: string, limit = 50): Promise<Checkpoint[]> {
    return this.#read(async () => {
      if (!(await this.#readable())) return [];
      const tip = await this.#tip();
      if (!tip) return [];
      const ids = splitZ(
        (
          await this.git.run([
            "log",
            "-z",
            `--max-count=${limit}`,
            "--no-renames",
            "--format=%H",
            tip,
            "--",
            `:(literal)${path}`,
          ])
        ).out,
      ).map((id) => id.trim());
      return this.#describeCommits(ids);
    });
  }

  /**
   * Who made each commit, when, and its first line, read from the commit objects themselves, so no
   * name or message can be mistaken for a separator.
   */
  async #describeCommits(ids: string[]): Promise<Checkpoint[]> {
    const wanted = ids.filter((id) => /^[0-9a-f]{40}$/.test(id));
    if (wanted.length === 0) return [];
    const { out } = await this.git.run(["cat-file", "--batch"], {
      input: wanted.map((id) => `${id}\n`).join(""),
    });
    const found: Checkpoint[] = [];
    let at = 0;
    while (at < out.length) {
      const nl = out.indexOf(0x0a, at);
      if (nl < 0) break;
      const [id, type, size] = out.subarray(at, nl).toString("utf8").split(" ");
      if (type === "missing" || size === undefined) {
        at = nl + 1;
        continue;
      }
      const n = Number(size);
      const body = out.subarray(nl + 1, nl + 1 + n).toString("utf8");
      at = nl + 1 + n + 1;
      if (type !== "commit" || !id) continue;
      const split = body.indexOf("\n\n");
      const head = split < 0 ? body : body.slice(0, split);
      const message = split < 0 ? "" : (body.slice(split + 2).split("\n")[0] ?? "");
      const author = /^author (.*) <[^>]*> (\d+) [+-]\d{4}$/m.exec(head);
      found.push({
        commit: id,
        at: author ? Number(author[2]) * 1000 : 0,
        author: author?.[1] ?? "",
        message,
      });
    }
    return found;
  }

  /**
   * The full id of a checkpoint named by its id or a prefix of at least 7 characters, or null. Only
   * commits on the main branch's history count, and never a branch or tag that happens to have
   * such a name.
   */
  resolve(name: string): Promise<string | null> {
    return this.#read(async () => {
      if (!/^[0-9a-f]{7,40}$/.test(name) || !(await this.#readable())) return null;
      const tip = await this.#tip();
      if (!tip) return null;
      const candidates =
        name.length === 40
          ? [name]
          : splitZ(
              (await this.git.run(["rev-parse", `--disambiguate=${name}`], { ok: [1, 128] })).out,
            )
              .join("\n")
              .split("\n")
              .filter((id) => /^[0-9a-f]{40}$/.test(id));
      const found: string[] = [];
      for (const id of candidates) {
        const type = await this.git.text(["cat-file", "-t", id], { ok: [1, 128] });
        if (type !== "commit") continue;
        const { code } = await this.git.run(["merge-base", "--is-ancestor", id, tip], {
          ok: [1, 128],
        });
        if (code === 0) found.push(id);
      }
      return found.length === 1 ? (found[0] as string) : null;
    });
  }

  /** Checkpoints across the vault since a time, newest first, with the files each changed. */
  since(at: number, limit = 100): Promise<Array<Checkpoint & { files: string[] }>> {
    return this.#read(async () => {
      if (!(await this.#readable())) return [];
      const tip = await this.#tip();
      if (!tip) return [];
      const ids = splitZ(
        (
          await this.git.run([
            "log",
            "-z",
            `--max-count=${limit}`,
            `--since=@${Math.floor(at / 1000)}`,
            "--format=%H",
            tip,
          ])
        ).out,
      ).map((id) => id.trim());
      const out: Array<Checkpoint & { files: string[] }> = [];
      for (const c of await this.#describeCommits(ids)) {
        const files = splitZ(
          (
            await this.git.run([
              "diff-tree",
              "-r",
              "-z",
              "--no-renames",
              "--no-commit-id",
              "--name-only",
              "--root",
              c.commit,
            ])
          ).out,
        );
        out.push({ ...c, files });
      }
      return out;
    });
  }

  /**
   * Every commit after `after` up to the tip, oldest first, with the files each added, changed,
   * deleted or renamed (git's rename detection; a merge against its first parent). Null when
   * `after` is no longer in the history, because `pompom forget` rewrote it, so whatever was
   * worked out from it must start again.
   */
  walk(after: string | null): Promise<{ tip: string | null; commits: WalkedCommit[] } | null> {
    return this.#read(async () => {
      // History that cannot be read now changes nothing kept from it.
      if (!(await this.#readable())) return { tip: after, commits: [] };
      const tip = await this.#tip();
      if (!tip) return after ? null : { tip: null, commits: [] };
      if (after === tip) return { tip, commits: [] };
      if (after) {
        const { code } = await this.git.run(["merge-base", "--is-ancestor", after, tip], {
          ok: [1, 128],
        });
        if (code !== 0) return null;
      }
      const { out } = await this.git.run([
        "log",
        "-z",
        "--reverse",
        "--first-parent",
        "-m",
        "--raw",
        "-M",
        "--no-abbrev",
        "--format=%x01%H %at %an",
        after ? `${after}..${tip}` : tip,
      ]);
      return { tip, commits: parseWalk(out) };
    });
  }

  /**
   * Checkpoint the whole vault as it is and mark it with a name, as a git tag under
   * `refs/tags/pompom/`. The tag is built by Pompom and added only where none of that name exists.
   */
  async savepoint(given: string, author: string): Promise<SavePoint | null> {
    const name = savepointName(given);
    await this.flushDue();
    await this.outside("all");
    return this.#serial(async () => {
      const made = await this.#guard(async () => {
        const tip = await this.#where();
        if (!tip) throw new HistoryStopped("There is no history yet to mark.");
        const at = this.#now();
        const stamp = new Date(at).toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
        // Counting up within the second, so save points made in the same second keep their order.
        const { out: same } = await this.git.run([
          "for-each-ref",
          "--format=%(refname)",
          `refs/tags/pompom/${stamp}-*`,
        ]);
        const last = same
          .toString("utf8")
          .split("\n")
          .map((r) => Number.parseInt(r.slice(-4), 16))
          .filter((n) => Number.isFinite(n));
        const id = `${stamp}-${(Math.max(-1, ...last) + 1).toString(16).padStart(4, "0")}`;
        const text = [
          `object ${tip}`,
          "type commit",
          `tag pompom/${id}`,
          `tagger ${authorName(author).replace(/[<>\n]/g, "")} <pompom@pompom.invalid> ${Math.floor(at / 1000)} +0000`,
          "",
          name,
          "",
        ].join("\n");
        const tag = await this.git.text(["mktag"], { input: text });
        await this.git.run(["update-ref", `refs/tags/pompom/${id}`, tag, ZERO]);
        return { id, name, commit: tip, at };
      });
      return made ?? null;
    });
  }

  /** The vault's save points, newest first. */
  savepoints(): Promise<SavePoint[]> {
    return this.#read(async () => {
      if (!(await this.#readable())) return [];
      const { out } = await this.git.run([
        "for-each-ref",
        "--format=%(refname)%00%(objectname)",
        "refs/tags/pompom/",
      ]);
      const refs = out
        .toString("utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [ref, tag] = line.split("\0");
          return { id: (ref ?? "").replace("refs/tags/pompom/", ""), tag: tag ?? "" };
        })
        .filter((r) => /^[0-9a-f]{40}$/.test(r.tag) && /^\d{8}T\d{6}-[0-9a-f]{4}$/.test(r.id));
      const objects = await this.#objects(refs.map((r) => r.tag));
      const points: SavePoint[] = [];
      for (const r of refs) {
        const body = objects.get(r.tag);
        if (body?.type !== "tag") continue;
        const text = body.bytes.toString("utf8");
        const split = text.indexOf("\n\n");
        const head = text.slice(0, split < 0 ? text.length : split);
        const commit = /^object ([0-9a-f]{40})$/m.exec(head)?.[1];
        const when = /^tagger .* (\d+) [+-]\d{4}$/m.exec(head)?.[1];
        if (!commit) continue;
        points.push({
          id: r.id,
          name: split < 0 ? "" : savepointName(text.slice(split + 2), false),
          commit,
          at: Number(when ?? 0) * 1000,
        });
      }
      return points.sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
    });
  }

  /**
   * What restoring to a commit changes, file by file, compared with the newest checkpoint: the
   * content and mode each file had then, or null where it did not exist.
   */
  differenceFrom(
    commit: string,
  ): Promise<Array<{ path: string; was: { id: string; mode: string } | null }>> {
    return this.#serial(async () => {
      const tip = await this.#tip();
      if (!tip) return [];
      const changed = splitZ(
        (await this.git.run(["diff-tree", "-r", "-z", "--no-renames", "--name-only", commit, tip]))
          .out,
      );
      const then = await this.#lsTree(commit, changed);
      return changed.map((path) => ({ path, was: then.get(path) ?? null }));
    });
  }

  /**
   * How history treats a path as it is on disk now: a file it keeps (with its bytes), gone, or
   * something it never keeps (too large, a link, inside another repository), which a restore leaves
   * alone. "unsure" when it could not be read just now.
   */
  current(
    path: string,
  ): { kind: "file"; bytes: Buffer } | { kind: "gone" | "untouched" | "unsure" } {
    const s = snapshot(this.#root, path, MAX_TRACKED);
    if (s.kind === "file") return { kind: "file", bytes: s.bytes };
    if (s.kind === "gone") return { kind: "gone" };
    return { kind: s.kept === false ? "untouched" : "unsure" };
  }

  /**
   * How many checkpoints hold what would be forgotten, without changing anything: commits that
   * touched the path, or objects that hold the text.
   */
  forgetPreview(target: ForgetTarget): Promise<{ commits: number; objects: number }> {
    return this.#serial(async () => {
      if (!(await this.#readable())) return { commits: 0, objects: 0 };
      if ("path" in target) {
        const { out } = await this.git.run([
          "log",
          "--all",
          "--format=%H",
          "--",
          `:(literal)${target.path}`,
        ]);
        const n = out.toString("utf8").split("\n").filter(Boolean).length;
        return { commits: n, objects: n };
      }
      const found = await this.#objectsHolding(Buffer.from(target.text, "utf8"));
      return { commits: found.filter((f) => f.type === "commit").length, objects: found.length };
    });
  }

  /** Every object in the store, reachable or not, whose bytes hold `find`. */
  async #objectsHolding(find: Buffer): Promise<Array<{ id: string; type: string }>> {
    const { out } = await this.git.run([
      "cat-file",
      "--batch-all-objects",
      "--batch-check=%(objectname) %(objecttype)",
    ]);
    const all = out
      .toString("utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        const [id, type] = l.split(" ");
        return { id: id as string, type: type as string };
      });
    const reader = await this.git.objectReader();
    const found: Array<{ id: string; type: string }> = [];
    try {
      for (const o of all) {
        const got = await reader.get(o.id);
        if (got && got.bytes.indexOf(find) >= 0) found.push(o);
      }
    } finally {
      await reader.close();
    }
    return found;
  }

  /**
   * The first half of forgetting: every check, and the rewritten history built as new objects.
   * Nothing anyone can see has changed yet, so a refusal here costs nothing.
   */
  prepareForget(target: ForgetTarget): Promise<PreparedForget> {
    return this.#serial(async () => {
      if (this.#state.state !== "ready")
        throw new HistoryStopped(
          this.#state.state === "off"
            ? this.#state.reason
            : `History is stopped: ${this.#state.reason}`,
        );
      const tip = await this.#where();
      await this.#forgetChecks(target);
      try {
        return { target, tip, rewritten: await rewrite(this.git, target) };
      } catch (error) {
        if (error instanceof NameHoldsText) throw new HistoryStopped(error.message);
        throw error;
      }
    });
  }

  /**
   * The second half: the user's index cleaned, what is about to happen noted (ids only), every
   * branch and tag moved in one transaction, then the same finishing for every forget. An
   * interruption after the note is finished at the next start.
   */
  forget(prepared: PreparedForget): Promise<ForgetResult> {
    return this.#serial(async () => {
      const { target, tip, rewritten: r } = prepared;
      if ((await this.#tip()) !== tip)
        throw new HistoryStopped(
          "History moved while forgetting was being prepared. Run it again.",
        );
      await this.#rewritePersonIndex(target, r, tip);
      const pending: PendingForget = {
        refs: r.refs,
        tip: tip ? (r.objects.get(tip) ?? tip) : null,
        person: Object.fromEntries(
          [this.#records.meta("person-tip")]
            .filter((p): p is string => !!p)
            .map((p) => [p, r.objects.get(p) ?? p]),
        ),
        old: [...r.objects.keys()],
      };
      this.#records.setMeta("forget-pending", JSON.stringify(pending));
      if (r.refs.length)
        await this.git.run(["update-ref", "--stdin"], {
          input: r.refs.map((u) => `update ${u.ref} ${u.new} ${u.old}\n`).join(""),
        });
      await this.#finishForget(pending);
      return {
        ...(await this.#forgetLeft(target, r)),
        commits: r.objects.size,
        refs: r.refs.length,
        unreached: r.unreached,
      };
    });
  }

  /** What would keep forgotten bytes out of reach of cleaning: refused before anything changes. */
  async #forgetChecks(target: ForgetTarget): Promise<void> {
    const gitDir = this.git.gitDir;
    if (existsSync(join(gitDir, "index.lock")))
      throw new HistoryStopped(
        "The vault's git is busy. Close what is using it, then forget again.",
      );
    if (existsSync(join(gitDir, "objects", "info", "alternates")))
      throw new HistoryStopped(
        "The vault's history borrows objects from another repository, which Pompom cannot clean.",
      );
    if (existsSync(join(gitDir, "worktrees")))
      throw new HistoryStopped(
        "The vault's history has other working folders, whose indexes Pompom cannot clean.",
      );
    const packs = join(gitDir, "objects", "pack");
    if (existsSync(packs) && readdirSync(packs).some((f) => f.endsWith(".keep")))
      throw new HistoryStopped(
        "Some of the vault's history is marked to be kept as it is (.keep packs), so it cannot be cleaned.",
      );
    const hooks = await this.git.text(["config", "--get-all", "gc.recentObjectsHook"], { ok: [1] });
    if (hooks)
      throw new HistoryStopped(
        "The vault's git settings name a program for gc.recentObjectsHook. Remove it, then forget again.",
      );
    const finds = needles(target);
    const index = join(gitDir, "index");
    if (finds.length && existsSync(index)) {
      const names = (await this.git.run(["ls-files", "-z"], { index })).out.toString("latin1");
      if (finds.some((f) => names.includes(f)))
        throw new HistoryStopped(
          "The text is part of a file's name in your git index. Unstage or rename that file first.",
        );
    }
  }

  /**
   * After the branches moved: Pompom's records point at the new history, its own index is reset
   * and unsplit, files git leaves that may name old states go, and old states are cleared.
   */
  async #finishForget(pending: PendingForget): Promise<void> {
    this.#records.setMeta("git-head", pending.tip ?? "");
    for (const [from, to] of Object.entries(pending.person))
      if (this.#records.meta("person-tip") === from) this.#records.setMeta("person-tip", to);
    this.#records.clearGitFiles();
    await this.#where({ reset: true });
    // Pompom's own index whole again, so no shared index file in .git is needed by it.
    await this.git.run(["update-index", "--no-split-index"]);
    const gitDir = this.git.gitDir;
    for (const f of readdirSync(gitDir))
      if (f.startsWith("sharedindex.")) rmSync(join(gitDir, f), { force: true });
    // Notes git leaves behind after its own operations, if they name an old state.
    const old = new Set(pending.old);
    for (const f of [
      "ORIG_HEAD",
      "FETCH_HEAD",
      "AUTO_MERGE",
      "MERGE_MSG",
      "SQUASH_MSG",
      "COMMIT_EDITMSG",
    ]) {
      const file = join(gitDir, f);
      if (!existsSync(file)) continue;
      const text = readFileSync(file, "latin1");
      if ([...old].some((id) => text.includes(id)) || f.endsWith("MSG"))
        rmSync(file, { force: true });
    }
    await this.#clearOldStates();
    this.#records.setMeta("forget-pending", null);
  }

  /**
   * At start: a forget interrupted after the branches moved is finished, even if someone added
   * commits on top since; one interrupted before is let go. Anything else waits for a person.
   */
  async #resumeForget(): Promise<void> {
    const raw = this.#records.meta("forget-pending");
    if (!raw) return;
    const pending = JSON.parse(raw) as PendingForget;
    const now = new Map<string, string>();
    const { out } = await this.git.run(["for-each-ref", "--format=%(refname)%00%(objectname)"]);
    for (const line of out.toString("utf8").split("\n").filter(Boolean)) {
      const [ref, id] = line.split("\0") as [string, string];
      now.set(ref, id);
    }
    const state = async (u: PendingForget["refs"][number]) => {
      const at = now.get(u.ref);
      if (at === u.new) return "moved";
      if (at === u.old) return "not moved";
      if (at) {
        const { code } = await this.git.run(["merge-base", "--is-ancestor", u.new, at], {
          ok: [1, 128],
        });
        if (code === 0) return "moved";
      }
      return "unclear";
    };
    const states = await Promise.all(pending.refs.map(state));
    if (states.every((s) => s === "moved")) {
      // Commits added on the rewritten branch since are built on, as any person's commits are.
      const main = pending.refs.find((u) => u.ref === BRANCH);
      if (main && now.get(BRANCH) !== main.new) pending.tip = now.get(BRANCH) ?? pending.tip;
      await this.#finishForget(pending);
    } else if (states.every((s) => s === "not moved")) {
      this.notices.add("Forgetting was interrupted before it changed history. Run it again.");
      this.#records.setMeta("forget-pending", null);
    } else
      throw new HistoryStopped(
        "Forgetting was interrupted and the history has changed since in a way Pompom cannot finish on its own.",
      );
  }

  /** What still holds what was forgotten, anywhere in the store, reachable or not. */
  async #forgetLeft(target: ForgetTarget, r: Rewritten): Promise<{ left: number }> {
    if ("text" in target) {
      let left = 0;
      for (const n of needles(target))
        left += (await this.#objectsHolding(Buffer.from(n, "latin1"))).length;
      return { left };
    }
    const commits = (
      await this.git.run(["log", "--all", "--format=%H", "--", `:(literal)${target.path}`])
    ).out
      .toString("utf8")
      .split("\n")
      .filter(Boolean).length;
    // The note's own contents may stay only where another file still uses the same bytes.
    const reachable = new Set(
      (await this.git.run(["rev-list", "--all", "--objects"])).out
        .toString("utf8")
        .split("\n")
        .map((l) => l.slice(0, 40)),
    );
    let stray = 0;
    for (const id of r.dropped) {
      const { code } = await this.git.run(["cat-file", "-e", id], { ok: [1, 128] });
      if (code === 0 && !reachable.has(id)) stray++;
    }
    return { left: commits + stray };
  }

  /** git's records of old states cleared, and objects nothing reaches removed. */
  async #clearOldStates(): Promise<void> {
    await this.git.run(["reflog", "expire", "--expire=now", "--expire-unreachable=now", "--all"]);
    // The user's index decides what is kept along with the branches: their staged work stays.
    const theirs = join(this.git.gitDir, "index");
    const o = existsSync(theirs) ? { index: theirs } : {};
    await this.git.run(["repack", "-a", "-d", "-q", "--no-write-bitmap-index"], o);
    await this.git.run(["prune", "--expire=now"], o);
  }

  /**
   * The user's index, cleaned the same way: entries taken from rewritten history point at the
   * rewritten objects, staged copies that hold forgotten text are cleaned too, and a forgotten
   * note's entry goes. Names are handled as bytes.
   */
  async #rewritePersonIndex(target: ForgetTarget, r: Rewritten, tip: string | null): Promise<void> {
    const index = join(this.git.gitDir, "index");
    if (!existsSync(index)) return;
    const lock = `${index}.lock`;
    const fd = openSync(lock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o644);
    this.#records.setMeta("person-lock", String(fstatSync(fd).ino));
    const temp = `${this.git.indexFile}.person`;
    const theirs = { index: temp, settings: ["core.splitIndex=false"] };
    const finds = needles(target);
    const path = "path" in target ? Buffer.from(target.path, "utf8").toString("latin1") : null;
    let done = false;
    try {
      writeFlushed(temp, readFileSync(index));
      const map = new Map(r.objects);
      if (finds.length && tip) {
        // Staged copies that differ from the branch: each read once, cleaned if it holds the text.
        const staged = (
          await this.git.run(["diff-index", "--cached", "--no-renames", "-z", "--raw", tip], theirs)
        ).out
          .toString("latin1")
          .split("\0")
          .filter((f) => f.startsWith(":"))
          .map((f) => f.split(" ")[3] as string);
        const reader = await this.git.objectReader();
        try {
          for (const id of staged) {
            if (map.has(id) || !/^[0-9a-f]{40}$/.test(id) || /^0+$/.test(id)) continue;
            const o = await reader.get(id);
            if (o?.type !== "blob") continue;
            const text = o.bytes.toString("latin1");
            if (!finds.some((f) => text.includes(f))) continue;
            let cleaned = text;
            for (const f of finds) cleaned = cleaned.split(f).join(FORGOTTEN);
            map.set(id, writeObject(this.git.gitDir, "blob", Buffer.from(cleaned, "latin1")));
          }
        } finally {
          await reader.close();
        }
      }
      const listed = (await this.git.run(["ls-files", "-s", "-z"], theirs)).out
        .toString("latin1")
        .split("\0")
        .filter(Boolean);
      const info: string[] = [];
      for (const line of listed) {
        const tab = line.indexOf("\t");
        const name = line.slice(tab + 1);
        const [mode, id, stage] = line.slice(0, tab).split(" ") as [string, string, string];
        if (path !== null && name === path) info.push(`0 ${ZERO}\t${name}\0`);
        else if (map.has(id)) info.push(`${mode} ${map.get(id)} ${stage}\t${name}\0`);
      }
      if (info.length)
        await this.git.run(["update-index", "-z", "--index-info"], {
          ...theirs,
          input: Buffer.from(info.join(""), "latin1"),
        });
      // Whole, never split: the shared index files in .git are removed after.
      await this.git.run(["update-index", "--no-split-index"], theirs);
      writeWhole(fd, readFileSync(temp));
      fsyncSync(fd);
      closeSync(fd);
      renameSync(lock, index);
      done = true;
    } finally {
      if (!done) {
        try {
          closeSync(fd);
        } catch {
          // closed already
        }
        unlinkSync(lock);
      }
      this.#records.setMeta("person-lock", null);
      rmSync(temp, { force: true });
    }
  }

  /** The bytes of blobs, by id; those missing are left out. */
  blobs(ids: string[]): Promise<Map<string, Buffer>> {
    return this.#read(() => this.#blobs(ids));
  }

  /** A file's bytes in a checkpoint, or null if it was not there. */
  /** Like `show`, but "big" when the file is over `max` bytes: its size is asked before it is read. */
  showWithin(commit: string, path: string, max: number): Promise<Buffer | null | "big"> {
    return this.#read(async () => {
      if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("Not a checkpoint id");
      if (!(await this.#readable())) return null;
      const e = (await this.#lsTree(commit, [path])).get(path);
      if (!e) return null;
      const { out, code } = await this.git.run(["cat-file", "-s", e.id]);
      const size = Number(out.toString("utf8").trim());
      if (code !== 0 || !Number.isFinite(size)) return null;
      if (size > max) return "big";
      return (await this.#blobs([e.id])).get(e.id) ?? null;
    });
  }

  /**
   * Which files of these deletions history holds byte for byte: a commit on the main branch marked
   * with the deletion's id removed the file at its path, and the version it removed is the blob
   * given (the git blob id of the bytes the trash saved). Keys are `${id}\0${path}`. Null when
   * history cannot be read or holds nothing yet: then nothing leaves the trash on its own.
   */
  trashHeld(
    deletions: Array<{ id: string; entries: Array<{ path: string; blob: string; hash: string }> }>,
  ): Promise<Set<string> | null> {
    return this.#read(async () => {
      const held = new Set<string>();
      if (!(await this.#readable())) return null;
      const tip = await this.#tip();
      if (!tip) return null;
      if (deletions.length === 0) return held;
      const wanted = new Map(deletions.map((d) => [d.id, d]));
      const { out } = await this.git.run([
        "log",
        "-z",
        "--format=%H %P%n%B",
        "--fixed-strings",
        `--grep=${TRASH_MARKER}: `,
        tip,
      ]);
      // Each deletion's marked commits, with the parent each was made on.
      const marked = new Map<string, Array<{ commit: string; parent: string }>>();
      for (const record of splitZ(out)) {
        const [head = "", ...body] = record.split("\n");
        const [commit, parent, ...more] = head.trim().split(" ");
        // A first commit has nothing it could have removed; a merge is not Pompom's.
        if (!commit || !parent || more.length > 0) continue;
        for (const line of body) {
          const id = new RegExp(`^${TRASH_MARKER}: (\\S+)$`).exec(line.trim())?.[1];
          if (id && wanted.has(id)) marked.set(id, [...(marked.get(id) ?? []), { commit, parent }]);
        }
      }
      // The files whose blob the marked commit removed, still to be read back.
      const named: Array<{ key: string; blob: string; hash: string }> = [];
      for (const [id, commits] of marked) {
        const d = wanted.get(id);
        if (!d) continue;
        for (const { commit, parent } of commits)
          for (let i = 0; i < d.entries.length; i += 200) {
            const slice = d.entries.slice(i, i + 200);
            const paths = slice.map((e) => e.path);
            const [was, now] = await Promise.all([
              this.#lsTree(parent, paths),
              this.#lsTree(commit, paths),
            ]);
            for (const e of slice)
              if (!now.has(e.path) && was.get(e.path)?.id === e.blob)
                named.push({ key: `${id}\0${e.path}`, blob: e.blob, hash: e.hash });
          }
      }
      if (named.length === 0) return held;
      // A tree naming a blob is not the blob: each is read back, one at a time, and held only when
      // its bytes are the ones the trash saved. A blob missing or damaged (a sync, a disk) is not.
      const reader = await this.git.objectReader();
      try {
        for (const n of named) {
          if (held.has(n.key)) continue;
          const o = await reader.get(n.blob).catch(() => null);
          if (o?.type === "blob" && sha256(o.bytes) === n.hash) held.add(n.key);
        }
      } finally {
        await reader.close();
      }
      return held;
    });
  }

  show(commit: string, path: string): Promise<Buffer | null> {
    return this.#read(async () => {
      if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("Not a checkpoint id");
      if (!(await this.#readable())) return null;
      const e = (await this.#lsTree(commit, [path])).get(path);
      return e ? ((await this.#blobs([e.id])).get(e.id) ?? null) : null;
    });
  }
}

/** Write a whole file afresh, flushed: a new file, never one already there or a link. */
function writeFlushed(path: string, bytes: Buffer): void {
  rmSync(path, { force: true });
  const fd = openSync(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    writeWhole(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** How much of a command line paths may take: Windows allows 32,767 characters in all. */
export const COMMAND_LINE_ROOM = 24_000;

/**
 * Words in groups whose command line (each quoted, with a space, a backslash before any quote
 * doubled at worst) stays within `room` characters; a word longer than that alone is a group.
 */
export function byLength(words: string[], room: number): string[][] {
  const groups: string[][] = [];
  let group: string[] = [];
  let used = 0;
  for (const w of words) {
    const cost = w.length * 2 + 3;
    if (group.length && used + cost > room) {
      groups.push(group);
      group = [];
      used = 0;
    }
    group.push(w);
    used += cost;
  }
  if (group.length) groups.push(group);
  return groups;
}

/** The trailer naming a deletion on the commit that moved its files into the trash. */
export const TRASH_MARKER = "Pompom-Trash";

/** One marker for each deletion the moves put files in, in the order they first appear. */
export function trashMarkers(moves: [string, string][]): string[] {
  const ids: string[] = [];
  for (const [from, to] of moves) {
    if (from.startsWith(".")) continue;
    const id = /^\.trash\/(\d{8}-\d{6}-[0-9a-z]{4})\/files\//.exec(to)?.[1];
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids.map((id) => `${TRASH_MARKER}: ${id}`);
}
