// What changed in the screens set since an earlier build: compares the newest kept run in
// design/screens/history/ with the run for --since (default: the first parent of HEAD, the main
// before the last merge). If that commit has no kept run, it is taken: the commit is checked out in
// a temporary git worktree, today's screens script and its helpers are copied in (so an old commit's
// broken script never matters), and it is installed, built and run there. If that fails it stops;
// it never compares with something else instead. See design/screens/README.md.
//
//   pnpm screens:changes [--since <commit>] [--threshold 0.1] [--min-pixels 10]
import { spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  type Comparison,
  compareAndReport,
  MIN_PIXELS,
  numberOption,
  summary,
  THRESHOLD,
} from "./screens-compare.ts";
import { keepRun, listRuns, git as realGit, SHORT } from "./screens-history.ts";

/** Today's screens script and every helper it imports, copied into an earlier commit's worktree. */
export const SCRIPT_FILES = [
  "scripts/screens.ts",
  "scripts/screens-baseline.ts",
  "scripts/screens-history.ts",
  "scripts/rendering-vault.ts",
];

export interface Deps {
  /** Runs git in the repository and returns what it printed, trimmed. */
  git(args: string[]): string;
  /** Runs a program in a folder; rejects if it fails, and stops it when `signal` is aborted. */
  run(program: string, args: string[], cwd: string, signal: AbortSignal): Promise<void>;
  /** Copies one file. */
  copy(from: string, to: string): void;
  /** A new empty temporary folder. */
  tempDir(): string;
  /** Removes a folder. */
  remove(dir: string): void;
}

/**
 * pnpm as it runs this script, so the worktree is installed by the same pnpm: a script run by
 * Node, or (from pnpm 11) a program of its own.
 */
export function pnpm(execPath = process.env.npm_execpath): [string, string[]] {
  if (!execPath || !/pnpm/.test(execPath)) return ["pnpm", []];
  return /\.[cm]?js$/.test(execPath) ? [process.execPath, [execPath]] : [execPath, []];
}

export function realDeps(root: string): Deps {
  return {
    git: (args) => realGit(root, args),
    run: (program, args, cwd, signal) =>
      new Promise((done, fail) => {
        const child = spawn(program, args, { cwd, stdio: "inherit", signal });
        child.on("error", fail);
        child.on("close", (code, killed) =>
          code === 0
            ? done()
            : fail(new Error(killed ? `stopped by ${killed}` : `exited with code ${code}`)),
        );
      }),
    copy: (from, to) => copyFileSync(from, to),
    tempDir: () => mkdtempSync(join(tmpdir(), "pompom-screens-since-")),
    remove: (dir) => rmSync(dir, { recursive: true, force: true }),
  };
}

/** The commit to compare with, as a full hash and as the label its kept run has. */
export function chooseSince(deps: Deps, since?: string): { commit: string; label: string } {
  const asked = since ?? "HEAD^1";
  let commit: string;
  try {
    commit = deps.git(["rev-parse", "--verify", "--quiet", `${asked}^{commit}`]);
  } catch {
    commit = "";
  }
  if (!commit)
    throw new Error(
      since
        ? `There is no commit ${since}.`
        : "HEAD has no parent to compare with: name one with --since <commit>.",
    );
  return { commit, label: deps.git(["rev-parse", `--short=${SHORT}`, commit]) };
}

/**
 * Whether a commit's server can be told the run's own grants folder (`scriptGrantsDir`, 21 October
 * 2026). An earlier server ignores the option, and its run would write the fixture vaults' grants
 * into this Mac's own grants folder, so no run is taken of it.
 */
export function keepsGrantsApart(deps: Deps, commit: string): boolean {
  try {
    deps.git(["grep", "-q", "scriptGrantsDir", commit, "--", "packages/server/src/server.ts"]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Takes the screens run of an earlier commit in a temporary worktree and keeps it in the history
 * under its label. Stops with a clear message if any step fails; the worktree is always removed,
 * also on Ctrl-C: while it exists, SIGINT and SIGTERM stop the running step instead of this
 * script, and the cleanup below runs before it stops.
 */
export async function takeRun(
  root: string,
  history: string,
  since: { commit: string; label: string },
  deps: Deps,
  taken: Date = new Date(),
): Promise<string> {
  if (!keepsGrantsApart(deps, since.commit))
    throw new Error(
      `Could not take the screens run for ${since.label}: its server comes from before 21 October 2026 and would keep the run's grants in this Mac's own grants folder. Name a later commit with --since. Nothing was compared.`,
    );
  const dir = deps.tempDir();
  const tree = join(dir, "tree");
  const [program, pre] = pnpm();
  let step = "check out the commit";
  let added = false;
  const stop = new AbortController();
  const hold = () => stop.abort();
  const stopped = () => {
    if (stop.signal.aborted) throw new Error("stopped");
  };
  process.on("SIGINT", hold);
  process.on("SIGTERM", hold);
  try {
    try {
      deps.git(["worktree", "add", "--detach", tree, since.commit]);
      added = true;
      step = "copy in today's screens script";
      for (const f of SCRIPT_FILES) deps.copy(join(root, f), join(tree, f));
      step = "install";
      await deps.run(program, [...pre, "install", "--frozen-lockfile"], tree, stop.signal);
      stopped();
      step = "build the web app";
      await deps.run(program, [...pre, "--filter", "@pompom/web", "build"], tree, stop.signal);
      stopped();
      step = "take the pictures";
      // The run's own history is kept inside the worktree and goes with it; the pictures are kept here.
      await deps.run(
        program,
        [...pre, "exec", "tsx", "--conditions=source", "scripts/screens.ts"],
        tree,
        stop.signal,
      );
      stopped();
      step = "keep the pictures";
      return keepRun(
        history,
        join(tree, "design/screens/out"),
        { label: since.label, commit: since.label, dirty: false },
        taken,
      );
    } catch (e) {
      if (stop.signal.aborted)
        throw new Error(
          `Stopped while taking the screens run for ${since.label}. Nothing was compared.`,
        );
      throw new Error(
        `Could not take the screens run for ${since.label}: the step "${step}" failed (${(e as Error).message.split("\n")[0]}). Nothing was compared.`,
      );
    } finally {
      // Each step on its own, so one that fails never leaves the others undone; the folder goes
      // before the prune, so a worktree git could not remove is forgotten too.
      let removed = !added;
      if (added)
        try {
          deps.git(["worktree", "remove", "--force", tree]);
          removed = true;
        } catch {}
      try {
        deps.remove(dir);
      } catch {}
      if (!removed)
        try {
          deps.git(["worktree", "prune"]);
        } catch {}
    }
  } finally {
    process.off("SIGINT", hold);
    process.off("SIGTERM", hold);
  }
}

/** Finds or takes both runs and compares them; the report goes in the history folder. */
export async function screensChanges(
  root: string,
  history: string,
  options: {
    since?: string | undefined;
    threshold?: number | undefined;
    minPixels?: number | undefined;
  },
  deps: Deps,
): Promise<Comparison & { page: string; before: string; after: string }> {
  const newest = listRuns(history)[0];
  if (!newest) throw new Error("No kept screens run yet: run pnpm screens first.");
  // The newest run must show HEAD as it is now: a run left from before the last commit or merge
  // would hide what it changed, or be the --since run itself.
  const head = deps.git(["rev-parse", `--short=${SHORT}`, "HEAD"]);
  if (newest.commit !== head)
    throw new Error(
      `The newest kept run is of ${newest.label}, not of HEAD (${head}): run pnpm screens first.`,
    );
  const since = chooseSince(deps, options.since);
  if (since.label === newest.label)
    throw new Error(
      `The newest kept run is the run of ${since.label} itself: name an earlier commit with --since.`,
    );
  const kept = listRuns(history).find((r) => r.label === since.label);
  // A run taken now is dated just before the newest, so the newest stays newest and the oldest
  // kept run, never the newest, makes room for it.
  const before = kept
    ? kept.dir
    : await takeRun(root, history, since, deps, new Date(Date.parse(newest.taken) - 1));
  const after = newest.dir;
  const result = compareAndReport(before, after, {
    threshold: options.threshold,
    minPixels: options.minPixels,
    out: history,
  });
  return { ...result, before, after };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const root = join(import.meta.dirname, "..");
  const { values } = parseArgs({
    options: {
      since: { type: "string" },
      threshold: { type: "string" },
      "min-pixels": { type: "string" },
    },
  });
  try {
    const r = await screensChanges(
      root,
      join(root, "design/screens/history"),
      {
        since: values.since,
        threshold: numberOption(values.threshold, "threshold", THRESHOLD),
        minPixels: numberOption(values["min-pixels"], "min-pixels", MIN_PIXELS),
      },
      realDeps(root),
    );
    process.stdout.write(`${summary(r.counts)}\n${r.page}\n`);
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`);
    process.exit(1);
  }
}
