import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
} from "node:fs";
import { basename, join } from "node:path";
import { PlainError } from "../commands/registry.ts";
import { writePrivateFile } from "./private.ts";

/**
 * A database of Pompom's own that SQLite says is not a database, or is damaged, met while it is
 * opened. Pompom does not start on it (v0.1.0 said only "Something went wrong"), so it says in one
 * plain sentence which file, that the notes are kept as their own files, and to run `pompom doctor`.
 * Not "your notes are not in it": records.db holds earlier versions of notes, Private ones too (Codex
 * recheck). Pompom moves
 * nothing, and gives no step by hand for any file: a fresh records file or index lets a note held
 * back from connected apps reach them (the trial on a temp cache, 22 December 2026), and a step
 * judged from a scan can be wrong (Codex review). The mend by `pompom doctor --fix` is 0.1.2's
 * (docs/records-damaged-plan.md, "Split between 0.1.1 and 0.1.2").
 *
 * The words name only the file's own name and which of Pompom's folders holds it, never a path or a
 * note, so every terminal and `--public` may see them.
 */
export class DamagedDatabase extends PlainError {
  readonly file: string;
  /** In the vault's cache, or a lock in Pompom's folder for this computer. */
  readonly place: "cache" | "lock";
  constructor(file: string, place: "cache" | "lock", options?: { cause?: unknown }) {
    super("failed", damagedWords(file, place), undefined);
    if (options?.cause !== undefined) (this as { cause?: unknown }).cause = options.cause;
    this.file = file;
    this.place = place;
  }
}

/** The one sentence, here so start, doctor, open and the service's log say the same. */
export function damagedWords(file: string, place: "cache" | "lock"): string {
  const where = place === "lock" ? "in its folder for this computer" : "in this notebook's cache";
  return `Pompom cannot start: its file ${basename(file)} ${where} may be damaged. The file is Pompom's own; your notes are kept as their own files in your notebook folder. Run pompom doctor in a terminal to see what to do.`;
}

/** Where to tell us, with what `pompom doctor --public` prints (README and CONTRIBUTING send bugs there). */
export const ISSUES = "https://github.com/withpompom/pompom/issues";

/** What to do, the same for every file: tell us, delete nothing. */
export const TELL_US = `Please do not delete or move anything: open an issue at ${ISSUES} with what pompom doctor --public prints, and we will help you start again.`;

/**
 * Whether SQLite's error says the file is not a database or is damaged: never busy, full,
 * unreadable or read-only. "Malformed database schema" counts too: SQLite says it of real damage
 * as well as of a newer file, and the words only say "may be damaged" (Codex review).
 */
export function isDamage(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code !== "string") return false;
  return code === "SQLITE_NOTADB" || code.startsWith("SQLITE_CORRUPT");
}

/**
 * Whether SQLite called the schema malformed: it says so of real damage, and also of a schema this
 * version cannot read that an older one could, so a start stopped by it still counts towards going
 * back to the version before (Codex recheck).
 */
export function schemaWords(error: DamagedDatabase): boolean {
  const cause = (error as { cause?: unknown }).cause;
  const message = cause instanceof Error ? cause.message : String(cause ?? "");
  return /malformed database schema/i.test(message);
}

/**
 * The start that last stopped on a damaged file, kept beside the cache until a start succeeds, so
 * `doctor` and `open` say what that start met rather than guess from a scan (Codex review: a scan
 * cannot tell which file stopped it, and reading a database can write beside it).
 */
const LAST = "damaged-at-start.json";

export function recordDamagedStart(cacheDir: string, d: DamagedDatabase, now = Date.now()): void {
  try {
    writePrivateFile(
      join(cacheDir, LAST),
      `${JSON.stringify({ name: basename(d.file), place: d.place, at: now })}\n`,
    );
  } catch {
    // Kept only to say it later: a start that cannot write it still says the sentence itself.
  }
}

/**
 * Removed only when it is a plain file holding what `recordDamagedStart` writes, so a file of that
 * name in a folder chosen as the cache, or anything not a file, is left alone; never throws, since
 * the server has started by then (Codex recheck).
 */
export function clearDamagedStart(cacheDir: string): void {
  try {
    if (!lastDamagedStart(cacheDir)) return;
    rmSync(join(cacheDir, LAST), { force: true });
  } catch {
    // Left for the next good start.
  }
}

export function lastDamagedStart(
  cacheDir: string,
): { name: string; place: "cache" | "lock"; at: number } | undefined {
  try {
    const path = join(cacheDir, LAST);
    // A plain, small file only: a pipe or a device of that name would hold doctor and open.
    const st = lstatSync(path);
    if (!st.isFile() || st.size > 4096) return undefined;
    const v = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const place = v.place === "lock" ? "lock" : v.place === "cache" ? "cache" : undefined;
    if (typeof v.name !== "string" || !place || typeof v.at !== "number") return undefined;
    return { name: basename(v.name), place, at: v.at };
  } catch {
    return undefined;
  }
}

const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "latin1");

/**
 * Pompom's own databases that stop its start when damaged (the db probe, 21 December 2026), looked
 * at without opening them as databases: a file with something in it whose first bytes are not
 * SQLite's is not a database. Only that is said; damage further in is what the start itself meets
 * and records. A link, or anything not a plain file, is left alone. `lockFile` is the vault lock's
 * path (`lockPathFor`), given so this file needs no writer code.
 */
export function damagedDatabases(
  cacheDir: string,
  machine: string,
  lockFile: string,
): Array<{ file: string; place: "cache" | "lock"; unreadable?: true }> {
  const files: Array<{ file: string; place: "cache" | "lock" }> = [
    ...["records.db", "index.db", "vectors.db"].map((n) => ({
      file: join(cacheDir, n),
      place: "cache" as const,
    })),
    { file: lockFile, place: "lock" },
    { file: join(machine, "locks", "https.db"), place: "lock" },
  ];
  const out: Array<{ file: string; place: "cache" | "lock"; unreadable?: true }> = [];
  for (const f of files) {
    if (!existsSync(f.file)) continue;
    const seen = notADatabase(f.file);
    if (seen === "unreadable") out.push({ ...f, unreadable: true });
    else if (seen) out.push(f);
  }
  return out;
}

/**
 * True when its first bytes are not SQLite's, "unreadable" when it could not be looked at (another
 * user's file, a read error), which is never said to be whole (Codex recheck); false otherwise.
 */
function notADatabase(file: string): boolean | "unreadable" {
  try {
    const st = lstatSync(file);
    if (!st.isFile()) return false;
    if (process.getuid && st.uid !== process.getuid()) return "unreadable";
    if (st.size === 0) return false;
    const fd = openSync(file, "r");
    try {
      const head = Buffer.alloc(16);
      const n = readSync(fd, head, 0, 16, 0);
      return n < 16 || !head.equals(SQLITE_HEADER);
    } finally {
      closeSync(fd);
    }
  } catch {
    return "unreadable";
  }
}
