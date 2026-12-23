// The kept runs of the screens set: each whole `pnpm screens` run copies its pictures to
// design/screens/history/<commit>/ (with -dirty when the working tree has changes), so a later run
// can be compared with the one before a change. Git ignores the folder; the last 5 runs are kept.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

/** How many runs are kept; the oldest go first. */
export const KEEP = 5;
/** Commits are named by this many hex digits, enough not to clash in a repository this size. */
export const SHORT = 12;
/** The file in each kept run that says what it is; a folder without a readable one is not a run. */
const RECORD = "run.json";

export interface KeptRun {
  label: string;
  commit: string;
  dirty: boolean;
  taken: string;
  dir: string;
}

export function git(root: string, args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

/** The name a run of the working tree gets: the commit, with -dirty when anything has changed. */
export function runLabel(root: string): { label: string; commit: string; dirty: boolean } {
  const commit = git(root, ["rev-parse", `--short=${SHORT}`, "HEAD"]);
  const dirty = git(root, ["status", "--porcelain"]) !== "";
  return { label: dirty ? `${commit}-dirty` : commit, commit, dirty };
}

/** The kept runs, newest first. */
export function listRuns(history: string): KeptRun[] {
  if (!existsSync(history)) return [];
  const runs: KeptRun[] = [];
  for (const name of readdirSync(history)) {
    const record = join(history, name, RECORD);
    if (!existsSync(record)) continue;
    // A record that cannot be read (cut short, edited by hand) is not a run either: it is skipped
    // and left alone, never pruned, and never stops the other runs being listed.
    let r: Omit<KeptRun, "dir" | "label">;
    try {
      r = JSON.parse(readFileSync(record, "utf8"));
    } catch {
      continue;
    }
    if (typeof r?.taken !== "string") continue;
    runs.push({ ...r, label: name, dir: join(history, name) });
  }
  return runs.sort((a, b) => b.taken.localeCompare(a.taken) || b.label.localeCompare(a.label));
}

/**
 * Copies the pictures of a run into the history under its label (a run of the same label is
 * replaced), then keeps only the newest `keep` runs. Returns the kept run's folder.
 */
export function keepRun(
  history: string,
  from: string,
  run: { label: string; commit: string; dirty: boolean },
  taken: Date = new Date(),
  keep = KEEP,
): string {
  const dir = join(history, run.label);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  let pictures = 0;
  for (const f of readdirSync(from))
    if (f.endsWith(".png")) {
      copyFileSync(join(from, f), join(dir, f));
      pictures++;
    }
  writeFileSync(
    join(dir, RECORD),
    `${JSON.stringify({ commit: run.commit, dirty: run.dirty, taken: taken.toISOString(), pictures }, null, 2)}\n`,
  );
  for (const old of listRuns(history).slice(keep))
    rmSync(old.dir, { recursive: true, force: true });
  return dir;
}
