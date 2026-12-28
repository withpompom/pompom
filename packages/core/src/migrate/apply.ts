// Writing a planned move in (docs/migrate-plan.md, section 5): a save point first, the files in
// journalled batches through the safe-write path, each source file checked against the hash taken
// when it was read; a note saying what arrived, with where each file came from in a CSV beside it
// (private ones in Private/); and the run recorded in pompom.yaml, so it is never run twice and can
// be undone even after the cache is gone. Undo moves the run's files to the trash as one deletion,
// keeping any changed since.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, statfsSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "../commands/context.ts";
import { CommandError } from "../commands/registry.ts";
import { type Entry, trashFolderOps } from "../files/trash.ts";
import { taskHashes } from "../tasks/quiet.ts";
import { defuseRepeats } from "../tasks/repeat.ts";
import { dayOn } from "../tasks/task-writes.ts";
import { dayOfPath } from "../tasks/tasks.ts";
import {
  isBlankNote,
  type MigrationRecord,
  pathHash,
  randomId,
  readSettings,
  setSetting,
} from "../vault/settings.ts";
import type { ChangeOp } from "../write/journal.ts";
import { VaultLock } from "../write/lock.ts";
import { sha256 } from "../write/records.ts";
import { WriteConflict } from "../write/writer.ts";
import { csv, parseCsv } from "./csv.ts";
import { SOURCE_DESCRIPTION } from "./kinds.ts";
import { type Choices, type Plan, SOURCE_NAME, type SourceKind } from "./plan.ts";
import { movingIn, setMoving } from "./progress.ts";
import { hashOf, SourceError, type SourceFile, type SourceListing } from "./source.ts";

/**
 * A batch: about a twentieth of the run, so its progress can be shown as it goes, between 50 and
 * 500 files, or 64 MB, whichever comes first. Each batch is one checkpoint in history.
 */
export const batchFiles = (total: number) => Math.min(500, Math.max(50, Math.ceil(total / 20)));
const BATCH_BYTES = 64 * 1024 * 1024;
const AUTHOR = "you";
/** The run's note, by source: `Moved in from Obsidian`. */
const summaryName = (from: SourceKind) => `Imported from ${SOURCE_NAME[from]}`;
/** The name runs before 22 October 2026 gave their note, still found for undo. */
const oldSummaryName = (from: SourceKind) => `Moved in from ${SOURCE_NAME[from]}`;
/** The undo line a run's note has, as written before 22 October 2026 and since; group 1 or 2 is its id. */
const UNDO_LINE =
  /^(?:To undo moving in, run `pompom migrate undo ([^`]+)`\.|To undo this import, choose Undo beside it in Settings, Import \(its id is `([^`]+)`\)\.) Notes you have changed since stay as they are\.$/gm;
/** The folders every vault has from the start, kept even when a run's undo empties them. */
const OWN = ["Inbox", "Daily", "Attachments", "Private"];

export interface Applied {
  id: string;
  files: number;
  summary: string;
  /** Batches written, each one history checkpoint. */
  parts: number;
}

/** The source by a hash of where it is, so pompom.yaml never names it. */
export const sourceKey = (root: string, from: string) =>
  createHash("sha256")
    .update(`${from}\0${realpathSync(root)}`)
    .digest("hex")
    .slice(0, 32);

/**
 * The run's three files, numbered together (`Moved in from Obsidian 2.md`, `… 2.csv` and the
 * private `… 2 (private).csv`), so each run's lists go with its note.
 */
function runFiles(
  ctx: Context,
  from: SourceKind,
): { summary: string; publicCsv: string; privateCsv: string } {
  const w = ctx.writer();
  const SUMMARY = summaryName(from);
  for (let n = 1; ; n++) {
    const base = n === 1 ? SUMMARY : `${SUMMARY} ${n}`;
    const files = {
      summary: `${base}.md`,
      publicCsv: `${base}.csv`,
      privateCsv: `Private/${base} (private).csv`,
    };
    if (Object.values(files).every((p) => w.hashOf(p) === null)) return files;
  }
}

/**
 * Move a planned notebook in. One at a time in a vault: a second is refused while one is under way,
 * and how far it has got is cleared however it ends.
 */
export async function applyPlan(ctx: Context, plan: Plan, o: ApplyOptions): Promise<Applied> {
  const root = ctx.vault().root;
  if (movingIn(root))
    throw new CommandError(
      "refused",
      "Another import is under way in this vault. Wait for it to finish, then try again.",
    );
  // And across processes, by the vault itself whatever cache each uses: an exclusive lock the system
  // lets go of when its holder ends, however it ends, so none is ever left stale (Codex).
  const held = VaultLock.tryAcquire(realpathSync(root), "moving a notebook in", "migrate");
  if (!(held instanceof VaultLock))
    throw new CommandError(
      "refused",
      "Another import is under way in this vault. Wait for it to finish, then try again.",
    );
  const lock = () => held.release();
  setMoving(root, { id: "", done: 0, total: plan.files.length, phase: "writing" });
  try {
    return await applyNow(ctx, plan, o);
  } finally {
    setMoving(root, null);
    lock();
  }
}

interface ApplyOptions {
  root: string;
  listing: SourceListing;
  choices: Choices;
  label: string;
  from: SourceKind;
  /** A source file's bytes, as listed: from its folder, or from its zip. */
  read: (f: SourceFile) => Buffer;
  /** Where each file was in the source, when its listed path was made from it (Notion). */
  origin?: Map<string, string> | undefined;
  /** The user has read the links the report says would reach something else. */
  acceptLinks?: boolean | undefined;
  /** Told after each batch: files written so far, and in all. */
  progress?: (done: number, total: number) => void;
}

async function applyNow(ctx: Context, plan: Plan, o: ApplyOptions): Promise<Applied> {
  const vault = ctx.vault();
  const writer = ctx.writer();
  const key = sourceKey(o.root, o.from);
  const settings = readSettings(vault).settings;
  const before = settings.migrations.find((m) => m.source === key && !m.undone);
  if (before)
    throw new CommandError(
      "refused",
      `This notebook was imported already (${before.label}). To import it again, undo that first: Undo beside it in Settings, Import, or pompom import undo ${before.id}.`,
    );
  // Links that would reach something else, said in the report, are moved in only once the user has read
  // them and said so (Codex).
  const risky = plan.report.needs.existingLinks.length + plan.report.needs.unclearLinks.length;
  if (risky && !o.acceptLinks)
    throw new CommandError(
      "refused",
      `${risky} ${risky === 1 ? "link" : "links"} would reach something else after importing (see the report's existing and unclear links). Once you have read them, import again saying you accept them (--accept-links).`,
    );
  // Space: the files, git's copy of what goes in history, and the index.
  try {
    const s = statfsSync(realpathSync(vault.root));
    const need = plan.report.bytes * 2.5;
    if (s.bavail * s.bsize < need)
      throw new CommandError(
        "refused",
        `There is not enough space: importing needs about ${Math.ceil(need / 1024 / 1024)} MB.`,
      );
  } catch (error) {
    if (error instanceof CommandError) throw error;
  }
  // The private tags chosen are in force before any note they make private arrives.
  const tags = (plan.choices.privateTags ?? []).map((t) => t.replace(/^#/, ""));
  const newTags = tags.filter((t) => !settings.private_tags.includes(t));
  if (newTags.length)
    setSetting(writer, "private_tags", [...settings.private_tags, ...newTags], { author: AUTHOR });
  // A save point first, so the whole vault as it was can be seen and gone back to.
  try {
    await (await ctx.historyReady()).savepoint(
      `Before importing from ${SOURCE_NAME[o.from]} (${o.label})`,
      AUTHOR,
    );
  } catch {
    // History not ready: the run is still one set of changes, undone as one.
  }

  const id = `${new Date(ctx.now).toISOString().slice(0, 10)}-${randomId(6)}`;
  // What each file will hold, by its hash: the rewritten text, or the bytes read for the report.
  // Public files first, so the public list's places run 0, 1, 2 with no gaps where private files
  // fell between them (Codex's audit, 16.6).
  const planned = [
    ...plan.files.filter((f) => !f.private),
    ...plan.files.filter((f) => f.private),
  ].map((f) => ({
    file: f,
    // Of the bytes as they are written (arriving), so an undo knows a file nobody changed.
    hash:
      f.text !== undefined
        ? sha256(arriving(f.target, f.text, Buffer.alloc(0)))
        : (f.plainHash ?? f.hash),
  }));
  const SUMMARY = summaryName(o.from);
  const { summary, publicCsv, privateCsv } = runFiles(ctx, o.from);
  const remind = (plan.choices.remindFolders ?? []).map((f) => f.replace(/^\/+|\/+$/g, ""));
  // Today's note, a later day's, and one that was open here already are written in again, so there
  // only the arriving tasks are quiet, each by its words; what the user adds reminds.
  const today = dayOn(ctx.now);
  const byPath = new Map(o.listing.files.map((f) => [f.path, f]));
  const quiet: string[] = [];
  for (const f of plan.files) {
    if (f.kind !== "note" || !f.tasks) continue;
    if (remind.some((r) => f.source === r || f.source.startsWith(`${r}/`))) continue;
    const goesOn = f.target === `Daily/${f.day}.md` && (f.fills || (f.day as string) >= today);
    if (!goesOn) {
      quiet.push(pathHash(f.target));
      continue;
    }
    const listed = byPath.get(f.source);
    if (!listed) throw new CommandError("conflict", `${f.source} is no longer in the notebook.`);
    const raw = o.read(listed);
    if (hashOf(raw) !== f.hash)
      throw new CommandError("conflict", `${f.source} changed since the report.`);
    // As the note will be written.
    quiet.push(...taskHashes(f.target, arriving(f.target, f.text, raw).toString("utf8")));
  }
  // 1. The run is recorded, and its lists written, before any file arrives: a run cut short by a
  // crash is still known, refused a second time, and undone by its lists.
  // Each file's place in the run: undoing a run cut short takes only the files that arrived.
  const header = ["from", "to", "sha256", "n"];
  const rows = (priv: boolean) =>
    planned
      .map((w, n) => ({ w, n }))
      .filter(({ w }) => w.file.private === priv)
      .map(({ w, n }) => [
        o.origin?.get(w.file.source) ?? w.file.source,
        w.file.target,
        w.hash,
        String(n),
      ]);
  const summaryText = (done: boolean) =>
    summaryOf(plan, { id, publicCsv, done, now: ctx.now, from: o.from });
  const starting = summaryText(false);
  const lists = {
    public: csv([header, ...rows(false)]),
    private: csv([header, ...rows(true), ["(the notebook)", realpathSync(o.root), "", ""]]),
  };
  setSetting(
    writer,
    "migrations",
    [
      ...readSettings(vault).settings.migrations,
      {
        id,
        label: o.label,
        source: key,
        at: ctx.now,
        files: plan.files.length,
        from: o.from,
        note: summary,
        partial: true,
        done: 0,
        // What its own note and lists hold as written: undo takes them only if unchanged (Codex).
        own: [starting, lists.public, lists.private].map((t) => sha256(Buffer.from(t, "utf8"))),
        ...(quiet.length ? { quiet } : {}),
      },
    ],
    { author: AUTHOR },
  );
  try {
    writer.change({
      kind: "migrate",
      author: AUTHOR,
      reason: `${SUMMARY}: starting`,
      ops: [
        { op: "create", path: summary, content: starting },
        { op: "create", path: publicCsv, content: lists.public },
        { op: "create", path: privateCsv, content: lists.private },
      ],
    });
  } catch (error) {
    // Nothing was written: the record goes as undone, so moving in can be tried again.
    setSetting(
      writer,
      "migrations",
      readSettings(vault).settings.migrations.map((m) =>
        m.id === id ? { ...m, undone: true } : m,
      ),
      { author: AUTHOR },
    );
    throw error;
  }

  // 2. The files, in batches.
  const batches: (typeof planned)[] = [];
  let batch: typeof planned = [];
  let bytes = 0;
  for (const w of planned) {
    if (batch.length >= batchFiles(planned.length) || bytes >= BATCH_BYTES) {
      batches.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(w);
    bytes += w.file.text !== undefined ? Buffer.byteLength(w.file.text) : w.file.size;
  }
  if (batch.length) batches.push(batch);
  const record = (fields: Partial<MigrationRecord>) =>
    setSetting(
      writer,
      "migrations",
      readSettings(vault).settings.migrations.map((m) => (m.id === id ? { ...m, ...fields } : m)),
      { author: AUTHOR },
    );
  // The user's notes that the arriving names touch, as they were when planned: checked before each batch.
  const watched = plan.watch();
  let landed = 0;
  // Said as it goes: on the screen through `migrate status`, and in the terminal on its own.
  const tell = (done: number) => {
    setMoving(vault.root, { id, done, total: planned.length, phase: "writing" });
    o.progress?.(done, planned.length);
  };
  tell(0);
  try {
    for (const [i, part] of batches.entries()) {
      // The index first takes in edits made meanwhile, so a link just added is seen (Codex).
      await ctx.options.settle?.();
      if (plan.watch() !== watched)
        throw new CommandError(
          "conflict",
          "One of your notes with a link the arriving notes would touch changed while importing.",
        );
      const ops: ChangeOp[] = [];
      for (const { file: f } of part) {
        const listed = byPath.get(f.source);
        if (!listed)
          throw new CommandError("conflict", `${f.source} is no longer in the notebook.`);
        const raw = o.read(listed);
        // The file as it was read for the report, or the run stops.
        if (hashOf(raw) !== f.hash)
          throw new CommandError("conflict", `${f.source} changed since the report.`);
        const content = arriving(f.target, f.text, raw);
        // In the blank day's place, looked at again now: anything set or written there since the
        // report, if only an id, stops the run.
        const blank = f.fills ? writer.read(f.target) : null;
        if (f.fills && !blank)
          throw new CommandError("conflict", `${f.target} was taken away while importing.`);
        if (blank && sha256(blank) !== f.fills) throw new WriteConflict(f.target, sha256(blank));
        ops.push(
          blank
            ? // Another whole note: its first lines are its own, never words joined to the blank's.
              { op: "write", path: f.target, content, expected: sha256(blank), whole: true }
            : { op: "create", path: f.target, content },
        );
      }
      // Recorded before the batch, so a crash after it lands never leaves its files out of an undo.
      record({ done: landed + part.length, landed });
      writer.change({
        kind: "migrate",
        author: AUTHOR,
        reason:
          batches.length > 1
            ? `${SUMMARY}, part ${i + 1} of ${batches.length}`
            : `${SUMMARY}: ${plan.files.length} files`,
        ops,
      });
      landed += part.length;
      tell(landed);
      // Give way between batches: a save waiting, a search, the screen.
      await new Promise((r) => setImmediate(r));
    }
  } catch (error) {
    // Stopped part way: the batch that failed was taken back by the journal, so only the batches
    // before it count; everything the run wrote goes to the trash, as an undo would.
    setMoving(vault.root, { id, done: landed, total: planned.length, phase: "undoing" });
    record({ done: landed, landed });
    undoHeld(ctx, id);
    if (error instanceof WriteConflict)
      throw new CommandError(
        "conflict",
        `${error.path} was taken in your vault while importing. Nothing was kept; run pompom import again for a new report.`,
      );
    // A source file changed or replaced since the report (read refused it) is a conflict too.
    if (
      (error instanceof CommandError && error.code === "conflict") ||
      error instanceof SourceError
    )
      throw new CommandError(
        "conflict",
        `${error.message} Nothing was kept; run pompom import again for a new report.`,
      );
    throw error;
  }

  // 3. Done: the note says so, and the record is complete.
  // The note as written, never over an edit the user made to it meanwhile (Codex).
  const finished = summaryText(true);
  // Its hash joins the run's own first, so a stop between the two writes still lets undo take the
  // finished note as the run's (Codex's test-gap audit, 26 October 2026).
  setSetting(
    writer,
    "migrations",
    readSettings(vault).settings.migrations.map((m) =>
      m.id === id ? { ...m, own: [...(m.own ?? []), sha256(Buffer.from(finished, "utf8"))] } : m,
    ),
    { author: AUTHOR },
  );
  try {
    writer.write({
      path: summary,
      content: finished,
      expected: sha256(Buffer.from(starting, "utf8")),
      author: AUTHOR,
      reason: `${SUMMARY}: done`,
    });
  } catch (error) {
    if (!(error instanceof WriteConflict)) throw error;
  }
  setSetting(
    writer,
    "migrations",
    readSettings(vault).settings.migrations.map((m) => {
      if (m.id !== id) return m;
      const { partial: _, ...rest } = m;
      return {
        ...rest,
        done: planned.length,
        // What the run's own note and lists held as written: undo takes them only if unchanged.
        own: [starting, finished, lists.public, lists.private].map((t) =>
          sha256(Buffer.from(t, "utf8")),
        ),
      };
    }),
    { author: AUTHOR },
  );
  return { id, files: plan.files.length, summary, parts: batches.length };
}

/** The note saying what arrived; while the run is under way, that it is. */
function summaryOf(
  plan: Plan,
  o: { id: string; publicCsv: string; done: boolean; now: number; from: SourceKind },
): string {
  const r = plan.report.counts;
  // This note is public: it counts only what arrived outside Private (Codex). Private files are
  // listed, and so counted, in the private list alone.
  const pub = plan.files.filter((f) => !f.private);
  const notes = pub.filter((f) => f.kind === "note").length;
  const others = pub.length - notes;
  const name = SOURCE_NAME[o.from];
  const SUMMARY = summaryName(o.from);
  const what0 = SOURCE_DESCRIPTION[o.from];
  const date = new Date(o.now).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  // Public facts only: instructions made inert and links written again, outside Private (Codex).
  const inert = plan.report.inert.filter((i) => !/^private\//i.test(i.to)).length;
  const facts = [
    r.daily ? `- ${r.daily} daily ${r.daily === 1 ? "note is" : "notes are"} in Daily.` : "",
    r.private ? "- What went into Private is listed in Private only." : "",
    r.linksRewritten && !r.private
      ? `- ${r.linksRewritten} ${r.linksRewritten === 1 ? "link was" : "links were"} written again to reach what ${r.linksRewritten === 1 ? "it" : "they"} reached in ${name}.`
      : r.linksRewritten
        ? `- Links were written again to reach what they reached in ${name}.`
        : "",
    inert
      ? `- ${inert === 1 ? "1 file Pompom would have read as instructions arrived as an ordinary note" : `${inert} files Pompom would have read as instructions arrived as ordinary notes`}, named "(from ${name})".`
      : "",
  ].filter(Boolean);
  const what = `${notes} ${notes === 1 ? "note" : "notes"} and ${others} other ${others === 1 ? "file" : "files"}${r.private ? " outside Private" : ""}`;
  return [
    `# ${SUMMARY}`,
    "",
    o.done
      ? `On ${date}, ${what} were copied in from ${what0}, which is as it was.`
      : `On ${date}, ${what} began to be copied in from ${what0}. If this line is still here, it was cut short: undo it below, then import again.`,
    ...(facts.length ? ["", ...facts] : []),
    "",
    `Where each file came from: [[${o.publicCsv}]].`,
    "",
    `To undo this import, choose Undo beside it in Settings, Import (its id is \`${o.id}\`). Notes you have changed since stay as they are.`,
    "",
  ].join("\n");
}

/** Move these files to the trash as one deletion; those changed since are left. */
function trashWritten(
  ctx: Context,
  files: Entry[],
  from: SourceKind,
): { trashed: string[]; kept: string[] } {
  const SUMMARY = summaryName(from);
  const writer = ctx.writer();
  const now: Entry[] = [];
  const kept: string[] = [];
  for (const f of files) {
    const hash = writer.hashOf(f.path);
    if (hash === null) continue;
    if (hash === f.hash) now.push(f);
    else kept.push(f.path);
  }
  if (now.length) {
    const { ops } = trashFolderOps(SUMMARY, now, { author: AUTHOR, now: ctx.now });
    writer.change({ kind: "migrate undo", author: AUTHOR, reason: `Undid: ${SUMMARY}`, ops });
    // The folders the run made go when empty; the vault's own (Daily, Inbox…) always stay.
    const root = ctx.vault().root;
    const own = OWN.filter((f) => existsSync(join(root, f)));
    writer.tidyFolders(now.map((f) => f.path));
    for (const f of own) mkdirSync(join(root, f), { recursive: true });
  }
  return { trashed: now.map((f) => f.path), kept };
}

/**
 * Undo a run: every file it wrote that is as it wrote it goes to the trash, as one deletion that can
 * itself be put back; the files changed since are kept and named. Read from the run's CSVs, which
 * are in the vault, so it works after the cache is gone.
 */
export function undoRun(ctx: Context, id: string): { trashed: number; kept: string[] } {
  // One import or undo at a time, across processes (Codex: an undo during an import left files).
  const root = ctx.vault().root;
  const held = VaultLock.tryAcquire(realpathSync(root), "undoing an import", "migrate");
  if (!(held instanceof VaultLock) || movingIn(root))
    throw new CommandError(
      "refused",
      "An import is under way in this vault. Wait for it to finish, then undo it.",
    );
  try {
    return undoHeld(ctx, id);
  } finally {
    held.release();
  }
}

/** Undo with the import lock held: by `undoRun`, or by an import putting back what it wrote. */
function undoHeld(ctx: Context, id: string): { trashed: number; kept: string[] } {
  const vault = ctx.vault();
  const writer = ctx.writer();
  const settings = readSettings(vault).settings;
  const run = settings.migrations.find((m) => m.id === id);
  if (!run) throw new CommandError("not_found", `No import is called ${id}.`);
  if (run.undone) throw new CommandError("refused", `${run.label} was undone already.`);
  // Read for a day's note alone: any other kept file may be of any kind and size.
  // Null if it cannot be, as one grown past what a string holds: undo is past its moves by then.
  const textAt = (path: string): string | null => {
    try {
      return writer.read(path)?.toString("utf8") ?? null;
    } catch {
      return null;
    }
  };
  const markUndone = (kept: string[] = []) => {
    // Notes kept because the user changed them keep their quiet tasks quiet (Codex).
    const days = kept.filter(dayOfPath).map((p) => [p, textAt(p)] as const);
    const keptHashes = new Set([
      ...kept.map(pathHash),
      ...days.flatMap(([p, text]) => (text === null ? [] : taskHashes(p, text))),
    ]);
    // With a day that cannot be read, all stay: each hash names its own note, so no other is silenced.
    const unread = days.some(([, text]) => text === null);
    const keptQuiet = (run.quiet ?? []).filter((h) => unread || keptHashes.has(h));
    setSetting(
      writer,
      "migrations",
      readSettings(vault).settings.migrations.map((m) =>
        m.id === id ? { ...m, undone: true, ...(keptQuiet.length ? { keptQuiet } : {}) } : m,
      ),
      { author: AUTHOR },
    );
  };
  // A run cut short before any file arrived has nothing to take back.
  const nothingLanded = run.partial === true && !run.done;
  const from: SourceKind = run.from ?? "obsidian";
  const base =
    run.note?.replace(/\.md$/, "") ?? runFilesOf(ctx, id, from)?.summary.replace(/\.md$/, "");
  const lists = base
    ? (
        [
          [`${base}.csv`, false],
          [`Private/${base} (private).csv`, true],
        ] as const
      ).map(([path, priv]) => ({ path, priv, bytes: writer.read(path) }))
    : [];
  // Both lists, or nothing is moved: half an undo would leave files no record can find (Codex).
  if (!base || lists.some((l) => !l.bytes)) {
    if (nothingLanded) {
      markUndone();
      return { trashed: 0, kept: [] };
    }
    throw new CommandError(
      "refused",
      `The lists of what ${run.label} brought in are not all there, so it cannot be undone file by file. Put them back from the trash or history first.`,
    );
  }
  // The lists only as the run wrote them: rows edited to name other notes are never followed (Codex).
  // A run recorded without them (before 18 October 2026) cannot show its lists are its own, so it
  // is not undone file by file either (Codex).
  if (!run.own || lists.some((l) => !run.own?.includes(sha256(l.bytes as Buffer))))
    throw new CommandError(
      "refused",
      `The lists of what ${run.label} brought in have changed since it wrote them, so it cannot be undone file by file. Put them back from the trash or history first.`,
    );
  const entries: Entry[] = [];
  const unsure = new Set<string>();
  const done = run.done ?? Number.POSITIVE_INFINITY;
  // The two lists together name every file of the run once, by its place: one cut short or edited
  // would leave files no record can find, so nothing moves (Codex).
  const places = new Set<number>();
  for (const l of lists)
    for (const row of parseCsv((l.bytes as Buffer).toString("utf8")).slice(1))
      if (row[3] !== undefined && /^\d+$/.test(row[3])) places.add(Number(row[3]));
  if (places.size !== run.files || [...places].some((n) => n >= run.files))
    throw new CommandError(
      "refused",
      `The lists of what ${run.label} brought in have changed, so it cannot be undone file by file. Put them back from the trash or history first.`,
    );
  for (const l of lists) {
    for (const row of parseCsv((l.bytes as Buffer).toString("utf8")).slice(1)) {
      if (!row[1] || !row[2] || !/^[0-9a-f]{64}$/.test(row[2])) continue;
      // Only files that arrived: a planned one never written may be someone else's now (Codex).
      if (row[3] !== undefined && /^\d+$/.test(row[3]) && Number(row[3]) >= done) continue;
      // In the batch a stop cut short, which may not have landed.
      if (run.partial && Number(row[3]) >= (run.landed ?? done)) unsure.add(row[1]);
      entries.push({ path: row[1], hash: row[2], private: l.priv });
    }
  }
  // The run's own note and lists, only as they were written: an edit the user made is kept (Codex).
  const own = new Set(run.own ?? []);
  for (const [path, priv] of [
    [`${base}.md`, false],
    ...lists.map((l) => [l.path, l.priv] as const),
  ] as const) {
    const hash = writer.hashOf(path);
    if (hash && own.has(hash)) entries.push({ path, hash, private: priv });
  }
  const result = trashWritten(ctx, entries, from);
  // Cut short in the batch that would have replaced a blank day's note: it was never the run's, nor
  // changed. One of a batch known to have landed was, and is named.
  const kept = result.kept.filter(
    (p) => !(unsure.has(p) && dayOfPath(p) && isBlankNote(textAt(p) ?? "-")),
  );
  markUndone(kept);
  return { trashed: result.trashed.length, kept };
}

/** The run's note and lists: the numbered set whose note names this run. */
function runFilesOf(
  ctx: Context,
  id: string,
  from: SourceKind,
): { summary: string; lists: [string, boolean][] } | null {
  const writer = ctx.writer();
  // Its note names it by id: `pompom migrate undo <id>` before 22 October 2026, `<id>` since.
  for (const SUMMARY of [summaryName(from), oldSummaryName(from)])
    for (let n = 1; n < 1000; n++) {
      const base = n === 1 ? SUMMARY : `${SUMMARY} ${n}`;
      const note = writer.read(`${base}.md`)?.toString("utf8");
      if (note === undefined) continue;
      // Its own: every undo line Pompom wrote in it, each a line of its own, names this run and no
      // other. A note quoting another run's line is no run's note (Codex).
      const ids = [...note.matchAll(UNDO_LINE)].map((m) => m[1] ?? m[2]);
      if (ids.length > 0 && ids.every((x) => x === id))
        return {
          summary: `${base}.md`,
          lists: [
            [`${base}.csv`, false],
            [`Private/${base} (private).csv`, true],
          ],
        };
    }
  return null;
}

/**
 * What an imported file is written as: as read, except that a note's repeat markers become plain
 * words (docs/recurring-tasks-plan.md, section 2), so another app's or a crafted series id is only
 * an offer here. Bytes that are not a note, or carry no marker, are written untouched.
 */
export function arriving(target: string, text: string | undefined, raw: Buffer): Buffer {
  if (text !== undefined) return Buffer.from(defuseRepeats(text), "utf8");
  if (!/\.md$/i.test(target) || !raw.includes("🔁")) return raw;
  const read = raw.toString("utf8");
  const plain = defuseRepeats(read);
  return plain === read ? raw : Buffer.from(plain, "utf8");
}
