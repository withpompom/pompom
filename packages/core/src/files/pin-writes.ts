// Adding, removing and ordering pins (docs/at-hand-tab-plan.md, section 2). The order of each run
// is the order of its file: public pins in `pompom.yaml`, private pins in `Private/pins.yaml`, the
// public run first. A move names pins, never places, and is retried here in core on a changed
// file, so the screen and the terminal behave alike. A caller without access to Private sees and
// changes the public run alone, writes `pompom.yaml` alone, and is never told whether private pins
// exist: a hidden path answers exactly as a missing one.

import { CommandError } from "../commands/registry.ts";
import type { SearchIndex } from "../search/store.ts";
import type { Vault } from "../vault/vault.ts";
import type { VaultWriter } from "../write/writer.ts";
import { WriteConflict } from "../write/writer.ts";
import { unsafe } from "./fresh.ts";
import {
  type Pins,
  type PinView,
  pinSide,
  pinsOps,
  readPinSnapshot,
  reconciledPins,
} from "./pins.ts";
import { folderState, listPins } from "./tree.ts";

export interface PinWriteDeps {
  index: SearchIndex;
  writer: VaultWriter;
  author: string;
  /** Without access to Private: the public run alone, `pompom.yaml` alone. */
  restricted: boolean;
}

type Run = "public" | "private";

/** How many times a change is tried again when a pin file changed underneath it. */
const RETRIES = 3;

/**
 * Whether a folder or file is public by notes read now, not by the index alone, which may not have
 * caught up with a note turned private (Codex, 7 November 2026). A folder: one of its notes the
 * index calls public is public by its words, or it holds no notes and the index shows it public.
 * A file: every note linking it still the one the index read (`referrersCurrent`), and the index
 * then calling it public. Fails closed.
 */
export function freshlyPublic(
  index: SearchIndex,
  vault: Vault,
  path: string,
  o: {
    beyondRead?: "hide" | "trust";
    /** For a reader without the grant: a PDF or picture never goes (`staysHere`). */
    leaving?: boolean;
  } = {},
): boolean {
  const db = index.db;
  const confirmed = (rows: { path: string }[]) => {
    const paths = rows.map((r) => r.path).filter((p) => index.privacyOf(p) === "public");
    const bad = unsafe(index, vault, paths);
    return paths.some((p) => !bad.has(p));
  };
  if (db.prepare("select 1 from folders where path = ?").get(path)) {
    if (folderState(index, path, "public") !== "shown") return false;
    const notes = db
      .prepare("select path from notes where folder = ? or (folder >= ? and folder < ?) limit 200")
      .all(path, `${path}/`, `${path}0`) as { path: string }[];
    return notes.length === 0 || confirmed(notes);
  }
  if (db.prepare("select 1 from files where path = ?").get(path)) {
    // Every note linking it as the index read it (one not current: not shown until the index has
    // read it), then the index's own judgement asked: a saved answer's links count for nothing, an app's note in
    // `Agents/` is never evidence that it is public, as the index judges (docs/decisions.md, 6
    // December 2026). More notes link it than are read: not shown, except where it only shapes a
    // link's form (Files' namesakes), which goes by the index as before.
    // The budget first, so a file thousands of notes link costs no more than the notes a check
    // reads (Codex recheck of design (a'), finding 7).
    const { state } = index.referrersCurrent(path);
    if (state === "over")
      return o.beyondRead === "trust" && index.attachmentPrivacy(path) === "public";
    if (state === "stale") return false;
    return (o.leaving ? index.attachmentLeaving(path) : index.attachmentPrivacy(path)) === "public";
  }
  return false;
}

/** A pin's name in a message: a note's title, or the last part of its path. */
function nameOf(index: SearchIndex, path: string): string {
  const row = index.db.prepare("select title, icon from notes where path = ?").get(path) as
    | { title: string; icon: string | null }
    | undefined;
  return row?.title ?? path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
}

/** The missing answer, the same for a path that is not there and one this caller may not see. */
const missing = (name: string) => new CommandError("not_found", `No note called "${name}".`);

/**
 * Run `attempt` (given its try number), again from a fresh reading of the pin files when one
 * changed underneath it (another tab, a hand edit, another setting saved), with no message, up to
 * three more times; then refused.
 */
function retried<T>(attempt: (n: number) => T): T {
  for (let n = 0; n <= RETRIES; n++) {
    try {
      return attempt(n);
    } catch (error) {
      if (!(error instanceof WriteConflict)) throw error;
    }
  }
  throw new CommandError("conflict", "The pins kept changing; try again.");
}

/** What this caller may see of the pins now, with the runs it may change. */
interface Reading {
  snap: ReturnType<typeof readPinSnapshot>;
  /** The runs as listed: each path once. For a restricted caller, the public file as it is. */
  runs: Pins;
  /** For a restricted caller, the public pins it may see; every pin otherwise. */
  visible: Set<string>;
  runOf: (path: string) => Run | null;
}

function reading(deps: PinWriteDeps): Reading {
  const w = deps.writer;
  const snap = readPinSnapshot(w, { publicOnly: deps.restricted });
  const view: PinView = { index: deps.index, vault: w.vault };
  if (deps.restricted) {
    // Only the public file, as it is: never a path from the private file, never tidied across.
    const visible = new Set(listPins(deps.index, w.vault, "public").map((p) => p.path));
    const runs = { public: snap.pins.public, private: [] };
    return {
      snap,
      runs,
      visible,
      runOf: (p) => (visible.has(p) && snap.pins.public.includes(p) ? "public" : null),
    };
  }
  // Each pin on the side its privacy gives now, judged on every attempt, so a pin made private
  // meanwhile is never moved or answered as public (Codex, 7 November 2026); the write that follows
  // tidies the files to match.
  const runs = reconciledPins(view, snap);
  return {
    snap,
    runs,
    visible: new Set([...runs.public, ...runs.private]),
    runOf: (p) =>
      runs.public.includes(p) ? "public" : runs.private.includes(p) ? "private" : null,
  };
}

/** The lists to write: the changed run, and for a restricted caller the private file untouched. */
function nextPins(deps: PinWriteDeps, r: Reading, run: Run, list: string[]): Pins {
  if (deps.restricted) return { public: list, private: r.snap.pins.private };
  return run === "public"
    ? { public: list, private: r.runs.private }
    : { public: r.runs.public, private: list };
}

const notPinned = (index: SearchIndex, path: string, n: number) =>
  new CommandError(
    "not_found",
    n === 0
      ? `${nameOf(index, path)} is not pinned.`
      : `${nameOf(index, path)} is no longer pinned.`,
  );

const changedRun = (index: SearchIndex, path: string, run: Run) =>
  new CommandError(
    "conflict",
    `${nameOf(index, path)} is now ${run}, so it moved to the ${run} pins.`,
  );

const otherRun = (index: SearchIndex, path: string, run: Run, anchor: string) =>
  new CommandError(
    "usage",
    `${nameOf(index, path)} is ${run}, so it goes among the ${run} pins, not below ${nameOf(index, anchor)}.`,
    // So a screen that placed it by a drop can put it first in its own run instead, and tell this
    // refusal from any other (a missing anchor, a file that keeps changing).
    { reason: "other-run" },
  );

/** `list` with `path` placed below `below`, or first when there is none. */
function placed(list: string[], path: string, below: string | null): string[] {
  const rest = list.filter((p) => p !== path);
  const at = below === null ? 0 : rest.indexOf(below) + 1;
  return [...rest.slice(0, at), path, ...rest.slice(at)];
}

/**
 * Pin `target` (a vault path), first in its run or below `below`, a pin of the same run, in one
 * change: a failure leaves no pin added. Anything not known to be public goes in the private run;
 * a restricted caller may pin only what is public and shown to it.
 */
export function addPin(
  deps: PinWriteDeps,
  o: {
    target: string;
    below?: string | undefined;
    /** The name as typed, for the missing answer, so a hidden target reads as a missing name. */
    asked?: string | undefined;
  },
): { pinned: string; private: boolean; durable: boolean } {
  const w = deps.writer;
  const view: PinView = { index: deps.index, vault: w.vault };
  return retried((n) => {
    const r = reading(deps);
    // Judged again on every attempt: a note is read as it is now by pinSide, and a folder or
    // file goes public only on notes read fresh.
    const run: Run =
      pinSide(view, o.target) === "public" &&
      (/\.md$/i.test(o.target) ||
        freshlyPublic(deps.index, w.vault, o.target, { leaving: deps.restricted === true }))
        ? "public"
        : "private";
    if (deps.restricted && run !== "public") throw missing(o.asked ?? o.target);
    if (r.runOf(o.target) === run || (deps.restricted && r.snap.pins.public.includes(o.target)))
      throw new CommandError("usage", "It is already pinned.");
    const below = o.below ?? null;
    if (below !== null) {
      if (below === o.target) throw new CommandError("usage", "A pin cannot go below itself.");
      const at = r.runOf(below);
      if (at === null) throw notPinned(deps.index, below, n);
      if (at !== run) throw otherRun(deps.index, o.target, run, below);
    }
    let next: Pins;
    if (deps.restricted) {
      next = { public: placed(r.snap.pins.public, o.target, below), private: r.snap.pins.private };
    } else {
      // Off the other run too: a pin has one place.
      const other: Run = run === "public" ? "private" : "public";
      const lists = { ...r.runs, [other]: r.runs[other].filter((p) => p !== o.target) } as Pins;
      next = { ...lists, [run]: placed(lists[run], o.target, below) } as Pins;
    }
    const { durable } = w.change({
      kind: "pin",
      author: deps.author,
      reason: `Pinned ${o.target}`,
      ops: pinsOps(next, r.snap),
    });
    return { pinned: o.target, private: run === "private", durable };
  });
}

/** Take a pin off, from both files (a restricted caller: from the public file, a pin it sees). */
export function removePin(deps: PinWriteDeps, o: { target: string }): { removed: string } {
  const w = deps.writer;
  return retried((n) => {
    const r = reading(deps);
    if (r.runOf(o.target) === null) throw notPinned(deps.index, o.target, n);
    const next: Pins = deps.restricted
      ? {
          public: r.snap.pins.public.filter((p) => p !== o.target),
          private: r.snap.pins.private,
        }
      : {
          public: r.runs.public.filter((p) => p !== o.target),
          private: r.runs.private.filter((p) => p !== o.target),
        };
    w.change({
      kind: "pin",
      author: deps.author,
      reason: `Unpinned ${o.target}`,
      ops: pinsOps(next, r.snap),
    });
    return { removed: o.target };
  });
}

/**
 * Move a pin below another pin of its run, or to the top of its run (`below` null), writing that
 * run's file only. Retried on a changed file after checking again that both are still pinned and
 * still in the run they were in; refused, with words, if not.
 */
export function movePin(
  deps: PinWriteDeps,
  o: { path: string; below: string | null },
): { moved: string; below: string | null; private: boolean; changed: boolean } {
  const w = deps.writer;
  if (o.below === o.path) throw new CommandError("usage", "A pin cannot go below itself.");
  let first: { run: Run; anchor: Run | null } | undefined;
  return retried((n) => {
    const r = reading(deps);
    const run = r.runOf(o.path);
    if (run === null) throw notPinned(deps.index, o.path, n);
    const anchor = o.below === null ? null : r.runOf(o.below);
    if (o.below !== null && anchor === null) throw notPinned(deps.index, o.below, n);
    if (first) {
      if (run !== first.run) throw changedRun(deps.index, o.path, run);
      if (anchor !== null && anchor !== first.anchor)
        throw changedRun(deps.index, o.below as string, anchor);
    } else first = { run, anchor };
    if (o.below !== null && anchor !== run) throw otherRun(deps.index, o.path, run, o.below);
    const now = r.runs[run];
    const list = placed(now, o.path, o.below);
    const result = { moved: o.path, below: o.below, private: run === "private" };
    if (list.every((p, i) => p === now[i])) return { ...result, changed: false };
    w.change({
      kind: "pin",
      author: deps.author,
      reason: `Moved the pin ${o.path}`,
      ops: pinsOps(nextPins(deps, r, run, list), r.snap),
    });
    return { ...result, changed: true };
  });
}
