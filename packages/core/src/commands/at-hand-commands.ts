// At hand (docs/at-hand-plan.md): what you are likely to want next. The record of what you open,
// written only by Pompom's own screens, and Forget (step 1); the list and Often next (step 2), the
// same order and reasons for the browser and the terminal, which without Private access reads
// through its scope: notes it may see and its own conversations, nothing else.
import { existsSync, statSync } from "node:fs";
import { basename } from "node:path";
import { z } from "zod";
import {
  CARRY_ON_MS,
  compose,
  FEW_OPENS,
  MAX_ROWS,
  oftenNext,
  privateMark,
  type Row,
  reasonWords,
  type Thing,
} from "../athand/list.ts";
import { madeFrom, NoteLookup } from "../athand/notes.ts";
import { OPEN_KINDS, OpenRecord, type OpenRow } from "../athand/record.ts";
import {
  editCounts,
  filingWaiting,
  interrupted,
  lastAuthors,
  lastSave,
  remembering,
} from "../athand/sources.ts";
import { waitingCount } from "../capture/lifecycle.ts";
import { openQueue } from "../capture/place.ts";
import { featuresAtStart, type Piece } from "../features.ts";
import { listPins, pinOutput } from "../files/tree.ts";
import { questionTitle } from "../models/ask.ts";
import { grantById } from "../opened/grants.ts";
import { vaultIdOf } from "../opened/open.ts";
import type { ScopedContext } from "../privacy/scope.ts";
import { dueAt, wall } from "../tasks/clock.ts";
import { macZone, remindersIn } from "../tasks/reminders.ts";
import { dailyPathOf, wordsOf } from "../tasks/tasks.ts";
import { inPrivateFolder } from "../vault/private.ts";
import { readSettings } from "../vault/settings.ts";
import { TRASH } from "../write/writer.ts";
import { listed, ownerOf } from "./ask-commands.ts";
import type { Context } from "./context.ts";
import { finishWords } from "./file-commands.ts";
import { grantRow, openedFor, toldOfGrant } from "./opened-commands.ts";
import { CommandError, defineCommand } from "./registry.ts";

/** A tab's own random id, kept while it is open: letters, digits and dashes. */
const TAB = /^[A-Za-z0-9-]{8,64}$/;

/**
 * An open is checked before it is kept: a note, folder or file inside the vault that exists there,
 * a file outside the vault by the grant it was opened with, or an Ask conversation by its id.
 * Nothing else reaches the record (docs/at-hand-plan.md, section 3, "Who writes it").
 */
/** A grant this vault holds, by its id; none when the vault has no id yet. */
function grantOf(ctx: Context, id: string) {
  try {
    return grantById(vaultIdOf(ctx), id);
  } catch {
    return undefined;
  }
}

export const recentRecord = defineCommand({
  name: "recent record",
  feature: "at-hand",
  summary: "Remember that something was opened, for At hand (Pompom's own screens only)",
  input: z.object({
    kind: z.enum(OPEN_KINDS),
    /** Vault path; for a file outside the vault, its grant's id; for a conversation, its id. */
    path: z.string().min(1).max(4096),
    tab: z.string().regex(TAB),
  }),
  output: z.object({ recorded: z.boolean() }),
  effects: { vault: "read", cache: "read" },
  clients: ["browser"],
  noNoteData: true,
  needsVault: true,
  run(ctx, { kind, path, tab }) {
    let noteId: string | null = null;
    // Private, or not known to be public, as it is now: such an open never counts in the
    // terminal without Private access, whatever later stands at its path.
    let priv = false;
    if (kind === "note" || kind === "folder" || kind === "file") {
      // Pompom's own and hidden places (.trash, .git, .obsidian) are never something you opened.
      if (path.split("/").some((part) => part.startsWith(".") || part === ""))
        throw new CommandError("not_found", "There is no such thing to remember opening.");
      const target = ctx.vault().resolve(path);
      const st = existsSync(target) ? statSync(target) : undefined;
      const fits =
        st !== undefined &&
        (kind === "folder" ? st.isDirectory() : st.isFile()) &&
        (kind === "note") === /\.md$/i.test(path);
      if (!fits) throw new CommandError("not_found", "There is no such thing to remember opening.");
      const idx = ctx.index();
      if (kind === "note") {
        noteId = idx.noteIdOf(path) ?? null;
        priv = idx.privacyOf(path) !== "public";
      } else if (kind === "file") priv = idx.attachmentPrivacy(path) !== "public";
      else priv = inPrivateFolder(path);
    } else if (kind === "outside") {
      if (!pieceOn(ctx, "opened-files") || !grantOf(ctx, path))
        throw new CommandError("not_found", "That file was not opened in Pompom.");
    } else if (!/^[A-Za-z0-9_-]{1,40}$/.test(path))
      throw new CommandError("usage", "That is not a conversation's id.");
    // Switched off in Settings (at_hand_remember), nothing is kept (section 3, "The switch").
    if (!remembering(ctx.vault())) {
      // Nothing kept; what is kept already is still let go past 30 days.
      const kept = OpenRecord.ifExists(ctx.cacheDir(), ctx.vault().root);
      try {
        kept?.prune(ctx.now ?? Date.now());
      } finally {
        kept?.close();
      }
      return { recorded: false };
    }
    // A cache inside the vault (a --cache-dir there) keeps no record: it would be synced.
    const record = OpenRecord.open(ctx.cacheDir(), ctx.vault().root);
    if (!record) return { recorded: false };
    try {
      record.record({ kind, path, noteId, private: priv, at: ctx.now, tab });
    } finally {
      record.close();
    }
    return { recorded: true };
  },
  format: () => "Remembered.",
});

export const recentForget = defineCommand({
  name: "recent forget",
  feature: "at-hand",
  summary: "Forget what At hand remembers you opening",
  input: z.object({}),
  // The same answer whatever was kept: a count would tell a terminal without Private access how
  // many private things were opened.
  output: z.object({ forgotten: z.literal(true) }),
  effects: { vault: "none", cache: "read" },
  forAgents: "ask",
  clients: ["browser", "cli"],
  noNoteData: true,
  needsVault: true,
  run(ctx) {
    const record = OpenRecord.ifExists(ctx.cacheDir(), ctx.vault().root);
    try {
      record?.forget();
    } finally {
      record?.close();
    }
    return { forgotten: true as const };
  },
  format: () => "At hand has forgotten what you opened.",
});

/** Whether a piece is on for this run (features.ts), as every command reads it. */
const pieceOn = (ctx: Context | null, piece: Piece) =>
  ((ctx?.options.features ?? featuresAtStart()) as Record<Piece, boolean>)[piece] === true;

const dayOf = (t: number) => wall(t, macZone()).slice(0, 10);
const inTrash = (path: string) => path === TRASH || path.startsWith(`${TRASH}/`);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What `recent` reads, for one audience: only what it may be shown. */
interface Sources {
  /**
   * The note an open names now, among what this audience may see, with its file time. `wasPrivate`:
   * the open was of a note private then, which the terminal without Private access never counts.
   */
  note(
    path: string,
    noteId?: string | null,
    wasPrivate?: boolean,
  ): (Thing & { mtime: number }) | null;
  /** Read these paths at once, before `note` is asked for each. */
  prefetch(paths: Iterable<string>): void;
  folder(path: string): Thing | null;
  file(path: string): Thing | null;
  outside(id: string): Thing | null;
  /** Everything opened from outside the vault, for the Desk's group; none for a restricted asker. */
  grants?(): z.infer<typeof grantRow>[] | undefined;
  conversations(): (Thing & { at: number })[];
  /** Notes by their last edit, newest first, a page at a time. */
  recentNotes(
    limit: number,
    offset: number,
  ): {
    path: string;
    title: string;
    icon?: string | null;
    mtime: number;
    private?: boolean;
    madeFrom?: boolean;
  }[];
  opens(): readonly OpenRow[];
  /** Whether the record is on (Settings): off, no open is read and the quiet line never shows. */
  remembering: boolean;
  lastSave(since: number, accept: (path: string) => boolean): { path: string; at: number } | null;
  authors(paths: readonly string[]): Map<string, { author: string; at: number }>;
  waiting(today: string): Row[];
  /** The pins this audience may see, in their kept order (`pins`). */
  pins(): z.infer<typeof pinOutput>[];
  /**
   * The notes a daily note links to, in the order written, each once, a heading or block link as
   * its note; a link to nothing left out. For the terminal without Private access, a private daily
   * note's links are not read, and links into private notes are left out.
   */
  dailyLinks(
    path: string,
  ): { path: string; title: string; icon?: string | null; private?: boolean; madeFrom?: boolean }[];
}

/** An open as the thing it names now, or null: gone, in the Trash, or not to be shown here. */
function resolver(
  src: Sources,
  conversations: Map<string, Thing>,
  mtimes = new Map<string, number>(),
) {
  const memo = new Map<string, Thing | null>();
  // Each open is asked about several times (ranking, counting, its note's edit): by the row itself
  // first, so 20,000 opens build their key once each (docs/at-hand-plan.md, section 6).
  const byRow = new WeakMap<OpenRow, Thing | null>();
  return (o: OpenRow): Thing | null => {
    const seen = byRow.get(o);
    if (seen !== undefined) return seen;
    const key = `${o.kind}\0${o.path}\0${o.noteId ?? ""}\0${o.private ? 1 : 0}`;
    if (memo.has(key)) {
      const thing = memo.get(key) ?? null;
      byRow.set(o, thing);
      return thing;
    }
    let thing: Thing | null = null;
    if (o.kind === "conversation") thing = conversations.get(o.path) ?? null;
    else if (o.kind === "outside") thing = src.outside(o.path);
    else if (!inTrash(o.path)) {
      if (o.kind === "note") {
        const n = src.note(o.path, o.noteId, o.private);
        thing = n && {
          what: n.what,
          target: n.target,
          title: n.title,
          ...(n.icon ? { icon: n.icon } : {}),
          ...privateMark(n),
        };
        if (n) mtimes.set(n.target, n.mtime);
      } else if (o.kind === "folder") thing = src.folder(o.path);
      else thing = src.file(o.path);
    }
    memo.set(key, thing);
    byRow.set(o, thing);
    return thing;
  };
}

/** The opens as read once for an answer: the kept rows, the conversations, and one resolver over them. */
interface Shared {
  /** The kinds the asker cannot open, as these were read for: `gather` skips the same. */
  skip: ReadonlySet<string>;
  kept: readonly OpenRow[];
  convs: (Thing & { at: number })[];
  mtimes: Map<string, number>;
  found: (o: OpenRow) => Thing | null;
}

/** Read the kept opens, their notes in one go, and the conversations, with one resolver for all. */
function readOpens(src: Sources, skip: ReadonlySet<string>): Shared {
  // Off, the kept opens are still read, and so let go past 30 days, but never used.
  const kept = src.opens();
  if (src.remembering) src.prefetch(kept.filter((x) => x.kind === "note").map((x) => x.path));
  const convs = skip.has("conversation") ? [] : src.conversations();
  const mtimes = new Map<string, number>();
  const found = resolver(src, new Map(convs.map((c) => [c.target, c])), mtimes);
  return { skip, kept, convs, mtimes, found };
}

/**
 * Notes read by edit time a page at a time, each page twice the last up to a cap, until enough
 * edits that count are found or no note is left: agents' edits never hide an older one of yours.
 */
const EDIT_PAGE = 64;
const EDIT_PAGE_MAX = 4096;
const EDITS_WANTED = 16;

function gather(
  src: Sources,
  now: number,
  o: {
    note?: string | undefined;
    limit: number;
    skip?: readonly string[] | undefined;
    /** Left out before candidates are gathered and the list is cut: the tab's pins and Next. */
    leave?: ReadonlySet<string>;
    /** The most rows (the bar's eight by default). */
    max?: number;
    /** Without the Waiting rows, which have their own homes (the At hand tab). */
    noWaiting?: boolean;
  },
  /** The opens already read and resolved by the caller (the tab's Often next), so each is resolved once. */
  shared?: Shared,
) {
  const skip = shared?.skip ?? new Set(o.skip ?? []);
  const today = dayOf(now);
  const leaveOut = new Set<string>([dailyPathOf(today), ...(o.leave ?? [])]);
  if (o.note) leaveOut.add(o.note);
  const { kept, convs, mtimes, found } = shared ?? readOpens(src, skip);
  const opens = src.remembering ? kept : [];
  // A kind the asker cannot open is left out before ranking, so it takes no row.
  const resolve = (x: OpenRow) => (skip.has(x.kind) ? null : found(x));
  // Edits that count, by file time: more pages while agents' edits fill the newest.
  const edits: (Thing & { at: number; counts: boolean })[] = [];
  // An asker that cannot open notes is given none: no edits, no Carry on (all of them are notes).
  const notes = !skip.has("note");
  for (let offset = 0, counted = 0, size = EDIT_PAGE; notes && counted < EDITS_WANTED; ) {
    const page = src.recentNotes(size, offset);
    const authors = src.authors(page.map((n) => n.path));
    for (const n of page) {
      const counts = editCounts(authors.get(n.path), n.mtime);
      // For the tab, only one that can be listed counts towards enough: pins and Next take no row
      // there. The bar's gathering is as it was, so its rows never change (Codex, 7 November 2026).
      if (counts && !(o.leave && leaveOut.has(n.path))) counted++;
      edits.push({
        what: "note",
        target: n.path,
        title: n.title,
        ...(n.icon ? { icon: n.icon } : {}),
        ...privateMark(n),
        at: n.mtime,
        counts,
      });
    }
    if (page.length < size) break;
    offset += size;
    size = Math.min(size * 2, EDIT_PAGE_MAX);
  }
  // An opened note's own last edit counts too, however far down the edit pages it is.
  for (const o of opens) if (o.kind === "note") resolve(o);
  const listed = new Set(edits.map((e) => e.target));
  const opened = [...mtimes.keys()].filter((p) => !listed.has(p));
  if (opened.length) {
    const authors = src.authors(opened);
    for (const p of opened) {
      const thing = resolve({ kind: "note", path: p, noteId: null, private: false } as OpenRow);
      const mtime = mtimes.get(p) as number;
      if (thing) edits.push({ ...thing, at: mtime, counts: editCounts(authors.get(p), mtime) });
    }
  }
  let carryOn: (Thing & { at: number }) | null = null;
  const accept = (path: string) =>
    /\.md$/i.test(path) && !inTrash(path) && !leaveOut.has(path) && src.note(path) !== null;
  const save = notes ? src.lastSave(now - CARRY_ON_MS, accept) : null;
  const saved = save && src.note(save.path);
  if (save && saved)
    carryOn = {
      what: saved.what,
      target: saved.target,
      title: saved.title,
      ...(saved.icon ? { icon: saved.icon } : {}),
      ...privateMark(saved),
      at: save.at,
    };
  const rows = compose({
    now,
    dayOf,
    startOf: (day) => dueAt(day, "00:00", macZone()),
    leaveOut,
    limit: o.limit,
    ...(o.max !== undefined ? { max: o.max } : {}),
    carryOn,
    // A missed reminder's row opens its note: not for an asker that cannot open notes.
    waiting: o.noWaiting ? [] : src.waiting(today).filter((w) => notes || w.what !== "reminder"),
    opens,
    resolve,
    edits,
    conversations: convs,
  });
  // Only opens of what this audience may see now: a hidden note's opens are not even counted.
  const remembered = opens.reduce((n, x) => (resolve(x) ? n + 1 : n), 0);
  return { now, rows, remembered, remembering: src.remembering };
}

/** What `recent` reads with full access: the browser, and the terminal holding the grant. */
function fullSources(ctx: Context): Sources {
  const idx = ctx.index();
  const vault = ctx.vault();
  const writer = ctx.writer();
  const records = writer.records;
  const notes = new NoteLookup(idx.db);
  const exists = (path: string, dir: boolean) => {
    try {
      const st = statSync(vault.resolve(path));
      return dir ? st.isDirectory() : st.isFile();
    } catch {
      return false;
    }
  };
  const terminal = (ctx.options.client ?? "cli") === "cli";
  const page = idx.db.prepare(
    "select path, title, icon, mtime, private, answer, own from notes order by mtime desc, path limit ? offset ?",
  );
  return {
    note: (path, noteId) => {
      const n = notes.find(path, noteId);
      return n
        ? {
            what: "note",
            target: n.path,
            title: n.title,
            ...(n.icon ? { icon: n.icon } : {}),
            mtime: n.mtime,
            ...privateMark(n),
          }
        : null;
    },
    prefetch: (paths) => notes.prefetch(paths),
    folder: (path) =>
      exists(path, true)
        ? {
            what: "folder",
            target: path,
            title: basename(path),
            ...(inPrivateFolder(path) ? { private: true } : {}),
          }
        : null,
    file: (path) =>
      exists(path, false)
        ? {
            what: "file",
            target: path,
            title: basename(path),
            ...(idx.attachmentPrivacy(path) !== "public" ? { private: true } : {}),
          }
        : null,
    // A vault with no id yet (never opened in Pompom) has nothing opened from outside it.
    grants: () =>
      !pieceOn(ctx, "opened-files")
        ? undefined
        : readSettings(ctx.vault()).settings.id
          ? openedFor(ctx)
          : [],
    outside: (id) => {
      if (!pieceOn(ctx, "opened-files")) return null;
      const g = grantOf(ctx, id);
      // As `opened list` tells it: a guarded place's name never reaches the terminal by a Recent row.
      return g && toldOfGrant(ctx, g) && existsSync(g.path)
        ? { what: "outside", target: id, title: basename(g.path) }
        : null;
    },
    conversations: () => {
      if (!pieceOn(ctx, "ask-followups")) return [];
      const now = ctx.now ?? Date.now();
      const threads = records.threads.list(ownerOf(ctx), now);
      // The terminal shows a conversation's title only when the whole of it is public now, as
      // `ask list` checks; a private one is left out. Pompom's own screens show private titles
      // with their ring, from the turns' own marks, without reading the notes again.
      if (terminal)
        return threads
          .map((t) => listed(ctx, t, true))
          .filter((t) => !t.private)
          .map((t) => ({
            what: "conversation" as const,
            target: t.id,
            title: t.title,
            at: t.updated,
          }));
      return threads.flatMap((t) => {
        const first = t.turns[0];
        if (!first) return [];
        const title = questionTitle(first.question, first.about);
        const priv = t.turns.some((x) => x.private);
        return [
          {
            what: "conversation" as const,
            target: t.id,
            title,
            ...(priv ? { private: true } : {}),
            at: t.updatedAt,
          },
        ];
      });
    },
    recentNotes: (limit, offset) =>
      (
        page.all(limit, offset) as {
          path: string;
          title: string;
          icon?: string | null;
          mtime: number;
          private: number;
          answer: number | null;
          own: number;
        }[]
      ).map((r) => ({
        path: r.path,
        title: r.title,
        ...(r.icon !== undefined ? { icon: r.icon } : {}),
        mtime: r.mtime,
        ...privateMark({ private: r.private !== 0, madeFrom: madeFrom(r) }),
      })),
    remembering: remembering(vault),
    opens: () => writer.heldOpenRecord()?.kept(ctx.now ?? Date.now()) ?? [],
    lastSave: (since, accept) => lastSave(records.db, since, accept),
    authors: (paths) => lastAuthors(records.db, paths),
    pins: () => listPins(idx, vault, "full"),
    dailyLinks: (path) => {
      const rows = idx.db
        .prepare(
          `select l.dest as dest from links l join notes s on s.id = l.src
           where s.path = ? and l.dest is not null order by l.line, l.rowid`,
        )
        .all(path) as { dest: string }[];
      const title = idx.db.prepare(
        "select title, icon, private, answer, own from notes where path = ?",
      );
      const out: {
        path: string;
        title: string;
        icon?: string | null;
        private?: boolean;
        madeFrom?: boolean;
      }[] = [];
      const seen = new Set<string>();
      for (const { dest } of rows) {
        if (seen.has(dest)) continue;
        seen.add(dest);
        const n = title.get(dest) as
          | {
              title: string;
              icon?: string | null;
              private: number;
              answer: number | null;
              own: number;
            }
          | undefined;
        if (n)
          out.push({
            path: dest,
            title: n.title,
            ...(n.icon ? { icon: n.icon } : {}),
            ...privateMark({ private: n.private !== 0, madeFrom: madeFrom(n) }),
          });
      }
      return out;
    },
    waiting: (today) => {
      const now = ctx.now ?? Date.now();
      const out: Row[] = [];
      for (const c of interrupted(records.db))
        out.push({
          kind: "waiting",
          what: "change",
          title: finishWords(c.kind, c.reason),
          target: String(c.id),
          reason: { kind: "waiting", words: "Stopped part way, waiting for you" },
        });
      if (pieceOn(ctx, "capture")) {
        const n = captureCount(ctx, now);
        if (n > 0)
          out.push({
            kind: "waiting",
            what: "captures",
            title: plural(n, "capture", "captures"),
            target: "",
            reason: { kind: "waiting", words: "Waiting to be saved or discarded" },
          });
      }
      if (pieceOn(ctx, "night-filing")) {
        const n = filingWaiting(records.db, now);
        if (n > 0)
          out.push({
            kind: "waiting",
            what: "filing",
            title: `${plural(n, "passage", "passages")} to show in other notes`,
            target: "",
            reason: { kind: "waiting", words: "Waiting for your answer" },
          });
      }
      const missed = records
        .openReminders()
        .filter((r) => r.state === "missed" && r.day === today && r.actionId);
      if (missed.length > 1)
        out.push({
          kind: "waiting",
          what: "reminders",
          title: `${missed.length} missed reminders`,
          target: "",
          reason: { kind: "waiting", words: "Missed today" },
        });
      else if (missed[0]) {
        const r = missed[0];
        const found = remindersIn(vault, idx, r.path, macZone())?.find((x) => x.key === r.key);
        if (found)
          out.push({
            kind: "waiting",
            what: "reminder",
            title: `${r.time} ${wordsOf(found.task.text)}`,
            target: r.path,
            line: found.task.line,
            ...(idx.privacyOf(r.path) !== "public" ? { private: true as const } : {}),
            reason: { kind: "missed", time: r.time },
          });
      }
      return out;
    },
  };
}

/** How many captures wait in the tray: the change feed's one number. */
function captureCount(ctx: Context, now: number): number {
  let vaultId: string;
  try {
    vaultId = vaultIdOf(ctx);
  } catch {
    return 0;
  }
  try {
    const { queue } = openQueue(ctx.vault().root, vaultId);
    try {
      return waitingCount(queue, now);
    } finally {
      queue.close();
    }
  } catch {
    return 0;
  }
}

/**
 * What `recent` reads for the terminal without Private access: notes through its scope, its own
 * conversations with titles it may see, captures its check found clear and missed reminders in
 * notes it may see. Folders, pictures, outside files, interrupted changes and filing's passages
 * have no scoped reading, so they are left out (docs/at-hand-plan.md, section 4).
 */
function scopedSources(sctx: ScopedContext): Sources {
  const { scope } = sctx;
  const notes = scope.atHandNotes();
  return {
    note: (path, noteId, wasPrivate) => {
      if (wasPrivate) return null;
      const n = notes.find(path, noteId);
      return n ? { what: "note", target: n.path, title: n.title, mtime: n.mtime } : null;
    },
    prefetch: (paths) => notes.prefetch(paths),
    folder: () => null,
    file: () => null,
    outside: () => null,
    conversations: () =>
      (sctx.askThreads?.list() ?? [])
        .filter((t) => !t.private)
        .map((t) => ({
          what: "conversation" as const,
          target: t.id,
          title: t.title,
          at: t.updated,
        })),
    recentNotes: (limit, offset) =>
      scope
        .notes({ limit, offset })
        .notes.map((n) => ({ path: n.path, title: n.title, mtime: n.modified })),
    opens: () => sctx.atHand?.opens() ?? [],
    remembering: sctx.atHand?.remembering() ?? false,
    lastSave: (since, accept) => sctx.atHand?.lastSave(since, accept) ?? null,
    authors: (paths) => sctx.atHand?.authors(paths) ?? new Map(),
    pins: () => scope.pins(),
    dailyLinks: (path) => scope.atHandDailyLinks(path),
    waiting: (today) => {
      const out: Row[] = [];
      if (pieceOn(null, "capture") && sctx.captures) {
        let n = 0;
        try {
          n = sctx.captures
            .list()
            .captures.filter((c) => c.state === "ready" || c.state === "checking").length;
        } catch {
          n = 0;
        }
        if (n > 0)
          out.push({
            kind: "waiting",
            what: "captures",
            title: plural(n, "capture", "captures"),
            target: "",
            reason: { kind: "waiting", words: "Waiting to be saved or discarded" },
          });
      }
      const missed = (sctx.openReminders?.() ?? []).filter(
        (r) => r.state === "missed" && r.day === today && r.actionId,
      );
      if (missed.length) {
        // Only reminders in notes this terminal may see: the rest are passed over unread, and
        // only the notes of those left are read, each once, notices and undated reminders too.
        const read = new Map<string, Map<string, { text: string; line: number }>>();
        const shown = missed.flatMap((r) => {
          if (!notes.find(r.path)) return [];
          let keys = read.get(r.path);
          if (!keys) {
            keys = new Map(
              scope.atHandReminders(r.path, macZone()).map((x) => [x.key, x] as const),
            );
            read.set(r.path, keys);
          }
          const t = keys.get(r.key);
          return t ? [{ r, t: { ...t, path: r.path } }] : [];
        });
        if (shown.length > 1)
          out.push({
            kind: "waiting",
            what: "reminders",
            title: `${shown.length} missed reminders`,
            target: "",
            reason: { kind: "waiting", words: "Missed today" },
          });
        else if (shown[0])
          out.push({
            kind: "waiting",
            what: "reminder",
            title: `${shown[0].r.time} ${wordsOf(shown[0].t.text)}`,
            target: shown[0].t.path,
            line: shown[0].t.line,
            reason: { kind: "missed", time: shown[0].r.time },
          });
      }
      return out;
    },
  };
}

const reason = z.object({
  kind: z.enum([
    "writing",
    "waiting",
    "missed",
    "opened-today",
    "most-days",
    "asked",
    "opened",
    "edited",
  ]),
  at: z.number().optional(),
  count: z.number().optional(),
  words: z.string().optional(),
  time: z.string().optional(),
});
const row = z.object({
  kind: z.enum(["carry-on", "waiting", "recent"]),
  what: z.enum([...OPEN_KINDS, "change", "captures", "filing", "reminder", "reminders"] as const),
  title: z.string(),
  target: z.string(),
  line: z.number().optional(),
  private: z.literal(true).optional(),
  /** A saved answer private only through what it was made from (docs/answer-privacy-plan.md, 7). */
  madeFrom: z.literal(true).optional(),
  reason,
  last: z.number().optional(),
});

const recentInput = z.object({
  note: z
    .string()
    .min(1)
    .max(4096)
    .optional()
    .describe("The note this tab shows: left out of the list"),
  limit: z.number().int().positive().max(MAX_ROWS).default(MAX_ROWS).describe("How many rows"),
  skip: z
    .array(z.enum(OPEN_KINDS))
    .max(OPEN_KINDS.length)
    .optional()
    .describe("Kinds of thing the asker cannot open, left out before ranking"),
});
const recentOutput = z.object({
  now: z.number(),
  rows: z.array(row),
  /** How many opens the record holds: the quiet line about it shows below 10. */
  remembered: z.number(),
  /** Whether the record is on: off, the list is by edit time and the quiet line never shows. */
  remembering: z.boolean(),
  quietLine: z.boolean(),
});

const done = (g: ReturnType<typeof gather>) => ({
  ...g,
  quietLine: g.remembering && g.remembered < FEW_OPENS,
});

export const recent = defineCommand({
  name: "recent",
  feature: "at-hand",
  summary: "At hand: what you were writing, what waits for you, and what you open most",
  input: recentInput,
  output: recentOutput,
  effects: { vault: "read", cache: "read" },
  forAgents: "use",
  clients: ["browser", "cli"],
  needsVault: true,
  run(ctx, { note, limit, skip }) {
    return done(gather(fullSources(ctx), ctx.now ?? Date.now(), { note, limit, skip }));
  },
  scoped(sctx, { note, limit, skip }) {
    sctx.scope.noteHidden();
    return done(gather(scopedSources(sctx), sctx.now ?? Date.now(), { note, limit, skip }));
  },
  format: (o) =>
    o.rows.length === 0
      ? "Notes you open will show here."
      : [
          "At hand:",
          ...o.rows.map(
            (r) => `  ${r.title}  ·  ${reasonWords(r.reason as Row["reason"], o.now, dayOf)}`,
          ),
          ...(o.quietLine
            ? ["", "Pompom remembers what you open, for 30 days on this computer."]
            : []),
        ].join("\n"),
});

const nextOutput = z.object({
  /** When the answer was given: a row's check follows Pompom's moves since then. */
  now: z.number(),
  notes: z.array(
    z.object({
      path: z.string(),
      title: z.string(),
      count: z.number(),
      private: z.literal(true).optional(),
      /** A saved answer private only through what it was made from (docs/answer-privacy-plan.md, 7). */
      madeFrom: z.literal(true).optional(),
    }),
  ),
});

function next(src: Sources, note: string, now: number) {
  const target = src.note(note);
  // A note this audience may not see is answered as one that does not exist: with nothing, as for
  // a note just moved or renamed, which the browser may still ask about under its old path.
  if (!target) return { now, notes: [] };
  const resolve = resolver(src, new Map());
  // Off, the kept opens are still read, and so let go past 30 days, but never used.
  const kept = src.opens();
  // Their notes in one go, not one lookup each (Codex, step 4).
  if (src.remembering) src.prefetch(kept.filter((x) => x.kind === "note").map((x) => x.path));
  return {
    now,
    notes: oftenNext(src.remembering ? kept : [], target.target, resolve, now).map(
      ({ thing, count }) => ({
        path: thing.target,
        title: thing.title,
        ...(thing.icon ? { icon: thing.icon } : {}),
        count,
        ...privateMark(thing),
      }),
    ),
  };
}

export const recentNext = defineCommand({
  name: "recent next",
  feature: "at-hand",
  summary: "Often next: the notes you usually open after this one",
  input: z.object({ note: z.string().min(1).max(4096).describe("The note's path") }),
  output: nextOutput,
  positional: ["note"],
  effects: { vault: "read", cache: "read" },
  forAgents: "use",
  clients: ["browser", "cli"],
  needsVault: true,
  run(ctx, { note }) {
    return next(fullSources(ctx), note, ctx.now ?? Date.now());
  },
  scoped(sctx, { note }) {
    return next(scopedSources(sctx), note, sctx.now ?? Date.now());
  },
  format: (o) =>
    o.notes.length === 0
      ? "Nothing yet: notes you often open after this one show here."
      : o.notes
          .map((n) => `  ${n.title}  ·  After this note ${n.count} times in 30 days`)
          .join("\n"),
});

/**
 * Whether a row's note is still there, asked when the row is chosen (docs/at-hand-plan.md,
 * section 7): the bar's answer is held still while it is open, so a note may have gone meanwhile.
 * One gone is followed through Pompom's own renames and moves to where it is now, by the journal's
 * moves, never by its title, so a namesake is never taken for it (Codex's recheck, 6 November
 * 2026). Pompom's own screens only, which show every note.
 */
const isNotePath = (path: string) =>
  /\.md$/i.test(path) && !path.split("/").some((p) => p.startsWith(".") || p === "");

function noteThere(ctx: Context, path: string): boolean {
  try {
    return statSync(ctx.vault().resolve(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * Where Pompom moved this path since the row's answer, following each later move in order, at
 * most 20 steps. Only moves after the answer count, each after the one before: an older move
 * from the same path was of another note that once stood there (the Claude review, 6 November
 * 2026).
 */
function movedTo(
  ctx: Context,
  path: string,
  since: number,
  mayFollow: (to: string) => boolean = () => true,
): string | undefined {
  const step = ctx
    .writer()
    .records.db.prepare(
      "select o.to_path as to_path, o.change_id as change from change_ops o join changes c on c.id = o.change_id where o.op = 'move' and o.path = ? and o.done = 1 and c.state = 'done' and o.to_path is not null and c.at >= ? and o.change_id > ? order by o.change_id, o.seq limit 1",
    );
  let at = path;
  let after = 0;
  const seen = new Set([path]);
  // The whole chain first, then where it ends: a note standing now at a path it passed through
  // is another one (Codex's round 3, 6 November 2026).
  for (let i = 0; i < 20; i++) {
    const row = step.get(at, since, after) as { to_path: string; change: number } | undefined;
    if (!row) break;
    if (seen.has(row.to_path) || !mayFollow(row.to_path)) return undefined;
    after = row.change;
    at = row.to_path;
    seen.add(at);
  }
  if (at === path || inTrash(at) || !isNotePath(at)) return undefined;
  return noteThere(ctx, at) ? at : undefined;
}

/**
 * Whether one note alone was moved from this path, and Pompom has recorded nothing there since (its
 * seven days): a path used again may have held another note. Read from the versions, which hold a
 * note made there too; the journal's steps do not.
 */
const movedOnce = (ctx: Context, path: string): boolean => {
  const moved = ctx
    .writer()
    .records.db.prepare("select moved from versions where path = ? order by id desc")
    .pluck()
    .all(path) as (number | null)[];
  return moved[0] != null && moved.filter((m) => m !== null).length === 1;
};

/**
 * Whether one note alone has come to this path in those seven days, the one moved here: where
 * another was made or moved in too, whichever stands there now may not be the one asked for
 * (Codex, 17 December 2026). A version with no words is kept as a note comes to a path.
 */
const cameOnce = (ctx: Context, path: string): boolean =>
  (ctx
    .writer()
    .records.db.prepare("select count(*) from versions where path = ? and hash is null")
    .pluck()
    .get(path) as number) === 1;

export const recentCheck = defineCommand({
  name: "recent check",
  feature: "at-hand",
  summary:
    "Whether a note At hand lists is still there, or where Pompom moved it (Pompom's own screens only)",
  input: z.object({
    path: z.string().min(1).max(4096),
    /** When the row's answer was given (its `now`): only Pompom's moves since then are followed. */
    since: z.number().int().nonnegative().optional(),
    /**
     * An address with no time of its own (Back, a capture's note, another tab): followed only where
     * one note alone was moved from here and nothing was made here since, so it is that note's.
     */
    once: z.boolean().default(false),
  }),
  output: z.object({ there: z.boolean(), movedTo: z.string().optional() }),
  effects: { vault: "read", cache: "read" },
  clients: ["browser"],
  needsVault: true,
  run(ctx, { path, since: asked, once }) {
    if (!isNotePath(path)) return { there: false };
    if (noteThere(ctx, path)) return { there: true };
    let to: string | undefined;
    try {
      // Without a time, nothing is followed but a move no other note's can be mistaken for: a
      // row's note is never guessed.
      if (asked !== undefined) to = movedTo(ctx, path, asked);
      else if (once && movedOnce(ctx, path)) to = movedTo(ctx, path, 0, (at) => cameOnce(ctx, at));
    } catch {
      to = undefined;
    }
    return to ? { there: false, movedTo: to } : { there: false };
  },
  format: (o) => (o.there ? "There." : o.movedTo ? `Moved to ${o.movedTo}.` : "Not there."),
});

/** The At hand tab's limits (docs/at-hand-tab-plan.md, sections 3 and 4). */
export const TAB_NEXT = 6;
export const TAB_TODAY = 5;
export const TAB_RECENT = 10;

const nextRow = z.object({
  path: z.string(),
  title: z.string(),
  /** The note's icon, one emoji, when it has one (docs/emoji-plan.md, section 6). */
  icon: z.string().nullable().optional(),
  /** Often after this note, or linked from today's daily note. */
  reason: z.enum(["often", "today"]),
  /** For Often next: how many times in 30 days. */
  count: z.number().optional(),
  private: z.literal(true).optional(),
  /** A saved answer private only through what it was made from (docs/answer-privacy-plan.md, 7). */
  madeFrom: z.literal(true).optional(),
});

/**
 * The At hand tab's groups in one answer, composed here so each thing is listed once:
 * Pinned (in the kept order), Next (Often next, then the notes today's daily note links to) and
 * Recent (the bar's answer without its Waiting rows, ten rows, leaving out pins and Next before
 * candidates are gathered).
 */
function atHandGroups(
  src: Sources,
  now: number,
  o: { note?: string | undefined; limit: number; skip?: readonly string[] | undefined },
) {
  const skip = new Set(o.skip ?? []);
  // A kind the asker cannot open is left out of every group, pins included (Codex, 7 November 2026).
  const pinned = src.pins().filter((p) => !skip.has(p.kind));
  const taken = new Set(pinned.map((p) => p.path));
  const notes = !skip.has("note");
  const daily = dailyPathOf(dayOf(now));
  // A note this audience may not see is answered as no note in front.
  const front = o.note ? src.note(o.note) : null;
  if (o.note) taken.add(front?.target ?? o.note);
  const next: z.infer<typeof nextRow>[] = [];
  // The opens are read and resolved once, for Often next and Recent alike (step 4's bench). Not
  // when the asker cannot open notes: Recent then resolves no note, so it learns no note's edit.
  const shared = notes ? readOpens(src, skip) : undefined;
  // Next lists notes alone: none for an asker that cannot open them.
  if (front && notes) {
    const kept = shared?.kept ?? src.opens();
    const often = oftenNext(
      src.remembering ? kept : [],
      front.target,
      shared?.found ?? resolver(src, new Map()),
      now,
      taken,
    );
    for (const { thing, count } of often) {
      next.push({
        path: thing.target,
        title: thing.title,
        ...(thing.icon ? { icon: thing.icon } : {}),
        reason: "often",
        count,
        ...privateMark(thing),
      });
      taken.add(thing.target);
    }
  }
  // On today's daily note (and on Today, which shows it) its links are on the screen already.
  if (notes && front?.target !== daily) {
    let today = 0;
    for (const l of src.dailyLinks(daily)) {
      if (next.length >= TAB_NEXT || today >= TAB_TODAY) break;
      if (taken.has(l.path) || l.path === daily) continue;
      next.push({
        path: l.path,
        title: l.title,
        ...(l.icon ? { icon: l.icon } : {}),
        reason: "today",
        ...privateMark(l),
      });
      taken.add(l.path);
      today++;
    }
  }
  const g = gather(
    src,
    now,
    {
      note: o.note,
      limit: o.limit,
      skip: o.skip,
      leave: taken,
      max: TAB_RECENT,
      noWaiting: true,
    },
    shared,
  );
  // Outside the vault (decided 8 November 2026): last opened first, then newest opened.
  const outside = src.grants?.();
  const lastOpen = new Map<string, number>();
  if (src.remembering)
    for (const x of shared?.kept ?? src.opens())
      if (x.kind === "outside" && x.at > (lastOpen.get(x.path) ?? 0)) lastOpen.set(x.path, x.at);
  const when = (r: { id: string; at: number }) => Math.max(lastOpen.get(r.id) ?? 0, r.at);
  return {
    now,
    pinned,
    next,
    recent: g.rows,
    ...(outside ? { outside: [...outside].sort((x, y) => when(y) - when(x)) } : {}),
    remembered: g.remembered,
    remembering: g.remembering,
    quietLine: g.remembering && g.remembered < FEW_OPENS,
  };
}

export const atHand = defineCommand({
  name: "at-hand",
  feature: "at-hand",
  summary: "The At hand tab: your pins, what comes next from this note, and what you open most",
  input: z.object({
    note: z
      .string()
      .min(1)
      .max(4096)
      .optional()
      .describe("The note in front: Often next is for it, and it is left out"),
    limit: z
      .number()
      .int()
      .positive()
      .max(TAB_RECENT)
      .default(TAB_RECENT)
      .describe("How many Recent rows (six on a phone)"),
    skip: z
      .array(z.enum(OPEN_KINDS))
      .max(OPEN_KINDS.length)
      .optional()
      .describe("Kinds of thing the asker cannot open, left out before ranking"),
  }),
  output: z.object({
    now: z.number(),
    pinned: z.array(pinOutput),
    next: z.array(nextRow),
    recent: z.array(row),
    /** Files and folders opened from outside the vault; absent where that piece is off or hidden. */
    outside: z.array(grantRow).optional(),
    remembered: z.number(),
    remembering: z.boolean(),
    quietLine: z.boolean(),
  }),
  effects: { vault: "read", cache: "read" },
  forAgents: "use",
  clients: ["browser", "cli"],
  needsVault: true,
  run(ctx, i) {
    return atHandGroups(fullSources(ctx), ctx.now ?? Date.now(), i);
  },
  scoped(sctx, i) {
    sctx.scope.noteHidden();
    return atHandGroups(scopedSources(sctx), sctx.now ?? Date.now(), i);
  },
  format: (o) => {
    const lines: string[] = [];
    if (o.pinned.length)
      lines.push("Pinned:", ...o.pinned.map((p) => `  ${p.title}${p.gone ? "  (gone)" : ""}`));
    if (o.next.length)
      lines.push(
        "Next:",
        ...o.next.map(
          (n) =>
            `  ${n.title}  ·  ${n.reason === "often" ? "Often after this note" : "In today's note"}`,
        ),
      );
    if (o.recent.length)
      lines.push(
        "Recent:",
        ...o.recent.map(
          (r) => `  ${r.title}  ·  ${reasonWords(r.reason as Row["reason"], o.now, dayOf)}`,
        ),
      );
    if (lines.length === 0)
      return "What you open shows here, and what you pin stays at the top. Pin a note with pompom pin add.";
    if (o.quietLine)
      lines.push("", "Pompom remembers what you open, for 30 days on this computer.");
    return lines.join("\n");
  },
});

export const AT_HAND_COMMANDS = [
  recentRecord,
  recentForget,
  recent,
  recentNext,
  recentCheck,
  atHand,
];
