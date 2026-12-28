// An agent's saves in a row, and which of the blocks they left still stand in a note: what the margin
// marks until each is looked at, and what its Put it back takes back (17 December 2026). A run is
// compared with the checkpoint before it, so the user's words from before it are never taken.

import { type BlockChange, type DiffBlock, diffNotes } from "../history/diff.ts";
import type { Checkpoint } from "../history/history.ts";
import type { Context } from "./context.ts";
import { recordedAt, settingsAt } from "./property-put-back.ts";

/** The most of a version that is read, in bytes. */
const LARGEST_VERSION = 400_000;
/** A block's earlier text is sent and put back only up to this many characters. */
export const KEPT = 4000;
/** How many runs' answers, and versions, are kept between asks. */
const RUNS_KEPT = 300;
const VERSIONS_KEPT = 60;
const TEXTS_KEPT = 200;
/** Saves not yet in a checkpoint that are looked through for an agent's. */
const OPEN = 8;

/** Checkpoints name authors for display ("You", "Another app"); saves use the plain names. */
export const isAgentName = (author: string) =>
  !["you", "another app", "pompom"].includes(author.toLowerCase());

/** Until where a run goes: its last checkpoint, or the saves not in one yet. */
export type Until = string;
/** For saves not in a checkpoint yet, with the first one's number: those saves and no later ones. */
export const openSaves = (first: number): Until => `open:${first}`;
const isOpen = (until: Until) => until.startsWith("open:");

export interface Run {
  author: string;
  /** The checkpoint before it. */
  prev: { commit: string; at: number };
  until: Until;
  /** Its checkpoints. */
  commits: string[];
}

/** What a change did to a block, and the block before it (null when added, moved, or too long). */
export interface Was {
  kind: "added" | "changed" | "moved";
  before: string | null;
}
export function wasOf(b: Extract<BlockChange, { type: "added" | "changed" | "moved" }>): Was {
  // A block that only moved is reported as moved, with nothing to put back.
  const kind =
    b.type === "added"
      ? ("added" as const)
      : b.type === "moved" && !b.parts?.length
        ? ("moved" as const)
        : ("changed" as const);
  const was = b.type === "added" ? null : b.before.text;
  return { kind, before: kind !== "moved" && was !== null && was.length <= KEPT ? was : null };
}

/**
 * A block a run left. `twin` tells apart the blocks with the same words it left, empty for one alone:
 * the words just above, so one written later higher up never takes an id already looked at.
 */
export interface Left {
  text: string;
  line: number;
  twin: string;
  was: Was;
  /**
   * Why whose it is cannot be sure enough for a put-back: `twice`, its words stood more than once in
   * the note at some time since; `soon`, saves after it are still to be followed. Once set it stays.
   */
  unsure?: "twice" | "soon";
}
export interface Standing extends Left {
  /** The block in the note now. */
  after: DiffBlock;
}

interface VersionRead {
  bytes: Buffer | null | "big";
  settings: Buffer | null | "unknown";
  recorded: "private" | undefined;
}
const versions = new Map<string, VersionRead>();
const runsLeft = new Map<string, Left[]>();
const keep = <T>(kept: Map<string, T>, id: string, value: T, most: number) => {
  kept.set(id, value);
  if (kept.size > most) kept.delete(kept.keys().next().value as string);
  return value;
};

/** A note at a checkpoint, with the settings and the privacy it had then, read once. */
export async function versionAt(ctx: Context, path: string, commit: string): Promise<VersionRead> {
  const id = `${ctx.vault().root}\u0000${commit}\u0000${path}`;
  const kept = versions.get(id);
  if (kept) return kept;
  const read = {
    bytes: await ctx.history().showWithin(commit, path, LARGEST_VERSION),
    settings: await settingsAt(ctx, commit),
    recorded: await recordedAt(ctx, path, commit),
  };
  // What could not be read is asked for again, never kept; "private" may be that too (recordedAt).
  return read.settings === "unknown" || read.recorded
    ? read
    : keep(versions, id, read, VERSIONS_KEPT);
}

/** A save's content, the note as it stood before it: null when it was not there, or too big. */
const before = (ctx: Context, v: { id: number; hash: string | null } | undefined) => {
  const bytes = v?.hash ? ctx.writer().records.contentWithin(v.id, LARGEST_VERSION) : null;
  return bytes === "big" || bytes === null ? null : bytes.toString("utf8");
};

/**
 * An agent's saves after the last checkpoint with nobody's before them: whose, the note then, and
 * the note after each save that followed them, but for the last, which is the note as it is now.
 */
export function openRun(
  ctx: Context,
  path: string,
  text: string,
): { author: string; text: string; later: string[]; until: Until; more: boolean } | null {
  const { rows, more } = ctx.writer().records.openVersions(path, OPEN);
  const author = rows[0]?.author;
  if (author === undefined || !isAgentName(author)) return null;
  const until = openSaves(rows[0]?.id as number);
  const end = rows.findIndex((r) => r.author !== author);
  if (end < 0) return more ? null : { author, text, later: [], until, more };
  // Each row holds the note before its save: the next author's, the note as the agent left it.
  const left = before(ctx, rows[end]);
  if (left === null) return null;
  const later = rows.slice(end + 1).map((r) => before(ctx, r) ?? "");
  return { author, text: left, later: [...later, ...(more ? [] : [text])], until, more };
}

/**
 * What an agent's save not yet in a checkpoint found where it wrote, when someone else's save waits
 * before it: the block's words now, and those that stood there. The checkpoint is older than that save, so a
 * put-back from it would take those words too (Codex review, 17 December 2026).
 */
export function openBefore(
  ctx: Context,
  path: string,
  text: string,
): Map<string, Set<string>> | "all" {
  const { rows, more, othersAfter } = ctx.writer().records.openVersions(path, OPEN);
  const out = new Map<string, Set<string>>();
  const first = rows.findIndex((r) => !isAgentName(r.author));
  // An agent's save further on than is looked at: not known which block it wrote.
  if (othersAfter) return "all";
  if (first < 0) return out;
  for (let i = first + 1; i < rows.length; i++) {
    if (!isAgentName(rows[i]?.author ?? "")) continue;
    const next = rows[i + 1];
    const after = next ? before(ctx, next) : more ? null : text;
    if (after === null) continue;
    for (const b of diffNotes(before(ctx, rows[i]) ?? "", after).blocks)
      if (b.type === "changed") {
        // Blocks that end with the same words, and two saves on one block, are not told apart: all
        // that stood there must be as the put-back says.
        const was = [b.before.text, ...(out.get(b.before.text) ?? [])];
        out.set(b.after.text, new Set([...(out.get(b.after.text) ?? []), ...was]));
      }
  }
  return out;
}

/**
 * The agents' runs in a note's story, the newest first: saves since `since` (in milliseconds) that
 * come after the place `seenAt` in the log (-1 for none), at most `most`.
 */
export function runsIn(
  log: Checkpoint[],
  open: { author: string; until: Until } | null,
  since: number,
  seenAt: number,
  most: number,
): Run[] {
  const out: Run[] = [];
  const end = seenAt < 0 ? log.length : seenAt;
  let i = 0;
  let author = open?.author;
  while (out.length < most) {
    const commits: string[] = [];
    if (author === undefined) {
      while (i < end && !isAgentName(log[i]?.author ?? "")) i++;
      author = log[i]?.author;
      if (i >= end || author === undefined) break;
    }
    const until = out.length === 0 && i === 0 && open ? open.until : log[i]?.commit;
    while (i < end && log[i]?.author === author && (log[i] as Checkpoint).at >= since)
      commits.push((log[i++] as Checkpoint).commit);
    const prev = log[i];
    // The note's own beginning, or past what the log reaches: nothing to compare with.
    if (!prev || !until) break;
    if (commits.length || isOpen(until))
      out.push({ author, prev: { commit: prev.commit, at: prev.at }, until, commits });
    author = undefined;
    if (prev.at < since) break;
  }
  return out;
}

/**
 * Tells blocks with the same words apart: by the block above each, or, where that is the same too, by
 * the whole note the saves left and its line there. So none is ever told by its order, which another
 * written beside it would change: a mark looked at may come back, one not looked at is never hidden.
 */
function nameTwins(left: Left[], after: string) {
  const count = new Map<string, number>();
  const more = (key: string) => count.set(key, (count.get(key) ?? 0) + 1);
  for (const l of left) more(l.text);
  if (count.size === left.length) return;
  const twins = left.filter((l) => count.get(l.text) !== 1);
  const above = new Map<number, string>();
  let last = "";
  for (const b of blocksOf(after)) {
    above.set(b.lines.from, last);
    last = b.text;
  }
  const under = (l: Left) => `under\u0000${above.get(l.line) ?? ""}`;
  count.clear();
  for (const l of twins) more(`${l.text}\u0000${under(l)}`);
  for (const l of twins)
    l.twin =
      count.get(`${l.text}\u0000${under(l)}`) === 1
        ? under(l)
        : `after\u0000${l.line}\u0000${after}`;
}

/** A version's blocks, each with its words, in order. */
const blocksOf = (text: string) =>
  diffNotes("", text).blocks.flatMap((b) => (b.type === "added" ? [b.after] : []));

const textsKept = new Map<string, string>();
/** A note's words at a checkpoint, for following a block through them; null when not read. */
async function wordsAt(ctx: Context, path: string, commit: string): Promise<string | null> {
  const id = `${ctx.vault().root}\u0000${commit}\u0000${path}`;
  const kept = textsKept.get(id);
  if (kept !== undefined) return kept;
  const bytes = await ctx.history().showWithin(commit, path, LARGEST_VERSION);
  return bytes === "big" ? null : keep(textsKept, id, bytes?.toString("utf8") ?? "", TEXTS_KEPT);
}

/** What a run left, and where it stood at the newest checkpoint it was followed to. */
const followed = new Map<string, { to: string; left: Left[]; read: number }>();

/**
 * What a run left that still stands in the note now, followed through every checkpoint and save
 * since: words taken out and written again later are whoever wrote them last, so a mark never goes to
 * them, nor does a put-back take them (Codex review, 17 December 2026). `log`: the newest first.
 */
export async function standingOf(
  ctx: Context,
  path: string,
  text: string,
  log: Checkpoint[],
  run: Pick<Run, "prev" | "until">,
  blocks: DiffBlock[],
): Promise<{ standing: Standing[]; read: number } | null> {
  const got = await leftBy(ctx, path, text, run);
  if (!got) return null;
  let { left, text: then, read } = got;
  const later: string[] = [];
  let soon = false;
  if (isOpen(run.until)) {
    const open = openRun(ctx, path, text);
    later.push(...(open?.later ?? []));
    soon = open?.more ?? false;
  } else {
    const id = `${ctx.vault().root}\u0000${run.prev.commit}\u0000${run.until}\u0000${path}`;
    const known = followed.get(id);
    let at = known ? log.findIndex((c) => c.commit === known.to) : -1;
    if (known && at >= 0) {
      left = known.left;
      then = (await wordsAt(ctx, path, known.to)) ?? then;
    } else at = log.findIndex((c) => c.commit === run.until);
    if (at < 0) return null;
    for (let i = at - 1; i >= 0 && left.length; i--) {
      const next = await wordsAt(ctx, path, (log[i] as Checkpoint).commit);
      if (next === null) return null;
      const step = carried(left, then, next);
      left = step.left;
      read += step.read;
      then = next;
    }
    const to = log[0]?.commit;
    if (to) keep(followed, id, { to, left, read: 0 }, RUNS_KEPT);
    // The saves not in a checkpoint yet: each row holds the note before it.
    const { rows, more } = ctx.writer().records.openVersions(path, OPEN);
    soon = more;
    later.push(...rows.slice(1).map((r) => before(ctx, r) ?? ""));
  }
  for (const next of later) {
    if (!left.length) break;
    if (next === then) continue;
    const step = carried(left, then, next);
    left = step.left;
    read += step.read;
    then = next;
  }
  const standing = standingNow(left, then, blocks, text).map((s): Standing => {
    const unsure =
      s.unsure ??
      (twice(then, s.text) || twice(text, s.text) ? "twice" : soon ? "soon" : undefined);
    return unsure ? { ...s, unsure } : s;
  });
  return { standing, read };
}

/**
 * Whether a block's words stand as whole lines at more than one place in a text. Blank lines and the
 * line ending at the note's end are not counted: the same sentence as the last line has none.
 */
export function twice(text: string, block: string): boolean {
  const words = block.trim();
  if (!words) return true;
  let seen = false;
  for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + 1)) {
    const starts = /(?:^|\n)[ \t]*$/.test(text.slice(Math.max(0, at - 80), at));
    const ends = /^[ \t]*(?:\r?\n|$)/.test(text.slice(at + words.length, at + words.length + 80));
    if (!starts || !ends) continue;
    if (seen) return true;
    seen = true;
  }
  return false;
}

/** Those blocks in the version after, at their lines there; `read`, the characters compared. */
function carried(left: Left[], then: string, next: string): { left: Left[]; read: number } {
  let pairs: Map<number, DiffBlock> | undefined;
  let read = 0;
  const out = left.flatMap((l): Left[] => {
    const at = next.indexOf(l.text);
    if (at < 0) return [];
    // At one place in both: the same block, wherever it went.
    if (!twice(then, l.text) && !twice(next, l.text))
      return [{ ...l, line: next.slice(0, at).split("\n").length }];
    if (!pairs) {
      pairs = follow(then, next, blocksOf(next));
      read += then.length + next.length;
    }
    const b = pairs.get(l.line);
    return b?.text === l.text ? [{ ...l, line: b.lines.from, unsure: "twice" }] : [];
  });
  return { left: out, read };
}

/** What a run left, worked out once for checkpoints; null when a version is too big to compare. */
export async function leftBy(
  ctx: Context,
  path: string,
  text: string,
  run: Pick<Run, "prev" | "until">,
): Promise<{ left: Left[]; text: string; read: number } | null> {
  const then = (await versionAt(ctx, path, run.prev.commit)).bytes;
  let after: string;
  if (isOpen(run.until)) {
    const open = openRun(ctx, path, text);
    if (open?.until !== run.until) return null;
    after = open.text;
  } else {
    const b = (await versionAt(ctx, path, run.until)).bytes;
    if (b === "big") return null;
    after = b?.toString("utf8") ?? "";
  }
  if (then === "big") return null;
  const id = `${ctx.vault().root}\u0000${run.prev.commit}\u0000${run.until}\u0000${path}`;
  const kept = isOpen(run.until) ? undefined : runsLeft.get(id);
  if (kept) return { left: kept, text: after, read: 0 };
  const was = then?.toString("utf8") ?? "";
  const left = diffNotes(was, after).blocks.flatMap((b): Left[] => {
    if (b.type !== "added" && b.type !== "changed") return [];
    return [{ text: b.after.text, line: b.after.lines.from, twin: "", was: wasOf(b) }];
  });
  nameTwins(left, after);
  if (!isOpen(run.until)) keep(runsLeft, id, left, RUNS_KEPT);
  return { left, text: after, read: was.length + after.length };
}

/** Which block of the version after each block of the one before is, by the line it starts on. */
function follow(then: string, text: string, now: DiffBlock[]): Map<number, DiffBlock> {
  const gone = new Set<number>();
  const came = new Set<number>();
  const pairs = new Map<number, DiffBlock>();
  for (const b of diffNotes(then, text).blocks) {
    if (b.type !== "added") gone.add(b.before.lines.from);
    if (b.type !== "removed") came.add(b.after.lines.from);
    if (b.type === "moved" && !b.parts?.length) pairs.set(b.before.lines.from, b.after);
  }
  // What no change names stayed, in the same order in both.
  const stayed = blocksOf(then).filter((b) => !gone.has(b.lines.from));
  const stays = now.filter((b) => !came.has(b.lines.from));
  if (stayed.length === stays.length)
    for (const [i, b] of stayed.entries()) pairs.set(b.lines.from, stays[i] as DiffBlock);
  return pairs;
}

/**
 * Which of those blocks still stand in the note as it is now. Words found once in both are the same
 * block; words found more often are followed through the change between the two, so the same
 * paragraph written by someone else elsewhere in the note is never taken for the agent's.
 */
export function standingNow(
  left: Left[],
  then: string,
  now: DiffBlock[],
  text: string,
): Standing[] {
  if (!left.length) return [];
  const byText = new Map<string, DiffBlock[]>();
  for (const b of now) {
    const same = byText.get(b.text);
    if (same) same.push(b);
    else byText.set(b.text, [b]);
  }
  // Words that stand at one place in that version are one block: no need to read its blocks for it.
  let pairs: Map<number, DiffBlock> | undefined;
  return left.flatMap((l): Standing[] => {
    const here = byText.get(l.text);
    if (!here) return [];
    if (here.length === 1 && !twice(then, l.text)) return [{ ...l, after: here[0] as DiffBlock }];
    pairs ??= follow(then, text, now);
    const after = pairs.get(l.line);
    return after?.text === l.text ? [{ ...l, after }] : [];
  });
}

/** The note's blocks as they stand now. */
export const blocksNow = blocksOf;
