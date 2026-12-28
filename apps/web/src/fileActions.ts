// What the Files panel does to notes and files, each through one command (`note rename`, `note move`,
// `note trash`, `attach`, `change undo`). The open note is saved first and held still by the same
// hold Move uses, so a rename or move while typing loses no word and the page follows the note.

import { CommandFailed, call } from "./api.ts";
import { orSay } from "./failLine.ts";
import { pathIn } from "./filesGroup.ts";
import { folderOf, plural, stemOf } from "./filesModel.ts";
import {
  GUIDELINES_FIXED,
  GUIDELINES_STAYED,
  GUIDELINES_TRASH,
  isGuidelines,
} from "./guidelines.ts";
import { drafts } from "./live/drafts.ts";
import { forgetKept, forgetUnder } from "./live/kept.ts";
import { newRowsGone } from "./live/newRowWatch.ts";
import {
  announceMoved,
  announceUndone,
  followFolderOnGraph,
  followOnGraph,
  holdFor,
  type Moved,
  type MoveQuestion,
  type MoveTarget,
  moveNote,
} from "./Move.tsx";
import { moveInPlace, parseRoute } from "./route.ts";
import { NAMES } from "./systemNames.ts";

/** Home after what was on screen went (docs/stale-page-plan.md, 3): Pompom's own move, in place. */
function goHome() {
  newRowsGone();
  moveInPlace("#/");
  location.hash = "#/";
}

/** The quiet line under the tree: what just happened, and how to take it back. */
export interface Notice {
  id: number;
  text: string;
  /** Takes the action back: a question to answer first, or nothing; throws a plain message if it cannot. */
  undo?: () => Promise<Notice | undefined>;
  /** A question the action needs answered first, with the button that answers it. */
  question?: {
    message: string;
    answer: string;
    run: () => Promise<Notice | undefined>;
    /** A second answer that leaves everything as it is, such as Keep it. */
    keep?: string;
  };
  /** The line is a complaint, not news. */
  problem?: boolean;
  /** The row the question is about, shown beside it so it is seen where the eye already is. */
  near?: string;
  /** Show where the action's result is: the At hand tab, for a new pin. */
  show?: () => void;
}

let counter = 0;
export const notice = (n: Omit<Notice, "id">): Notice => ({ id: ++counter, ...n });

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The folder a path is shown as in a sentence. */
export const where = (folder: string) =>
  folder === "" ? "the top of the vault" : folder.slice(folder.lastIndexOf("/") + 1);

/**
 * One change to undo, and what it moved that the page may be showing: a note, or a folder, whose
 * note on screen is found when the Undo is pressed (it may have been opened since).
 */
interface UndoStep {
  change: number;
  moved?: Moved;
  folder?: { from: string; to: string };
}

/** The note an undo will move back that the page may be showing now, if any. */
function movedBack(step: UndoStep): Moved | undefined {
  // A rename that kept the path moved nothing to follow.
  if (step.moved) return step.moved.from !== step.moved.to ? step.moved : undefined;
  const f = step.folder;
  if (!f || f.from === f.to) return undefined;
  const here = parseRoute(location.hash);
  if (here.screen !== "note" || !pathIn(here.path, f.to)) return undefined;
  return {
    from: f.from + here.path.slice(f.to.length),
    to: here.path,
    change: step.change,
    links: 0,
  };
}

/**
 * Undo one change; a privacy question when the undo would change who may see a note: asked, then
 * answered. An undone move or rename of the note on screen is held and followed back, as the
 * note's own Undo does: saved first, never asked for at the path it is leaving, and the page goes
 * where the note is again (the page stayed at a path no longer there, its requests answered 404).
 */
/** What an undo that made something private again says (nothing was asked; 23 November 2026). */
export const PRIVATE_AGAIN =
  "Undone. It is private again: kept out of Ask Pompom and notifications.";

async function undoChange(step: UndoStep, token?: string): Promise<Notice | "private" | undefined> {
  const id = step.change;
  const moved = movedBack(step);
  let release: () => void = () => {};
  try {
    if (moved) release = await held(moved.to);
  } catch (e) {
    // Its words could not be saved first: nothing is undone, and the line says so.
    return notice({ text: message(e), problem: true });
  }
  try {
    const r = await call<{ madePrivate?: number }>("change undo", {
      id,
      ...(token !== undefined ? { privacy: "accept", confirm: token } : {}),
    });
    if (moved) {
      forgetKept(moved.to);
      announceUndone(moved, release);
    } else release();
    return r.madePrivate ? "private" : undefined;
  } catch (e) {
    release();
    if (e instanceof CommandFailed && e.code === "privacy_change")
      return notice({
        text: e.message,
        question: {
          message: e.message,
          answer:
            e.data.becomes === "private"
              ? "Undo, and make it private"
              : "Undo, and it is no longer private",
          run: async () => {
            const r = await undoChange(step, e.data.token);
            return r === "private" ? notice({ text: PRIVATE_AGAIN }) : r;
          },
        },
        problem: true,
      });
    throw e;
  }
}

/**
 * Put a deletion back. A folder whose private notes would be public under today's settings asks
 * first; answering carries the token the question gave, so a changed trash refuses it.
 */
export async function restoreDeleted(
  id: string,
  token?: string,
  path?: string,
): Promise<Notice | undefined> {
  try {
    const r = await call<{ madePrivate?: number; privateThere?: number }>("trash restore", {
      id,
      // One file of the deletion alone, the rest staying in the Trash (the AGENTS note's Put it back).
      ...(path !== undefined ? { path } : {}),
      ...(token !== undefined ? { privacy: "accept", confirm: token } : {}),
    });
    // Put back into Private: nothing asked, said (23 November 2026). One file asked for by
    // name (a link's card, the AGENTS note) says so too when it was private there before: it
    // is private where it lands either way (Codex, 4 December 2026).
    const n = r.madePrivate || (path !== undefined ? (r.privateThere ?? 0) : 0);
    return n
      ? notice({
          text: `Put back. ${n === 1 ? "It is" : `${n} notes are`} private there: kept out of Ask Pompom and notifications.`,
        })
      : undefined;
  } catch (e) {
    if (e instanceof CommandFailed && e.code === "privacy_change")
      return notice({
        text: e.message,
        question: {
          message: e.message,
          answer: "Put back, and it is no longer private",
          run: () => restoreDeleted(id, e.data.token, path),
        },
        problem: true,
      });
    throw e;
  }
}

/** Undo for a set of changes, newest first, stopping at the first that is refused. */
function undoAll(steps: UndoStep[]): NonNullable<Notice["undo"]> {
  return async () => {
    let again = false;
    for (const step of [...steps].reverse()) {
      const r = await undoChange(step);
      if (r === "private") again = true;
      else if (r) return r;
    }
    return again ? notice({ text: PRIVATE_AGAIN }) : undefined;
  };
}

/** Save the open note first and hold it still while the action runs; the release frees it. */
async function held(path: string): Promise<() => void> {
  const hold = holdFor(path);
  if (hold.begin) {
    const got = await hold.begin();
    if (!got) throw new Error("Your latest edits could not be saved, so nothing was changed.");
    return got;
  }
  if (hold.beforeChange && !(await hold.beforeChange()))
    throw new Error("Your latest edits could not be saved, so nothing was changed.");
  const after = hold.afterChange;
  return () => after?.();
}

/** Rename a note: its file name and every link to it. */
export async function renameNote(path: string, name: string, title: string): Promise<Notice> {
  const next = name.replace(/\s+/g, " ").trim();
  if (next === "" || next === title) return notice({ text: "Nothing to rename." });
  const release = await held(path);
  try {
    const r = await call<{
      from: string;
      to: string;
      change: number;
      updated: { links: number }[];
    }>("note rename", { note: path, name: next });
    forgetKept(r.from);
    const moved: Moved = {
      from: r.from,
      to: r.to,
      change: r.change,
      links: r.updated.reduce((n, u) => n + u.links, 0),
    };
    announceMoved(moved, release);
    // A rename that kept the path ends the hold here.
    if (r.to === path) release();
    return notice({
      text: `Renamed ${title} to ${stemOf(r.to.slice(r.to.lastIndexOf("/") + 1))}`,
      undo: undoAll([{ change: r.change, moved }]),
    });
  } catch (e) {
    release();
    throw e;
  }
}

export interface Item {
  path: string;
  title: string;
}

/** What a run of moves came to: the notice, or the question that stopped it. */
export async function moveNotes(
  items: Item[],
  folder: string,
  started: Moved[] = [],
  target: Partial<MoveTarget> = {},
  stayed = false,
): Promise<Notice> {
  // The AGENTS note among them stays where AI tools look; the others move, and the notice says
  // why it stayed (docs/agent-guidelines-plan.md, section 4).
  if (items.some((i) => isGuidelines(i.path))) {
    const others = items.filter((i) => !isGuidelines(i.path));
    if (others.length === 0) return notice({ text: GUIDELINES_FIXED, problem: true });
    return moveNotes(others, folder, started, target, true);
  }
  const done = [...started];
  for (let i = 0; i < items.length; i++) {
    const item = items[i] as Item;
    const rest = items.slice(i + 1);
    const t: MoveTarget = { folder, ...target };
    const r = await moveNote(item.path, t, holdFor(item.path));
    if ("question" in r) return asking(r.question, item, rest, folder, done, stayed);
    announceMoved(r.moved, r.release);
    done.push(r.moved);
    target = {};
  }
  const one = items.length === 1 ? (items[0] as Item).title : undefined;
  const count = done.length;
  // Made private by the move: said, as nothing was asked (23 November 2026).
  const kept = done.filter((m) => m.becamePrivate).length;
  const keptLine = kept
    ? `. ${count === 1 ? "It is" : kept === count ? "They are" : `${plural(kept, "note")} ${kept === 1 ? "is" : "are"}`} now kept out of Ask Pompom and notifications`
    : "";
  return notice({
    text: `Moved ${count === 1 && one ? one : plural(count, "note")} to ${where(folder)}${keptLine}${stayed ? `. ${GUIDELINES_STAYED}` : ""}`,
    undo: undoAll(done.map((m) => ({ change: m.change, moved: m }))),
  });
}

function asking(
  q: MoveQuestion,
  item: Item,
  rest: Item[],
  folder: string,
  done: Moved[],
  stayed: boolean,
): Notice {
  return notice({
    text: q.message,
    problem: true,
    question: {
      message: q.message,
      answer: q.answer,
      run: () => moveNotes([item, ...rest], folder, done, q.next, stayed),
    },
  });
}

/**
 * The question trashing the AGENTS note asks first (docs/agent-guidelines-plan.md, section 5), as
 * Pompom's own question; undefined for any other error. Every caller of `note trash` uses it.
 */
export function trashQuestionOf(
  e: unknown,
): { message: string; answer: string; keep: string } | undefined {
  if (e instanceof CommandFailed && e.code === "guidelines_trash")
    return { message: e.message, answer: "Put in the Trash", keep: "Keep it" };
  return undefined;
}

/** The notice that asks the AGENTS note's question, answered by `again`. */
function askTrash(e: unknown, again: () => Promise<Notice>): Notice {
  const q = trashQuestionOf(e);
  if (!q) throw e;
  return notice({
    text: q.message,
    problem: true,
    question: { message: q.message, answer: q.answer, keep: q.keep, run: again },
  });
}

/** Put a note in the trash; the notice undoes it by putting it back. */
export async function trashNote(path: string, title: string, accept = false): Promise<Notice> {
  const release = await held(path);
  try {
    let r: { id: string };
    try {
      r = await call<{ id: string }>("note trash", {
        note: path,
        ...(accept ? { guidelines: "accept" } : {}),
      });
    } catch (e) {
      return askTrash(e, () => trashNote(path, title, true));
    }
    forgetKept(path);
    // Selected on the Graph: its panel closes.
    followOnGraph(path, null);
    // The note on screen is gone: go to the start page.
    const here = parseRoute(location.hash);
    if (here.screen === "note" && here.path.toLowerCase() === path.toLowerCase())
      // The way home after the note or folder went: Pompom\'s own move, in place.
      goHome();
    return notice({
      text: `Moved ${title} to the trash`,
      undo: () => restoreDeleted(r.id),
    });
  } finally {
    release();
  }
}

/**
 * Put several notes in the trash in one action: one change and one grouped deletion, shown in the
 * trash as one row and put back by one Undo (trash plan 4.4).
 */
export async function trashNotes(
  items: { path: string; title: string }[],
  accept = false,
): Promise<Notice> {
  const [first, ...rest] = items;
  if (!first) throw new Error("Nothing to move to the trash.");
  if (rest.length === 0) return trashNote(first.path, first.title, accept);
  // Each is held still and saved first, as one note is.
  const releases: Array<() => void> = [];
  try {
    for (const i of items) releases.push(await held(i.path));
    let r: { id: string };
    try {
      r = await call<{ id: string }>("note trash", {
        note: first.path,
        also: rest.map((i) => i.path),
        ...(accept ? { guidelines: "accept" } : {}),
      });
    } catch (e) {
      // Asked once for all of them (section 5).
      return askTrash(e, () => trashNotes(items, true));
    }
    const here = parseRoute(location.hash);
    for (const i of items) {
      forgetKept(i.path);
      followOnGraph(i.path, null);
      if (here.screen === "note" && here.path.toLowerCase() === i.path.toLowerCase())
        // The way home after the note or folder went: Pompom\'s own move, in place.
        goHome();
    }
    return notice({
      text: `Moved ${plural(items.length, "note")} to the trash`,
      undo: () => restoreDeleted(r.id),
    });
  } finally {
    for (const release of releases.reverse()) release();
  }
}

/** What a folder command's preview says: nothing has changed yet. */
interface FolderPreview {
  kind: "rename" | "move" | "trash";
  from: string;
  to: string | null;
  notes: number;
  files: number;
  links: number;
  updated: { path: string }[];
  pins: { from: string; to: string | null }[];
  becomesPublic: string[];
  becomesPrivate: string[];
  blocked: string | null;
  token: string;
  change?: number;
  id?: string;
}

/** "3 notes and 2 files": notes and other files counted apart. */
export function countWords(paths: string[]): string {
  const notes = paths.filter((p) => /\.md$/i.test(p)).length;
  return [
    notes ? plural(notes, "note") : "",
    paths.length - notes ? plural(paths.length - notes, "file") : "",
  ]
    .filter(Boolean)
    .join(" and ");
}

/** The sentence a preview comes to: what would change, in plain words. */
export function previewText(p: FolderPreview, verb: string): string {
  const what =
    plural(p.notes, "note") +
    (p.files > p.notes ? ` and ${plural(p.files - p.notes, "file")}` : "");
  const name = p.from.slice(p.from.lastIndexOf("/") + 1);
  const parts = [`${verb} ${name}: ${what}`];
  if (p.links)
    parts.push(`${plural(p.links, "link")} in ${plural(p.updated.length, "note")} updated`);
  if (p.pins.length)
    parts.push(plural(p.pins.length, "pin") + (p.kind === "trash" ? " removed" : " kept"));
  if (p.becomesPublic.length)
    parts.push(`${countWords(p.becomesPublic)} would no longer be private`);
  if (p.becomesPrivate.length) parts.push(`${countWords(p.becomesPrivate)} would become private`);
  return `${parts.join(" · ")}.`;
}

/**
 * The question before a folder goes to the trash, as one sentence (20 November 2026, through
 * Desk: the old "Move to the trash Startup: 2 notes." read cluttered): "Move Startup and its 2
 * notes to the trash?", then what else it changes. An empty folder is never asked about.
 */
export function trashQuestion(p: FolderPreview): string {
  const what =
    plural(p.notes, "note") +
    (p.files > p.notes ? ` and ${plural(p.files - p.notes, "file")}` : "");
  const name = p.from.slice(p.from.lastIndexOf("/") + 1);
  const more: string[] = [];
  if (p.pins.length) more.push(`${plural(p.pins.length, "pin")} removed`);
  if (p.becomesPublic.length)
    more.push(`${countWords(p.becomesPublic)} would no longer be private`);
  if (p.becomesPrivate.length) more.push(`${countWords(p.becomesPrivate)} would become private`);
  const after = more.length ? ` ${more.join(" · ")}.` : "";
  const its = p.notes === 0 ? plural(p.files, "file") : what;
  return `Move ${name} and its ${its} to the trash?${after}`;
}

/**
 * Rename, move or trash a folder: the preview first (nothing changes), shown with one question;
 * answering it makes the change, bound to the preview's token, so a note edited since refuses it.
 * The open note, if it is in the folder, is saved and held still, then follows to its new path.
 */
export async function folderChange(
  command: "folder rename" | "folder move" | "folder trash",
  args: Record<string, unknown>,
  folder: string,
  verb: string,
  button: string,
  /** The row to ask beside, when it asks. */
  near?: string,
): Promise<Notice | undefined> {
  const p = await call<FolderPreview>(command, { ...args, folder, preview: true });
  if (p.blocked) return notice({ text: p.blocked, problem: true });
  const privacy = p.becomesPublic.length + p.becomesPrivate.length > 0;
  // A move is made at once, as a note's is, with Undo on the line (19 October 2026): it asks
  // first only when a note would no longer be private, or links in other notes are rewritten. One
  // that only makes notes private moves at once and says so (23 November 2026).
  if (command === "folder move" && p.becomesPublic.length === 0 && p.updated.length === 0)
    return doFolderChange(command, args, folder, p);
  // An empty folder has nothing to lose: removed at once, nothing asked.
  if (command === "folder trash" && p.files === 0) return doFolderChange(command, args, folder, p);
  const text = command === "folder trash" ? trashQuestion(p) : previewText(p, verb);
  const answer = privacy
    ? p.becomesPublic.length && p.becomesPrivate.length
      ? `${button}, and change who can see ${countWords([...p.becomesPublic, ...p.becomesPrivate])}`
      : p.becomesPublic.length
        ? `${button}, and ${countWords(p.becomesPublic)} will no longer be private`
        : `${button}, and make ${countWords(p.becomesPrivate)} private`
    : button;
  return notice({
    text,
    ...(near !== undefined ? { near } : {}),
    question: {
      message: text,
      answer,
      run: () => doFolderChange(command, args, folder, p),
    },
  });
}

async function doFolderChange(
  command: string,
  args: Record<string, unknown>,
  folder: string,
  p: FolderPreview,
): Promise<Notice | undefined> {
  const here = parseRoute(location.hash);
  const open = here.screen === "note" && pathIn(here.path, folder) ? here.path : undefined;
  const release = open ? await held(open) : () => {};
  try {
    const r = await call<FolderPreview & { change: number }>(command, {
      ...args,
      folder,
      confirm: p.token,
      ...(p.becomesPublic.length + p.becomesPrivate.length > 0 ? { privacy: "accept" } : {}),
    });
    const count = plural(r.notes, "note");
    // Back brings back nothing of the editors of notes that were in it.
    forgetUnder(folder);
    drafts.askWhereAgain();
    followFolderOnGraph(folder, r.kind === "trash" ? null : r.to);
    if (open) {
      if (r.kind === "trash") {
        // The way home after the note or folder went: Pompom\'s own move, in place.
        goHome();
        release();
      } else if (r.to !== null) {
        announceMoved(
          {
            from: open,
            to: r.to + open.slice(folder.length),
            change: r.change,
            links: 0,
            ...(madePrivate(p, open) ? { becamePrivate: true } : {}),
          },
          release,
        );
      } else release();
    } else release();
    // The folder's own page, or one inside it, shows a folder no longer there: home instead.
    if (r.kind === "trash" && here.screen === "folder" && pathIn(here.path, folder))
      // The way home after the note or folder went: Pompom\'s own move, in place.
      goHome();
    const name = folder.slice(folder.lastIndexOf("/") + 1);
    if (r.kind === "trash" && r.files === 0)
      return notice({ text: `Removed ${name}, an empty folder` });
    if (r.kind === "trash")
      return notice({
        text: `Moved ${name} to the trash, ${count}`,
        undo: () => restoreDeleted(r.id ?? ""),
      });
    return notice({
      text:
        r.kind === "rename"
          ? `Renamed ${name} to ${(r.to ?? "").slice((r.to ?? "").lastIndexOf("/") + 1)}, ${count}`
          : `Moved ${count} to ${where(folderOf(r.to ?? ""))}${p.becomesPrivate.length ? `.${keptOut(p.becomesPrivate).replace(/\.$/, "")}` : ""}`,
      undo: undoAll([
        { change: r.change, ...(r.to !== null ? { folder: { from: folder, to: r.to } } : {}) },
      ]),
    });
  } catch (e) {
    release();
    throw e;
  }
}

/** What `files move` plans for several notes and folders together (docs/files-many-plan.md). */
interface GroupPreview {
  kind: "move" | "trash";
  to: string | null;
  roots: { path: string; folder: boolean; to: string | null }[];
  name: string;
  there: string[];
  inside: string[];
  empty: string[];
  notes: number;
  files: number;
  links: number;
  updated: { path: string }[];
  pins: { from: string; to: string | null }[];
  becomesPublic: string[];
  becomesPrivate: string[];
  dailyOut: string[];
  guidelines: boolean;
  blocked: string | null;
  token: string;
  change?: number;
  id?: string;
  left?: string[];
}

/** How a group's change was asked for, and what its notice adds. */
export interface GroupAsk {
  /** Make private: the notice says "Made … private", and how many were private already. */
  makePrivate?: { already: number };
  /** What stayed and why, as the menu said it, repeated after the notice. */
  stays?: string[];
}

/** Whether the change made this note private, as its preview judged. */
const madePrivate = (p: { becomesPrivate: string[] }, path: string) =>
  p.becomesPrivate.some(
    (x) => x.normalize("NFC").toLowerCase() === path.normalize("NFC").toLowerCase(),
  );

/**
 * What a move that makes notes private says after it: " This note is now kept out of …" when the
 * move was that one note, otherwise the one by its name or how many (Claude review).
 */
const keptOut = (into: string[], alone = false) => {
  if (into.length === 0) return "";
  const one = into[0] as string;
  const who =
    into.length > 1
      ? `${countWords(into)} are`
      : alone && /\.md$/i.test(one)
        ? "This note is"
        : `${stemOf(one.slice(one.lastIndexOf("/") + 1))} is`;
  return ` ${who} now kept out of Ask Pompom and notifications.`;
};
const groupPrivacy = (p: GroupPreview) => p.becomesPublic.length + p.becomesPrivate.length > 0;

/** The notes and files of the group that are inside its folders, not picked themselves. */
const insideFolders = (p: GroupPreview) => p.files - p.roots.filter((r) => !r.folder).length;

/**
 * Whether the group's change asks first: who can see a note changes, links in other notes are
 * rewritten, day notes leave Daily, or for the trash a folder holds files or the AGENTS note is
 * among them. Otherwise it is made at once, with Undo on the line, as one note's is.
 */
function groupAsks(p: GroupPreview): boolean {
  // Made private only: moved at once, the notice says so, with Undo (23 November 2026).
  if (p.becomesPublic.length > 0 || p.dailyOut.length > 0) return true;
  if (p.kind === "trash") return p.guidelines || insideFolders(p) > 0;
  return p.updated.length > 0;
}

/** The sentence a group's preview comes to, and the button that answers it. */
export function groupQuestion(p: GroupPreview): { text: string; answer: string } {
  const where_ = p.to === null ? "the trash" : where(p.to);
  const head = `Move ${p.name} to ${where_}`;
  const parts: string[] = [];
  const inside = insideFolders(p);
  if (inside > 0 && p.roots.some((r) => r.folder))
    parts.push(
      `${plural(inside, "note or file", "notes and files")} inside ${p.roots.filter((r) => r.folder).length === 1 ? "it" : "them"}`,
    );
  if (p.links)
    parts.push(`${plural(p.links, "link")} in ${plural(p.updated.length, "note")} updated`);
  if (p.pins.length)
    parts.push(plural(p.pins.length, "pin") + (p.kind === "trash" ? " removed" : " kept"));
  if (p.becomesPublic.length)
    parts.push(`${countWords(p.becomesPublic)} would no longer be private`);
  if (p.becomesPrivate.length) parts.push(`${countWords(p.becomesPrivate)} would become private`);
  if (p.dailyOut.length)
    parts.push(
      `${plural(p.dailyOut.length, "daily note")} would leave Daily, and ${p.dailyOut.length === 1 ? "its tasks lose their day" : "their tasks lose their days"}`,
    );
  const text = `${[head, ...parts].join(" · ")}?${p.guidelines ? ` ${GUIDELINES_TRASH}` : ""}`;
  const button = p.kind === "trash" ? "Move to the trash" : "Move";
  const answer = groupPrivacy(p)
    ? p.becomesPublic.length && p.becomesPrivate.length
      ? `${button}, and change who can see ${countWords([...p.becomesPublic, ...p.becomesPrivate])}`
      : p.becomesPublic.length
        ? `${button}, and ${countWords(p.becomesPublic)} will no longer be private`
        : `${button}, and make ${countWords(p.becomesPrivate)} private`
    : p.dailyOut.length
      ? `${button}, out of Daily`
      : p.guidelines
        ? "Put in the Trash"
        : button;
  return { text, answer };
}

/**
 * Move several notes and folders into one folder, or to the trash, as one change with one Undo
 * (`files move`): the preview first, one question when the plan needs one, then the change bound to
 * the preview's token. The open note is saved and held before the last preview, so what it says is
 * what was planned; if saving it changed the plan, the plan is asked about again.
 */
export async function groupChange(
  from: string[],
  to: string | null,
  ask: GroupAsk = {},
): Promise<Notice | undefined> {
  const where_ = to === null ? { trash: true } : { to };
  // What is typed in the open note is saved first, so the question asks about the words as they
  // are; it is let go at once, so typing goes on while the question waits.
  const here = parseRoute(location.hash);
  if (here.screen === "note") (await held(here.path))();
  const p = await call<GroupPreview>("files move", { from, ...where_, preview: true });
  if (p.blocked) return notice({ text: p.blocked, problem: true });
  if (!groupAsks(p)) return doGroupChange(from, to, p, false, ask);
  return groupAsking(from, to, p, ask);
}

/** The group's one question, the same first time and when asked again (Claude review). */
function groupAsking(from: string[], to: string | null, p: GroupPreview, ask: GroupAsk): Notice {
  const q = groupQuestion(p);
  return notice({
    text: q.text,
    ...(p.guidelines ? { problem: true } : {}),
    question: {
      message: q.text,
      answer: q.answer,
      ...(p.guidelines ? { keep: "Keep them" } : {}),
      run: () => doGroupChange(from, to, p, true, ask),
    },
  });
}

/**
 * What a yes was given to: the question's words and who would change who can see what, so a save
 * that swaps which notes become private, the counts staying the same, is asked about again.
 */
const shownKey = (p: GroupPreview) =>
  JSON.stringify([
    groupQuestion(p).text,
    [...p.becomesPublic].sort(),
    [...p.becomesPrivate].sort(),
    [...p.dailyOut].sort(),
  ]);

/** Where the open note is after the group's change: its new path, null if trashed, undefined if untouched. */
function openAfter(p: GroupPreview, open: string): string | null | undefined {
  for (const r of p.roots) {
    if (!pathIn(open, r.path)) continue;
    if (r.to === null) return null;
    // By parts, not by length: the open path may be in another Unicode form than the root's.
    const rest = open.split("/").slice(r.path.split("/").length);
    return [r.to, ...rest].join("/");
  }
  return undefined;
}

async function doGroupChange(
  from: string[],
  to: string | null,
  shown: GroupPreview,
  asked: boolean,
  ask: GroupAsk,
): Promise<Notice | undefined> {
  const where_ = to === null ? { trash: true } : { to };
  const here = parseRoute(location.hash);
  // The open note, wherever it is, is saved and held first: a link typed a moment ago is then on
  // disk before the last preview, so the change rewrites it too (docs/files-many-plan.md, 10c).
  const open = here.screen === "note" ? here.path : undefined;
  const release = open ? await held(open) : () => {};
  let released = false;
  const free = () => {
    if (!released) release();
    released = true;
  };
  try {
    const p = await call<GroupPreview>("files move", { from, ...where_, preview: true });
    if (p.blocked) {
      free();
      return notice({ text: p.blocked, problem: true });
    }
    // Saving changed what would happen: asked again, with the plan as it is now.
    if (groupAsks(p) && (!asked || shownKey(p) !== shownKey(shown))) {
      free();
      return groupAsking(from, to, p, ask);
    }
    const r = await call<GroupPreview>("files move", {
      from,
      ...where_,
      confirm: p.token,
      ...(groupPrivacy(p) ? { privacy: "accept" } : {}),
      ...(p.dailyOut.length ? { daily: "accept" } : {}),
      ...(p.guidelines ? { guidelines: "accept" } : {}),
    });
    // An empty folder something arrived in meanwhile stayed where it was: not gone, not followed.
    const stayed = new Set(r.left ?? []);
    const went = r.roots.filter((x) => !stayed.has(x.path));
    drafts.askWhereAgain();
    for (const root of went) {
      if (root.folder) {
        forgetUnder(root.path);
        followFolderOnGraph(root.path, root.to);
      } else {
        forgetKept(root.path);
        followOnGraph(root.path, root.to);
      }
    }
    const after = open === undefined ? undefined : openAfter(r, open);
    if (open !== undefined && after === null) {
      // The way home after the note or folder went: Pompom\'s own move, in place.
      goHome();
      free();
    } else if (open !== undefined && typeof after === "string" && r.change !== undefined)
      announceMoved(
        {
          from: open,
          to: after,
          change: r.change,
          links: 0,
          ...(madePrivate(p, open) ? { becamePrivate: true } : {}),
        },
        free,
      );
    else free();
    // A folder's own page, or one inside it, shows a folder no longer there: home instead.
    if (
      r.kind === "trash" &&
      here.screen === "folder" &&
      r.roots.some((x) => pathIn(here.path, x.path))
    )
      // The way home after the note or folder went: Pompom\'s own move, in place.
      goHome();
    const more = [
      ...(r.there.length ? [`${plural(r.there.length, "was", "were")} there already.`] : []),
      ...(r.left?.length
        ? [
            `${r.left.join(", ")} stayed: something is in ${r.left.length === 1 ? "it" : "them"} now.`,
          ]
        : []),
      ...(ask.stays ?? []),
    ].join(" ");
    const text = ask.makePrivate
      ? `Made ${r.name} private.${ask.makePrivate.already ? ` ${ask.makePrivate.already} ${ask.makePrivate.already === 1 ? "was" : "were"} private already.` : ""}`
      : r.kind === "trash"
        ? r.id
          ? `Moved ${r.name} to the trash.`
          : `Removed ${r.name}, empty.`
        : `Moved ${r.name} to ${where(to ?? "")}.${keptOut(p.becomesPrivate, p.roots.length === 1 && !p.roots[0]?.folder)}`;
    const line = `${text}${more ? ` ${more}` : ""}`.replace(/\.$/, "");
    // The change's own undo, trash included: it takes the deletion out of the trash and makes the
    // group's empty folders again, which putting the deletion back would not (Claude review).
    if (r.change !== undefined)
      return notice({ text: line, undo: undoAll([{ change: r.change }]) });
    // Only empty folders removed: no words, nothing journalled, no Undo, as one empty folder's.
    if (r.kind === "trash") return notice({ text: line });
    // Only empty folders moved: nothing was journalled, so Undo moves them back where they were.
    return notice({ text: line, undo: () => moveBack(went) });
  } catch (e) {
    free();
    throw e;
  }
}

/** Empty folders moved alone: moved back, each to the folder it came from. */
async function moveBack(roots: GroupPreview["roots"]): Promise<Notice | undefined> {
  const byFolder = new Map<string, string[]>();
  for (const r of roots) {
    if (r.to === null) continue;
    const back = folderOf(r.path);
    byFolder.set(back, [...(byFolder.get(back) ?? []), r.to]);
  }
  for (const [folder, paths] of byFolder) {
    const p = await call<GroupPreview>("files move", { from: paths, to: folder, preview: true });
    if (p.blocked) throw new Error(p.blocked);
    await call("files move", { from: paths, to: folder, confirm: p.token });
  }
  return undefined;
}

/** Make a folder with its first note, so git has something to keep. */
export async function newFolder(path: string): Promise<{ notice: Notice; first: string }> {
  const r = await call<{ path: string }>("folder new", { folder: path });
  return {
    first: r.path,
    notice: notice({
      text: `Made ${path.slice(path.lastIndexOf("/") + 1)}, with its first note`,
    }),
  };
}

/** Show a file or folder in Finder (File Explorer, or the file manager). */
export async function revealOnDisk(path: string): Promise<Notice | undefined> {
  await call("file reveal", { path });
  return undefined;
}

/** What a failed Show in Finder says: "Not shown in Finder". */
export const NOT_SHOWN = NAMES.showIn
  .replace(/^Show/, "Not shown")
  .replace(/ in folder$/, " in its folder");

/** Show in Finder from a place with no line of its own: a failure is said on the page's line. */
export const revealOrSay = (path: string) => void orSay(revealOnDisk(path), NOT_SHOWN);

/**
 * Show a file on disk, by this system's file manager's name (on Linux, its folder): one wording for notes, files and files
 * opened from outside the vault ("Show in" is plainer than "Reveal in", 2 November 2026).
 */
export const showInLabel = NAMES.showIn;

export const MAX_DROP = 200 * 1024 * 1024;
const MAX_FILE = 50 * 1024 * 1024;

/** What a drop held, read in the drop event itself (the entries are only there then). */
export interface Dropped {
  files: File[];
  folders: number;
}

export function readDrop(dt: DataTransfer): Dropped {
  const files: File[] = [];
  let folders = 0;
  const items = [...dt.items];
  if (items.length > 0 && typeof items[0]?.webkitGetAsEntry === "function") {
    for (const it of items) {
      if (it.kind !== "file") continue;
      const entry = it.webkitGetAsEntry();
      const file = it.getAsFile();
      if (entry?.isDirectory) folders++;
      else if (file) files.push(file);
    }
    return { files, folders };
  }
  return { files: [...dt.files], folders: 0 };
}

async function base64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Files dropped from Finder onto a folder: one `attach` at a time, never replacing, never a whole drop over 200 MB. */
export async function dropFiles(folder: string, drop: Dropped): Promise<Notice> {
  const askFolder = drop.folders > 0 ? "Drop the files inside it." : "";
  if (drop.files.length === 0)
    return notice({ text: askFolder || "Nothing to add.", problem: true });
  const total = drop.files.reduce((n, f) => n + f.size, 0);
  if (total > MAX_DROP)
    return notice({
      text: "That is more than 200 MB at once. Drop fewer files at a time.",
      problem: true,
    });
  const added: string[] = [];
  const skipped: string[] = [];
  for (const file of drop.files) {
    if (file.size > MAX_FILE) {
      skipped.push(`${file.name} is over 50 MB`);
      continue;
    }
    try {
      const r = await call<{ path: string }>("attach", {
        folder,
        name: file.name,
        data: await base64(file),
      });
      added.push(r.path);
    } catch (e) {
      skipped.push(`${file.name}: ${message(e)}`);
    }
  }
  const text = [
    added.length ? `Added ${plural(added.length, "file")} to ${where(folder)}.` : "",
    ...skipped.map((s) => `${s}.`),
    askFolder,
  ]
    .filter(Boolean)
    .join(" ");
  return notice({
    text,
    ...(skipped.length || askFolder ? { problem: added.length === 0 } : {}),
    ...(added.length
      ? {
          undo: async () => {
            for (const path of added) await call("note trash", { note: path });
            return undefined;
          },
        }
      : {}),
  });
}

/**
 * Pin or unpin from Files. Undo of an unpin pins it again below `below`, the pin it sat under in its
 * run (null: it was first), so it goes back where it was rather than to the top.
 */
export function pinNotice(
  path: string,
  title: string,
  pinned: boolean,
  below: string | null = null,
): Promise<Notice> {
  return call(pinned ? "pin remove" : "pin add", { path }).then(() =>
    notice({
      text: pinned ? `Unpinned ${title}` : `Pinned ${title}`,
      undo: async () => {
        if (pinned) await call("pin add", { path, ...(below ? { below } : {}) });
        else await call("pin remove", { path });
        return undefined;
      },
    }),
  );
}

export { message };
