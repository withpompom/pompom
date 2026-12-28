// Which tasks stay quiet because they were moved in from another notebook (docs/migrate-plan.md,
// decision 1): a whole note, or, in a day's note the user goes on writing in, the arriving tasks alone.
import { createHash } from "node:crypto";
import { type MigrationRecord, pathHash } from "../vault/settings.ts";
import { CHECKBOX } from "./repeat-line.ts";
import { readTasks, type Task } from "./tasks.ts";

type Said = Pick<Task, "path" | "source" | "text">;

/**
 * What the moves in keep quiet, as hashes: after an undo, only what it left in place because the
 * user had changed its note.
 */
export const quietIn = (migrations: MigrationRecord[]): Set<string> =>
  new Set(migrations.flatMap((m) => (m.undone ? m.keptQuiet : m.quiet) ?? []));

/**
 * One task as a move in's record keeps it, hashed, so no words are in pompom.yaml: its note and its
 * line as written, with the day it links to, its time and its reminder, but not its tick, its place
 * in a list or the block id a link to it adds. Any of them changed, it is the user's own and reminds.
 */
export const taskHash = (t: Said): string => {
  const line = (CHECKBOX.exec(t.source)?.[3] ?? t.source)
    .replace(/\s\^[A-Za-z0-9-]+\s*$/, "")
    .trim();
  return createHash("sha256")
    .update([t.path.normalize("NFC"), line, t.text].join("\0"))
    .digest("hex")
    .slice(0, 24);
};

/** Whether a task is quiet: its note is, or it is itself. */
export const isQuiet = (quiet: ReadonlySet<string>, t: Said): boolean =>
  quiet.size > 0 && (quiet.has(pathHash(t.path)) || quiet.has(taskHash(t)));

/**
 * The hashes of a note's open tasks, as its text is read now and as it is read once another app has
 * written its line endings as one kind: a lone carriage return hides a task, or gives it another's
 * line, until then.
 */
export const taskHashes = (path: string, text: string): string[] => [
  ...new Set(
    [...new Set([text, text.replace(/\r\n?/g, "\n")])]
      .flatMap((t) => readTasks(path, t, () => undefined))
      .filter((t) => !t.done)
      .map(taskHash),
  ),
];
