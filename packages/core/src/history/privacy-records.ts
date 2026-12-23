// Which files were private when each commit saved them, kept beside history as git notes
// (refs/notes/pompom-private), so a past version stays private after a move, a tag removed, a
// settings change or a deleted cache. One small JSON record per commit: paths, privacy and note
// ids, never note text. A commit with no record is unknown, never public.
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  classifyTags,
  inPrivateFolder,
  noteFacts,
  type Privacy,
  type PrivacyPolicy,
  policyFromSettings,
  stricter,
} from "../privacy/classify.ts";
import { SETTINGS_FILE } from "../vault/settings.ts";
import { EMPTY_TREE, type Git, splitZ, ZERO } from "./git.ts";
import { writeBlob } from "./objects.ts";

export const PRIVACY_REF = "refs/notes/pompom-private";
/**
 * Present once records were lost (a records ref that could not be read, and nothing could be saved
 * from it): from then on every commit without a record is unknown, whoever made it.
 */
export const PRIVACY_LOST_REF = "refs/pompom/privacy-lost";

/** A note larger than this is not parsed for its tags; it counts as unknown. */
const MAX_PARSE = 4 * 1024 * 1024;

export interface PrivacyRecord {
  v: 1;
  /** Made after the fact, from the commit itself, rather than when it was saved. */
  late?: true;
  /** The private tags in force for this commit, as `policyRevision` gives them. */
  policy: string;
  /** Each file the commit added or changed: its privacy then, and the note's id if it had one. */
  files: Record<string, { p: Privacy; id?: string }>;
  /** Moves Pompom made in this commit, from and to: how a note without an id is followed. */
  moves?: [string, string][];
}

/** What a past version is now: where its note lives (if anywhere), and how private that is. */
export interface NowLookup {
  /** A note's privacy at a path now; undefined if there is no note there. */
  privacyAt(path: string): Privacy | undefined;
  /** Where the note with this id is now; undefined if no note has it, or more than one does. */
  pathOfId(id: string): string | undefined;
}

/**
 * Every record under a notes commit: commit → its record blobs. Read recursively, so a tree that
 * git's own tools fanned out into folders is read whole; names that are not a commit id are
 * ignored. A commit named twice (flat and fanned) keeps both, to be joined at the stricter mark.
 */
export async function listRecords(
  git: Git,
  rev: string,
): Promise<{ map: Map<string, string[]>; fanned: boolean }> {
  const map = new Map<string, string[]>();
  let fanned = false;
  for (const line of splitZ((await git.run(["ls-tree", "-r", "-z", rev])).out)) {
    const m = /^\d+ blob ([0-9a-f]{40})\t(.+)$/.exec(line);
    if (!m) continue;
    const name = m[2] as string;
    const commit = name.replace(/\//g, "");
    if (!/^[0-9a-f]{40}$/.test(commit)) continue;
    if (name.includes("/")) fanned = true;
    const list = map.get(commit) ?? [];
    if (!list.includes(m[1] as string)) list.push(m[1] as string);
    if (list.length > 1) fanned = true;
    map.set(commit, list);
  }
  return { map, fanned };
}

/** A record blob, or null when it cannot be read as one. */
export async function readRecordBlob(git: Git, blob: string): Promise<PrivacyRecord | null> {
  try {
    const r = JSON.parse((await git.run(["cat-file", "blob", blob])).out.toString());
    return r && r.v === 1 && typeof r.files === "object" ? (r as PrivacyRecord) : null;
  } catch {
    return null;
  }
}

/**
 * Several records for one commit, joined: every file at its stricter mark, every move kept. A
 * record that cannot be read makes every file unknown at least.
 */
/** The privacy records kept changing while history was read: ask again later. */
export class RecordsUnsettled extends Error {}

export function joinRecords(records: (PrivacyRecord | null)[]): PrivacyRecord | null {
  if (!records.length) return null;
  const files: PrivacyRecord["files"] = {};
  const moves: [string, string][] = [];
  let late = false;
  let policy: string | undefined;
  for (const r of records) {
    if (!r) continue;
    if (r.late) late = true;
    policy ??= r.policy;
    for (const [path, f] of Object.entries(r.files)) {
      const had = files[path];
      if (!had) {
        files[path] = { ...f };
        continue;
      }
      const joined: { p: Privacy; id?: string } = { p: stricter(had.p, f.p) };
      if (had.id && f.id && had.id !== f.id) {
        // Two ids for one file: which note it was cannot be told, so it is at least unknown.
        joined.p = stricter(joined.p, "unknown");
      } else if (had.id || f.id) joined.id = (had.id ?? f.id) as string;
      files[path] = joined;
    }
    for (const m of r.moves ?? [])
      if (!moves.some((n) => n[0] === m[0] && n[1] === m[1])) moves.push(m);
  }
  if (records.some((r) => r === null)) {
    if (!Object.keys(files).length) return null;
    for (const f of Object.values(files)) f.p = stricter(f.p, "unknown");
  }
  return {
    v: 1,
    ...(late ? { late: true as const } : {}),
    policy: policy ?? "unknown",
    files,
    ...(moves.length ? { moves } : {}),
  };
}

/** What a late record may know of how a commit was saved: kept marks, nothing, or lost marks. */
export type LateEvidence = (commit: string) => Promise<Map<string, Privacy> | "none" | "lost">;

export class PrivacyRecords {
  readonly #git: Git;
  readonly #indexFile: string;
  /** The last records tree read was fanned out: the next write lays it flat again. */
  #fanned = false;
  /** The notes tree last listed: commit → record blobs, for the notes commit it came from. */
  #listed: { at: string | null; map: Map<string, string[]> } | undefined;
  /** Settings blobs already read, by blob id. */
  readonly #policies = new Map<string, PrivacyPolicy>();

  constructor(git: Git) {
    this.#git = git;
    this.#indexFile = join(dirname(git.indexFile), "privacy-index");
  }

  /** The notes commit the records are at, or null when none were ever written. */
  async #head(): Promise<string | null> {
    const r = await this.#git.run(["rev-parse", "--verify", "-q", `${PRIVACY_REF}^{commit}`], {
      ok: [0, 1, 128],
    });
    const out = r.out.toString().trim();
    if (r.code === 0 && out) return out;
    // The ref names something that is not a commit: set aside, kept for looking at. If it still
    // holds a records tree, the records carry on from it; if not, they are lost, and a mark in the
    // repository makes every commit without a record unknown from then on.
    const raw = await this.#git.run(["rev-parse", "--verify", "-q", PRIVACY_REF], {
      ok: [0, 1, 128],
    });
    const was = raw.out.toString().trim();
    if (raw.code !== 0 || !was) return null;
    await this.#git.run(["update-ref", `refs/pompom/privacy-set-aside/${Date.now()}`, was]);
    this.#listed = undefined;
    const tree = await this.#git.run(["rev-parse", "--verify", "-q", `${was}^{tree}`], {
      ok: [0, 1, 128],
    });
    if (tree.code === 0 && tree.out.toString().trim()) {
      const fresh = (
        await this.#git.text(
          ["commit-tree", tree.out.toString().trim(), "-m", "Privacy records, carried on"],
          { identity: { author: "pompom" } },
        )
      ).trim();
      await this.#git.run(["update-ref", PRIVACY_REF, fresh, was]);
      return fresh;
    }
    // The mark holds nothing (the empty tree): only that it is there matters.
    await this.#git.run(["hash-object", "-t", "tree", "-w", "--stdin"], { input: "" });
    await this.#git.run(["update-ref", PRIVACY_LOST_REF, EMPTY_TREE]);
    await this.#git.run(["update-ref", "-d", PRIVACY_REF, was]);
    return null;
  }

  /** Commit → record blob, as the records stand now. */
  async #map(): Promise<Map<string, string[]>> {
    const head = await this.#head();
    if (this.#listed && this.#listed.at === head) return this.#listed.map;
    let map = new Map<string, string[]>();
    if (head) {
      const listed = await listRecords(this.#git, head);
      map = listed.map;
      this.#fanned = listed.fanned;
    }
    this.#listed = { at: head, map };
    return map;
  }

  /** Every commit's record blobs, as the records stand now, for reading many records at once. */
  listing(): Promise<Map<string, string[]>> {
    return this.#map();
  }

  /** Whether a commit has a record at all, readable or not. */
  async has(commit: string): Promise<boolean> {
    return !!(await this.#map()).get(commit)?.length;
  }

  /** A commit's record, or null when it has none. */
  async read(commit: string): Promise<PrivacyRecord | null> {
    const blobs = (await this.#map()).get(commit);
    if (!blobs?.length) return null;
    return joinRecords(await Promise.all(blobs.map((b) => readRecordBlob(this.#git, b))));
  }

  /** The private tags as a commit's own `pompom.yaml` had them. */
  async #policyAt(commit: string): Promise<PrivacyPolicy> {
    const r = await this.#git.run(["rev-parse", "--verify", "-q", `${commit}:${SETTINGS_FILE}`], {
      ok: [0, 1, 128],
    });
    const blob = r.code === 0 ? r.out.toString().trim() : "";
    const cached = this.#policies.get(blob || "none");
    if (cached) return cached;
    let bytes: Buffer | null = null;
    if (blob) {
      try {
        bytes = (await this.#git.run(["cat-file", "blob", blob])).out;
      } catch {
        bytes = Buffer.from("version: [unreadable\n");
      }
    }
    const policy = policyFromSettings(bytes);
    this.#policies.set(blob || "none", policy);
    return policy;
  }

  /** What a commit saved, classified as it stood in that commit. */
  async classify(commit: string, late = false): Promise<PrivacyRecord> {
    const out = (
      await this.#git.run([
        "diff-tree",
        "-r",
        "-z",
        "--no-renames",
        "--no-commit-id",
        "--root",
        commit,
      ])
    ).out;
    const parts = splitZ(out);
    const policy = await this.#policyAt(commit);
    const files: PrivacyRecord["files"] = {};
    const reader = await this.#git.objectReader();
    try {
      for (let i = 0; i + 1 < parts.length; i += 2) {
        const head = parts[i] as string;
        const path = parts[i + 1] as string;
        const m = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) ([A-Z])/.exec(head);
        if (!m || m[2] === "D") continue;
        if (inPrivateFolder(path)) {
          files[path] = { p: "private" };
          continue;
        }
        // Not a note: whether it was private depends on the notes that used it then, which cannot
        // be told for sure from one commit. Unknown.
        if (!/\.md$/i.test(path)) {
          files[path] = { p: "unknown" };
          continue;
        }
        const o = await reader.get(m[1] as string);
        if (!o || o.bytes.length > MAX_PARSE) {
          files[path] = { p: "unknown" };
          continue;
        }
        const facts = noteFacts(path, o.bytes.toString("utf8"));
        const p: Privacy = classifyTags(path, facts.tags, policy);
        files[path] = facts.id ? { p, id: facts.id } : { p };
      }
    } finally {
      await reader.close();
    }
    return { v: 1, ...(late ? { late: true as const } : {}), policy: policy.revision, files };
  }

  /** Add records for these commits, all in one notes commit. */
  async write(records: [string, PrivacyRecord][]): Promise<void> {
    if (!records.length) return;
    const head = await this.#head();
    const have = await this.#map();
    const blobs = records.map(([commit, record]): [string, string] => [
      commit,
      writeBlob(this.#git.gitDir, Buffer.from(JSON.stringify(record))),
    ]);
    let tree: string;
    if (this.#fanned) {
      // A tree git fanned out into folders, or naming a commit twice, is laid flat again, whole:
      // a commit named twice is joined at the stricter mark first.
      const all = new Map<string, string>();
      for (const [c, list] of have) {
        if (list.length === 1) all.set(c, list[0] as string);
        else {
          const joined = joinRecords(
            await Promise.all(list.map((b) => readRecordBlob(this.#git, b))),
          );
          if (joined) all.set(c, writeBlob(this.#git.gitDir, Buffer.from(JSON.stringify(joined))));
        }
      }
      for (const [c, b] of blobs) all.set(c, b);
      const lines = [...all].map(([c, b]) => `100644 blob ${b}\t${c}`);
      tree = (await this.#git.run(["mktree", "-z"], { input: `${lines.join("\0")}\0` })).out
        .toString()
        .trim();
    } else {
      // A throwaway index, never split and made fresh each time, so a crash leaves nothing behind
      // that could block the next write.
      rmSync(this.#indexFile, { force: true });
      rmSync(`${this.#indexFile}.lock`, { force: true });
      const opts = { index: this.#indexFile, settings: ["core.splitIndex=false"] };
      await this.#git.run(head ? ["read-tree", head] : ["read-tree", "--empty"], opts);
      await this.#git.run(["update-index", "--add", "--index-info"], {
        ...opts,
        input: blobs.map(([c, b]) => `100644 ${b}\t${c}\n`).join(""),
      });
      tree = (await this.#git.text(["write-tree"], opts)).trim();
      rmSync(this.#indexFile, { force: true });
    }
    const commit = (
      await this.#git.text(
        ["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", "Privacy records"],
        {
          identity: { author: "pompom" },
        },
      )
    ).trim();
    await this.#git.run([
      "update-ref",
      "-m",
      "pompom: privacy records",
      PRIVACY_REF,
      commit,
      head ?? ZERO,
    ]);
  }

  /** Record a commit just made. */
  /**
   * Record a commit just made. `saved` holds how private each file was when it was saved, which
   * stands if stricter than how it reads now, so settings changed meanwhile cannot weaken it.
   */
  async recordNow(
    commit: string,
    moves?: [string, string][],
    saved?: Map<string, Privacy>,
  ): Promise<void> {
    const record = await this.classify(commit);
    for (const [path, f] of Object.entries(record.files)) {
      const then = saved?.get(path);
      if (then) f.p = stricter(f.p, then);
    }
    if (moves?.length) record.moves = moves;
    await this.write([[commit, record]]);
  }

  /**
   * Where a path at a revision lives at the tip, following the moves Pompom recorded since. Null
   * when that cannot be told for sure: the file was deleted without a recorded move (even if a file
   * of the same name came back later, which may be another note), a recorded move is ambiguous, or
   * nothing is there at the end.
   */
  /**
   * History from the tip, read once and kept while the tip stays: each commit's recorded moves, the
   * files it deleted, changed and touched, and the files at the tip. Following many versions' moves
   * (the quotation check) then needs no git per version.
   */
  #history:
    | {
        tip: string;
        records: string | null;
        commits: Map<
          string,
          {
            moves: [string, string][];
            deleted: Set<string>;
            modified: Set<string>;
            touched: Set<string>;
          }
        >;
        atTip: Set<string>;
        later: Map<string, string[]>;
      }
    | undefined;

  /** Moves already read, by the record blobs they came from. */
  #movesRead = new Map<string, [string, string][]>();

  /**
   * The moves a commit's records say it made. A blob's name is its content, so what was read once
   * stands for good: a new tip reads only the records it has not seen, where reading every one
   * again cost a git process per commit after each save. A blob that could not be read is tried
   * again next time.
   */
  async #movesOf(blobs: string[] | undefined): Promise<[string, string][]> {
    if (!blobs?.length) return [];
    const key = blobs.join(" ");
    const kept = this.#movesRead.get(key);
    if (kept) return kept;
    const records = await Promise.all(blobs.map((b) => readRecordBlob(this.#git, b)));
    const moves = joinRecords(records)?.moves ?? [];
    if (records.every(Boolean)) this.#movesRead.set(key, moves);
    return moves;
  }

  /**
   * Called once at the start of a pass over many versions: records changed with the tip left
   * alone (a late record, one corrected) make the history held for that tip read again. Once a
   * pass, since asking git for each version would be a process per version.
   */
  async recheckRecords(): Promise<void> {
    if (this.#history && this.#history.records !== (await this.#head())) this.#history = undefined;
  }

  async #historyAt(tip: string) {
    if (this.#history?.tip === tip) return this.#history;
    // The records moved while this was read: read them again. If they will not hold still, no
    // answer: the last reading may be the very one just corrected, and the caller would keep it.
    for (let i = 0; i < 3; i++) {
      const built = await this.#buildHistory(tip);
      if (built.records === (await this.#head())) {
        this.#history = built;
        return built;
      }
    }
    throw new RecordsUnsettled();
  }

  async #buildHistory(tip: string) {
    const records = await this.#head();
    const commits = new Map<
      string,
      {
        moves: [string, string][];
        deleted: Set<string>;
        modified: Set<string>;
        touched: Set<string>;
      }
    >();
    const listing = await this.#map();
    const log = (
      await this.#git.run(["log", "--format=%x01%H", "--name-status", "--no-renames", "-z", tip])
    ).out.toString("utf8");
    for (const chunk of log.split("\x01")) {
      if (!chunk) continue;
      const parts = chunk.split("\0").map((x) => x.replace(/^\n+/, ""));
      const hash = parts[0] as string;
      const entry = {
        moves: [] as [string, string][],
        deleted: new Set<string>(),
        modified: new Set<string>(),
        touched: new Set<string>(),
      };
      for (let i = 1; i + 1 < parts.length; i += 2) {
        const status = parts[i] as string;
        const file = parts[i + 1] as string;
        if (!status || !file) continue;
        entry.touched.add(file);
        if (status.startsWith("D")) entry.deleted.add(file);
        if (status.startsWith("M")) entry.modified.add(file);
      }
      entry.moves = await this.#movesOf(listing.get(hash));
      commits.set(hash, entry);
    }
    const atTip = new Set(
      (await this.#git.run(["ls-tree", "-r", "-z", "--name-only", tip])).out
        .toString("utf8")
        .split("\0")
        .filter(Boolean),
    );
    return { tip, records, commits, atTip, later: new Map<string, string[]>() };
  }

  /** `#followMoves`, from history read once: the same rules, without git per version. */
  async #followMovesFast(path: string, rev: string, tip: string): Promise<string | null> {
    const h = await this.#historyAt(tip);
    let later = h.later.get(rev);
    if (!later) {
      later = (await this.#git.text(["rev-list", "--reverse", `${rev}..${tip}`]))
        .split("\n")
        .filter(Boolean);
      h.later.set(rev, later);
    }
    let at = path;
    for (const c of later) {
      const e = h.commits.get(c);
      if (!e) return this.#followMoves(path, rev, tip);
      const moves = e.moves.filter(([from]) => from === at);
      if (moves.length > 1) return null;
      const move = moves[0];
      if (move) at = move[1];
      else if (e.deleted.has(at)) return null;
      // Changed alongside another file, with no recorded move: continuity cannot be shown.
      else if (e.modified.has(at) && [...e.touched].some((t) => t !== at)) return null;
    }
    return h.atTip.has(at) ? at : null;
  }

  async #followMoves(path: string, rev: string, tip: string): Promise<string | null> {
    const later = (await this.#git.text(["rev-list", "--reverse", `${rev}..${tip}`]))
      .split("\n")
      .filter(Boolean);
    const deletions = new Map<string, Set<string>>();
    const deletedIn = async (p: string) => {
      let set = deletions.get(p);
      if (!set) {
        set = new Set(
          (
            await this.#git.text([
              "log",
              "--format=%H",
              "--no-renames",
              "--diff-filter=D",
              `${rev}..${tip}`,
              "--",
              p,
            ])
          )
            .split("\n")
            .filter(Boolean),
        );
        deletions.set(p, set);
      }
      return set;
    };
    // A commit that changes the path and adds another file, with no recorded move, may be a move
    // made outside Pompom with a new file put where the note was: not known to be the same note.
    const swaps = new Map<string, Set<string>>();
    const swappedIn = async (p: string) => {
      let set = swaps.get(p);
      if (!set) {
        set = new Set();
        const changed = (
          await this.#git.text([
            "log",
            "--format=%H",
            "--no-renames",
            "--diff-filter=M",
            `${rev}..${tip}`,
            "--",
            p,
          ])
        )
          .split("\n")
          .filter(Boolean);
        for (const c of changed) {
          // Any other file changed or added alongside it, with no recorded move, could hold the
          // note now (a move over an existing file and a new one put in its place shows only
          // changes): continuity cannot be shown.
          const touched = (
            await this.#git.text([
              "diff-tree",
              "-r",
              "--no-renames",
              "--no-commit-id",
              "--name-only",
              c,
            ])
          )
            .split("\n")
            .filter(Boolean);
          if (touched.some((t) => t !== p)) set.add(c);
        }
        swaps.set(p, set);
      }
      return set;
    };
    let at = path;
    for (const c of later) {
      const moves = ((await this.read(c))?.moves ?? []).filter(([from]) => from === at);
      if (moves.length > 1) return null;
      const move = moves[0];
      if (move) at = move[1];
      else if ((await deletedIn(at)).has(c) || (await swappedIn(at)).has(c)) return null;
    }
    const there = await this.#git.run(["cat-file", "-e", `${tip}:${at}`], { ok: [0, 1, 128] });
    return there.code === 0 ? at : null;
  }

  /**
   * Give every commit on the branch that has no record one now, from the commit itself, marked
   * late: history from before records existed, commits made outside Pompom, and a crash between a
   * commit and its record. Oldest first, in batches.
   */
  async fill(tip: string, since?: string, evidence?: LateEvidence): Promise<number> {
    const range = since ? [`${since}..${tip}`] : [tip];
    const all = (await this.#git.text(["rev-list", "--reverse", ...range]))
      .split("\n")
      .filter(Boolean);
    const have = await this.#map();
    const missing = all.filter((c) => !have.has(c));
    for (let i = 0; i < missing.length; i += 200) {
      const batch: [string, PrivacyRecord][] = [];
      for (const c of missing.slice(i, i + 200)) {
        const record = await this.classify(c, true);
        const known = evidence ? await evidence(c) : "none";
        // Lost: Pompom made it but its marks did not survive; nothing in it can be called public.
        if (known === "lost")
          for (const f of Object.values(record.files)) f.p = stricter(f.p, "unknown");
        else if (known !== "none")
          for (const [path, f] of Object.entries(record.files)) {
            const then = known.get(path);
            if (then) f.p = stricter(f.p, then);
          }
        batch.push([c, record]);
      }
      await this.write(batch);
    }
    return missing.length;
  }

  /**
   * How private a path was at a revision, the stricter of then and now. Then: the record of the
   * commit that saved that version, or unknown if it has none. Now: the note it became, found by its
   * id where it has one, else by the moves Pompom recorded; unknown if neither leads anywhere.
   */
  /**
   * The parts of a past version's privacy that do not change as notes do: how private it was when
   * saved, and how to find its note now (by id, or the path its moves lead to). `versionPrivacy`
   * joins them with how private that note is now.
   */
  async versionFacts(
    path: string,
    rev: string,
    tip: string,
    /**
     * `savedIn`: the commit that saved this version, when the caller knows it changed the path.
     * `record`: that commit's record as `read(savedIn)` gave it, when the caller has read it once
     * for all the files the commit saved (a first commit can hold every note in the vault).
     */
    o: { savedIn?: string; record?: PrivacyRecord | null } = {},
  ): Promise<{ was: Privacy; id?: string; current: string | null }> {
    if (inPrivateFolder(path)) return { was: "private", current: null };
    const saved =
      o.savedIn ??
      (
        await this.#git.run(["log", "-1", "--format=%H", "--no-renames", rev, "--", path], {
          ok: [0, 128],
        })
      ).out
        .toString()
        .trim();
    const record =
      o.savedIn !== undefined && "record" in o
        ? (o.record ?? null)
        : saved
          ? await this.read(saved)
          : null;
    const entry = record?.files[path];
    const was: Privacy = entry?.p ?? "unknown";
    if (entry?.id) return { was, id: entry.id, current: null };
    return { was, current: await this.#followMovesFast(path, rev, tip) };
  }

  async versionPrivacy(path: string, rev: string, tip: string, now: NowLookup): Promise<Privacy> {
    if (inPrivateFolder(path)) return "private";
    const saved = (
      await this.#git.run(["log", "-1", "--format=%H", "--no-renames", rev, "--", path], {
        ok: [0, 128],
      })
    ).out
      .toString()
      .trim();
    const record = saved ? await this.read(saved) : null;
    const entry = record?.files[path];
    const then: Privacy = entry?.p ?? "unknown";
    // A note with an id is found only by it: if no note has that id now, it is unknown where it
    // went, and a note that took its path may be another.
    const current = entry?.id
      ? (now.pathOfId(entry.id) ?? null)
      : await this.#followMoves(path, rev, tip);
    const nowPrivacy: Privacy =
      current === null ? "unknown" : (now.privacyAt(current) ?? "unknown");
    return stricter(then, nowPrivacy);
  }
}

/**
 * Join two diverged sets of privacy records, as a restore finds them: every commit either knows,
 * and where both describe a file, the stricter mark. Returns the joined notes commit.
 */
export async function mergePrivacyRecords(git: Git, ours: string, theirs: string): Promise<string> {
  const a = (await listRecords(git, ours)).map;
  const b = (await listRecords(git, theirs)).map;
  const lines: string[] = [];
  for (const commit of new Set([...a.keys(), ...b.keys()])) {
    const blobs = [...new Set([...(a.get(commit) ?? []), ...(b.get(commit) ?? [])])];
    let blob = blobs[0] as string;
    if (blobs.length > 1) {
      const joined = joinRecords(await Promise.all(blobs.map((x) => readRecordBlob(git, x))));
      if (!joined) continue;
      blob = writeBlob(git.gitDir, Buffer.from(JSON.stringify(joined)));
    }
    lines.push(`100644 blob ${blob}\t${commit}`);
  }
  const tree = (await git.run(["mktree", "-z"], { input: `${lines.join("\0")}\0` })).out
    .toString()
    .trim();
  return (
    await git.text(
      [
        "commit-tree",
        tree,
        "-p",
        ours,
        "-p",
        theirs,
        "-m",
        "Privacy records, joined after a restore",
      ],
      { identity: { author: "pompom" } },
    )
  ).trim();
}
