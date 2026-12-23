// Running git for the vault's history, with Pompom's own settings only. Nothing in a repository,
// in the user's git settings or in the environment can make git run a program through Pompom: no
// hooks, filters, outside diff programs, file-system monitors, signing or pagers. Output is read
// byte for byte, always NUL-separated, never as git's quoted plain text.
import { isUtf8 } from "node:buffer";
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { release, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { platform } from "../platform/platform.ts";
import { closeOwnFile, makePrivateDir, writePrivateFile } from "../platform/private.ts";

/** git's empty tree. Attributes are read from it, so a repository's own `.gitattributes` is not. */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
export const ZERO = "0000000000000000000000000000000000000000";
/** The committer address of commits made with privacy records (Pompom's earlier ones used another). */
export const RECORDED_COMMITTER = "recorded@pompom.invalid";
/** `--attr-source` arrived in git 2.41 (its release notes). Without it a filter named by the repository could run. */
export const MIN_GIT: [number, number] = [2, 41];

/** Passed with `-c` on every call, so they win over the repository's own config. */
const OWN_SETTINGS = (nothing: string, noHooks: string) => [
  `core.hooksPath=${noHooks}`,
  // Newer git also runs hooks its config defines: these are the two events Pompom's calls raise, and
  // `#neutralise` switches off each hook by its name besides.
  "hook.reference-transaction.enabled=false",
  "hook.post-index-change.enabled=false",
  "core.fsmonitor=false",
  `core.attributesFile=${nothing}`,
  `core.excludesFile=${nothing}`,
  "core.autocrlf=false",
  "core.safecrlf=false",
  "core.quotepath=false",
  "core.precomposeunicode=false",
  // Names are compared exactly; Pompom handles a change of case itself.
  "core.ignorecase=false",
  "core.symlinks=true",
  "core.untrackedCache=false",
  "core.sparseCheckout=false",
  "core.pager=cat",
  "core.editor=:",
  // A checkpoint then writes only what changed, so its cost does not grow with the vault.
  "core.splitIndex=true",
  // Not with index.skipHash: together they name the shared index by a zero hash and lose entries
  // (seen with git 2.50.1).
  "index.skipHash=false",
  "index.version=2",
  "gc.auto=0",
  "maintenance.auto=false",
  "commit.gpgsign=false",
  "tag.gpgsign=false",
  "log.showSignature=false",
  "protocol.allow=never",
  // Fetched over http before any transport is asked for, so GIT_ALLOW_PROTOCOL does not cover it.
  "fetch.bundleURI=",
  // Git for Windows drops the variables this names before it starts another git: ours stay.
  "core.unsetEnvVars=",
  "submodule.recurse=false",
  "i18n.commitEncoding=UTF-8",
  "i18n.logOutputEncoding=UTF-8",
];

/** Pompom's settings, then the system's own (git on Windows), which win. */
function settings(nothing: string, noHooks: string): string[] {
  return [...OWN_SETTINGS(nothing, noHooks), ...platform().git.settings];
}

/** Keys in a repository's own config that Pompom's settings do not cover; reported, not trusted. */
const WATCHED_KEYS =
  /^(core\.(sshcommand|gitproxy|askpass|worktree)|credential\.|gpg\.|alias\.|include\.|includeif\.|filter\.|diff\..+\.(command|textconv)|merge\..+\.driver|hook\.|uploadpack\.|remote\.|url\.|extensions\.)/;

/** Settings by name and value, as git reads them from the environment: after a repository's own. */
const asEnv = (pairs: [string, string][]): Record<string, string> =>
  Object.fromEntries([
    ["GIT_CONFIG_COUNT", String(pairs.length)],
    ...pairs.flatMap(([key, value], i) => [
      [`GIT_CONFIG_KEY_${i}`, key],
      [`GIT_CONFIG_VALUE_${i}`, value],
    ]),
  ]);

export type RunOptions = {
  input?: Buffer | string;
  ok?: number[];
  identity?: { author: string; at?: number };
  /** Another index file than Pompom's own: the user's, kept in step after a checkpoint. */
  index?: string;
  /** More `-c` settings, after Pompom's own. */
  settings?: string[];
  /** Leave out `--attr-source`, for `version` alone, which runs before the version is known. */
  bare?: boolean;
};

export class GitError extends Error {
  readonly code: number | null;
  constructor(message: string, code: number | null) {
    super(message);
    this.code = code;
  }
}

/** A repository whose own settings name a program Pompom cannot switch off: no git is run in it. */
export class UnsafeConfig extends GitError {
  constructor() {
    super(
      "The git settings in this notebook name programs or hooks that Pompom cannot switch off. Remove them from .git/config, or from a file it includes, then start Pompom again.",
      null,
    );
  }
}

/** A list of allowed transports that holds none: an empty one, or a word like "none", can be named. */
const NO_PROTOCOL = `none-${randomUUID()}`;

/** Room for the blank settings in the environment, well under what a Mac gives one program (1 MB). */
const BLANK_ROOM = 200_000;

/** git commands that only read: stopped safely at any moment, unlike one writing the repository. */
const READS = new Set([
  "cat-file",
  "diff-index",
  "diff-tree",
  "for-each-ref",
  "log",
  "ls-files",
  "ls-tree",
  "merge-base",
  "rev-list",
  "rev-parse",
]);

/** Whether this git only reads. One not known to is taken to write, so it is never stopped. */
export function onlyReads(args: readonly string[]): boolean {
  const command = args.find((a) => !a.startsWith("-")) ?? "";
  if (command === "config") return args.includes("--list") || args.includes("--get-all");
  if (command === "diff") return args.includes("--name-only");
  return READS.has(command);
}

/** How long reads still running when Pompom closes may take to end by themselves. */
const CLOSE_GRACE_MS = 2000;

export interface GitOptions {
  /** The git program. Defaults to the system's own, from Apple's command-line tools on a Mac. */
  program?: string;
}

/**
 * git for one vault: its repository at `<vault>/.git`, its work tree the vault, and an index file of
 * Pompom's own in the cache, so what Pompom stages never mixes with what the user stages.
 */
export class Git {
  readonly root: string;
  readonly gitDir: string;
  readonly indexFile: string;
  readonly #program: string;
  readonly #home: string;
  /** A file that reads as empty, and a folder with no hooks, for the settings that name one. */
  readonly #nothing: string;
  readonly #noHooks: string;
  /** Blank settings for every filter, diff program and hook the repository's config names. */
  #neutral: [string, string][] = [];
  #neutralAt = 0;
  /** Every git still running, whether it only reads, and when it has gone. */
  readonly #running = new Map<ChildProcess, { reads: boolean; gone: Promise<void> }>();
  #closed = false;

  constructor(root: string, cacheDir: string, o: GitOptions = {}) {
    this.root = root;
    this.gitDir = join(root, ".git");
    const own = join(cacheDir, "git");
    // In the cache: checked as private, with no folder above it others can change.
    makePrivateDir(own);
    this.indexFile = join(own, "index");
    // An empty folder as home, so no personal git settings are read even if a variable slips in.
    this.#home = join(own, "home");
    makePrivateDir(this.#home);
    // Where git joins a hook's name onto core.hooksPath, /dev/null would become a folder on the
    // current drive to Git for Windows, which other accounts can make: an empty file and an empty
    // folder of Pompom's own instead (docs/windows-build.md). Elsewhere the system's null device.
    const { git } = platform();
    if (git.nullInCache) {
      this.#nothing = join(own, "empty");
      this.#noHooks = join(own, "no-hooks");
      makePrivateDir(this.#noHooks);
      this.#keepEmpty();
    } else this.#nothing = this.#noHooks = git.nullFile;
    // Never taken from the environment: which program runs is not for a variable to decide.
    this.#program = o.program ?? systemGit();
  }

  /** The empty file and folder still empty: anything put there is taken out again. */
  #keepEmpty(): void {
    if (this.#nothing === platform().git.nullFile) return;
    try {
      if (statSync(this.#nothing).size === 0 && readdirSync(this.#noHooks).length === 0) return;
    } catch {
      // Not there yet: made below.
    }
    writePrivateFile(this.#nothing, "");
    for (const name of readdirSync(this.#noHooks))
      rmSync(join(this.#noHooks, name), { recursive: true, force: true });
  }

  get exists(): boolean {
    return existsSync(this.gitDir);
  }

  /** The environment git runs in: nothing from the parent process except what is listed here. */
  #env(identity?: { author: string; at?: number }, index?: string): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      HOME: this.#home,
      XDG_CONFIG_HOME: this.#home,
      LC_ALL: "C",
      GIT_DIR: this.gitDir,
      GIT_WORK_TREE: this.root,
      GIT_INDEX_FILE: index ?? this.indexFile,
      GIT_CONFIG_GLOBAL: this.#nothing,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_ATTR_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      // No transport at all, whatever the repository's config allows: its protocol.ext.allow wins over
      // protocol.allow above, and a missing object is fetched from a remote it names, which with
      // ext:: is a program (18 December 2026). Nothing is fetched to fill a gap either.
      // The one name allowed is made up at each start, so no repository can name it.
      GIT_ALLOW_PROTOCOL: NO_PROTOCOL,
      GIT_NO_LAZY_FETCH: "1",
      GIT_OPTIONAL_LOCKS: "0",
      GIT_EDITOR: ":",
      GIT_PAGER: "cat",
      GIT_ASKPASS: "/bin/false",
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_COMMITTER_NAME: "Pompom",
      // Commits Pompom makes since privacy records began carry this address: one of them with no
      // record and no mark kept lost what it was when saved, and counts as unknown.
      GIT_COMMITTER_EMAIL: RECORDED_COMMITTER,
    };
    // macOS's /usr/bin/git finds the command-line tools through these; harmless elsewhere.
    for (const key of ["TMPDIR", "DEVELOPER_DIR"])
      if (process.env[key]) env[key] = process.env[key];
    // What this system's git needs besides (on Windows its folders on the PATH, the Windows folder).
    Object.assign(env, platform().git.env());
    if (identity) {
      env.GIT_AUTHOR_NAME = identity.author;
      env.GIT_AUTHOR_EMAIL = `${emailPart(identity.author)}@pompom.invalid`;
      if (identity.at !== undefined) {
        const date = `@${Math.floor(identity.at / 1000)} +0000`;
        env.GIT_AUTHOR_DATE = date;
        env.GIT_COMMITTER_DATE = date;
      }
    }
    return env;
  }

  /**
   * Run git and return what it wrote. Fails on any exit code not listed as fine. Its error output is
   * kept short in the message: it can name files, never their text.
   */
  /**
   * A filter runs when an attributes file picks it and the config defines it. `--attr-source` keeps
   * the vault's `.gitattributes` out, but git still reads `.git/info/attributes`, which no option turns
   * off. So every filter, diff and merge program and every hook the repository's config defines is
   * blanked for Pompom's calls, read again at most every two seconds. Given in the environment, since
   * `-c` ends a name at its first `=`, and a name may hold one.
   */
  async #neutralise(): Promise<[string, string][]> {
    const now = Date.now();
    if (now - this.#neutralAt < 2000) return this.#neutral;
    const { out } = await this.#spawn(["config", "--list", "-z", "--name-only"], { ok: [1] });
    const drivers = new Set<string>();
    const blank: [string, string][] = [];
    for (const key of splitZ(out)) {
      const m = /^(filter|diff|merge|hook)\.(.*)\.([^.]+)$/s.exec(key);
      if (!m) continue;
      const [, kind, name] = m as unknown as [string, string, string];
      // A name that is not UTF-8 cannot be given back to git as it is, so it would stay on.
      if (name.includes("\uFFFD") && !isUtf8(out)) throw new UnsafeConfig();
      if (drivers.has(`${kind}.${name}`)) continue;
      drivers.add(`${kind}.${name}`);
      if (kind === "filter")
        blank.push(
          [`filter.${name}.clean`, ""],
          [`filter.${name}.smudge`, ""],
          [`filter.${name}.process`, ""],
          [`filter.${name}.required`, "false"],
        );
      else if (kind === "diff")
        blank.push([`diff.${name}.command`, ""], [`diff.${name}.textconv`, ""]);
      else if (kind === "hook") blank.push([`hook.${name}.enabled`, "false"]);
      else blank.push([`merge.${name}.driver`, ""]);
    }
    // Each also costs its number, twice, and the names of the two variables.
    if (blank.reduce((n, [key, value]) => n + key.length + value.length + 50, 0) > BLANK_ROOM)
      throw new UnsafeConfig();
    this.#neutral = blank;
    this.#neutralAt = now;
    return blank;
  }

  async run(args: string[], o: RunOptions = {}): Promise<{ out: Buffer; code: number }> {
    const extra = o.bare || args[0] === "version" ? [] : await this.#neutralise();
    return this.#spawn(args, o, extra);
  }

  #spawn(
    args: string[],
    o: RunOptions = {},
    blank: [string, string][] = [],
  ): Promise<{ out: Buffer; code: number }> {
    if (this.#closed) return Promise.reject(new GitError("Pompom is closing", null));
    this.#keepEmpty();
    const argv = [
      ...[...settings(this.#nothing, this.#noHooks), ...(o.settings ?? [])].flatMap((s) => [
        "-c",
        s,
      ]),
      ...(o.bare ? [] : [`--attr-source=${EMPTY_TREE}`]),
      ...args,
    ];
    return new Promise((resolve, reject) => {
      const child = spawn(this.#program, argv, {
        cwd: this.root,
        env: { ...this.#env(o.identity, o.index), ...asEnv(blank) },
        stdio: ["pipe", "pipe", "pipe"],
      });
      this.#watch(child, onlyReads(args));
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      let errSize = 0;
      child.stdout.on("data", (b: Buffer) => out.push(b));
      child.stderr.on("data", (b: Buffer) => {
        if (errSize < 4096) err.push(b);
        errSize += b.length;
      });
      child.on("error", (e) =>
        reject(
          new GitError(
            (e as NodeJS.ErrnoException).code === "ENOENT"
              ? `git was not found at ${this.#program}`
              : `git could not start: ${e.message}`,
            null,
          ),
        ),
      );
      child.stdin.on("error", () => {
        // git closed its input early; its exit code tells what happened.
      });
      child.on("close", (code) => {
        // git writes an index with the umask's mode; one of Pompom's own (in the cache) lists every
        // path in the vault, private notes' names included: closed at once (security review, area 5).
        const index = o.index ?? this.indexFile;
        if (dirname(index) === dirname(this.indexFile)) {
          try {
            closeOwnFile(index);
          } catch {
            // Closed at the next start in any case.
          }
        }
        const result = { out: Buffer.concat(out), code: code ?? -1 };
        if (code === 0 || (code !== null && o.ok?.includes(code))) resolve(result);
        else {
          const why = Buffer.concat(err).toString("utf8").trim().split("\n").slice(-3).join(" ");
          reject(new GitError(`git ${args[0]} failed${why ? `: ${why}` : ""}`, code));
        }
      });
      child.stdin.end(o.input ?? "");
    });
  }

  /**
   * A long-running `git cat-file --batch`, for reading many objects one at a time in order, with
   * the same settings and environment as every other call.
   */
  async objectReader(): Promise<ObjectReader> {
    const blank = await this.#neutralise();
    if (this.#closed) throw new GitError("Pompom is closing", null);
    this.#keepEmpty();
    const argv = [
      ...settings(this.#nothing, this.#noHooks).flatMap((s) => ["-c", s]),
      `--attr-source=${EMPTY_TREE}`,
      "cat-file",
      "--batch",
    ];
    const child = spawn(this.#program, argv, {
      cwd: this.root,
      env: { ...this.#env(), ...asEnv(blank) },
      stdio: ["pipe", "pipe", "ignore"],
    });
    this.#watch(child, true);
    return new ObjectReader(child);
  }

  #watch(child: ChildProcess, reads: boolean): void {
    const gone = new Promise<void>((resolve) => {
      const end = () => {
        this.#running.delete(child);
        resolve();
      };
      child.once("close", end);
      // One that never started has no exit to wait for.
      child.once("error", () => child.pid === undefined && end());
    });
    this.#running.set(child, { reads, gone });
  }

  /**
   * Start no more git, and wait until every one running has gone: a git left behind keeps the
   * vault's folder in use, and on Windows no one can then move or remove it. A read for a page that
   * has closed ends by itself, or is stopped when it takes too long; one writing the repository is
   * always left to finish.
   */
  async close(): Promise<void> {
    this.#closed = true;
    const left = [...this.#running];
    // A reader kept open for many objects ends once its input does.
    for (const [child, { reads }] of left) if (reads) child.stdin?.end();
    const slow = setTimeout(() => {
      for (const [child, { reads }] of left) if (reads) child.kill("SIGKILL");
    }, CLOSE_GRACE_MS);
    try {
      await Promise.all(left.map(([, { gone }]) => gone));
    } finally {
      clearTimeout(slow);
    }
  }

  async text(args: string[], o: RunOptions = {}): Promise<string> {
    return (await this.run(args, o)).out.toString("utf8").trim();
  }

  /** git's version, or an explanation of why it cannot be used. */
  async version(): Promise<{ ok: true; version: string } | { ok: false; reason: string }> {
    let text: string;
    try {
      text = await this.text(["version"], { bare: true });
    } catch (error) {
      return { ok: false, reason: (error as Error).message };
    }
    const m = /git version (\d+)\.(\d+)/.exec(text);
    if (!m) return { ok: false, reason: `git's version could not be read: ${text.slice(0, 80)}` };
    const [major, minor] = [Number(m[1]), Number(m[2])];
    if (major < MIN_GIT[0] || (major === MIN_GIT[0] && minor < MIN_GIT[1]))
      return {
        ok: false,
        reason: `git ${major}.${minor} is too old; history needs ${MIN_GIT.join(".")} or later.`,
      };
    return { ok: true, version: text.replace(/^git version /, "") };
  }

  /** History is written as SHA-1 objects; a repository in another format is left alone. */
  async objectFormat(): Promise<string> {
    return this.text(["rev-parse", "--show-object-format"]);
  }

  /** Keys in the repository's own config that could matter to someone else's git use. */
  async watchedConfig(): Promise<string[]> {
    const { out } = await this.run(["config", "--list", "-z", "--local"], { ok: [1] });
    return splitZ(out)
      .map((entry) => entry.split("\n")[0] ?? "")
      .filter((key) => WATCHED_KEYS.test(key.toLowerCase()));
  }
}

/** Objects read one at a time from a running `git cat-file --batch`. */
export class ObjectReader {
  readonly #child: ChildProcess;
  readonly #closed: Promise<void>;
  #buf: Buffer = Buffer.alloc(0);
  readonly #waiting: Array<{
    resolve: (o: { type: string; bytes: Buffer } | null) => void;
    reject: (e: Error) => void;
  }> = [];
  #failed: Error | undefined;

  constructor(child: ChildProcess) {
    this.#child = child;
    this.#closed = new Promise((resolve) => child.once("close", () => resolve()));
    child.stdout?.on("data", (b: Buffer) => {
      this.#buf = this.#buf.length ? Buffer.concat([this.#buf, b]) : b;
      this.#drain();
    });
    const fail = (e: Error) => {
      this.#failed = e;
      for (const w of this.#waiting.splice(0)) w.reject(e);
    };
    child.on("error", fail);
    child.on("close", () => fail(new Error("git stopped reading objects")));
    child.stdin?.on("error", () => {});
  }

  #drain(): void {
    while (this.#waiting.length) {
      const nl = this.#buf.indexOf(0x0a);
      if (nl < 0) return;
      // "<id> <type> <size>", or "<name asked for> missing" (a name with a path may hold spaces).
      const head = this.#buf.subarray(0, nl).toString("utf8");
      const [, type, size] = head.split(" ");
      if (/ (missing|ambiguous)$/.test(head) || size === undefined || !/^\d+$/.test(size)) {
        this.#buf = this.#buf.subarray(nl + 1);
        this.#waiting.shift()?.resolve(null);
        continue;
      }
      const n = Number(size);
      if (this.#buf.length < nl + 1 + n + 1) return;
      const bytes = Buffer.from(this.#buf.subarray(nl + 1, nl + 1 + n));
      this.#buf = this.#buf.subarray(nl + 1 + n + 1);
      this.#waiting.shift()?.resolve({ type: type as string, bytes });
    }
  }

  /** An object's type and bytes, or null if the store does not have it. */
  get(id: string): Promise<{ type: string; bytes: Buffer } | null> {
    if (!/^[0-9a-f]{40}$/.test(id)) return Promise.resolve(null);
    if (this.#failed) return Promise.reject(this.#failed);
    return new Promise((resolve, reject) => {
      this.#waiting.push({ resolve, reject });
      this.#child.stdin?.write(`${id}\n`);
    });
  }

  /**
   * A file as a commit holds it (`<commit>:<path>`), or null if the commit has no such file. A path
   * the batch's one-line protocol cannot carry is refused (rejects), so the caller reads it alone.
   */
  getAt(commit: string, path: string): Promise<{ type: string; bytes: Buffer } | null> {
    if (!/^[0-9a-f]{40}$/.test(commit) || !path || /[\n\r\0]/.test(path))
      return Promise.reject(new Error("That path cannot be read in a batch."));
    if (this.#failed) return Promise.reject(this.#failed);
    return new Promise((resolve, reject) => {
      this.#waiting.push({ resolve, reject });
      this.#child.stdin?.write(`${commit}:${path}\n`);
    });
  }

  /** Wait until git has released its working folder, including on Windows. */
  close(): Promise<void> {
    this.#child.stdin?.end();
    return this.#closed;
  }
}

/** The system's git (on a Mac, the real program inside Apple's developer tools). */
export function systemGit(): string {
  return platform().git.program();
}

/** NUL-separated output as strings; the last, empty piece dropped. */
export function splitZ(out: Buffer): string[] {
  const parts = out.toString("utf8").split("\0");
  if (parts.at(-1) === "") parts.pop();
  return parts;
}

/** Paths as git reads them on its input with `-z`. */
export function joinZ(paths: string[]): Buffer {
  return Buffer.from(paths.map((p) => `${p}\0`).join(""), "utf8");
}

function emailPart(author: string): string {
  const s = author
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return s || "someone";
}

/**
 * Whether Apple's command-line tools can bring this Mac a git recent enough for history. The tools
 * with git 2.50 (Xcode 26's) need macOS 15.6 or later; on earlier macOS Apple's git stops at 2.39,
 * so updating the tools does not help there (Air, macOS 14, 23 November 2026). Read from the
 * Darwin version, which follows macOS: Darwin 24.6 is macOS 15.6, Darwin 25 is macOS 26.
 */
export function appleGitCanUpdate(darwin = release()): boolean {
  const [major = 0, minor = 0] = darwin.split(".").map(Number);
  return major > 24 || (major === 24 && minor >= 6);
}

/**
 * What to do about a git history cannot use, said the same way by `init`, `doctor` and the History
 * panel: on a Mac whose macOS cannot have a newer Apple git, plainly that, never a command that
 * would not help; elsewhere the one way to get a recent enough git.
 */
export function gitAdvice(
  tooOld: boolean,
  o: { system?: NodeJS.Platform; darwin?: string; install?: string | undefined } = {},
): string {
  const system = o.system ?? platform().system;
  const install = "install" in o ? o.install : platform().git.install;
  if (system === "darwin" && tooOld)
    return appleGitCanUpdate(o.darwin)
      ? "To get a newer one, update Apple's command-line tools in System Settings, Software Update."
      : "On this version of macOS, Apple's git stops at 2.39; a newer one needs macOS 15.6 or later. Until then, the History panel keeps each note's saves from the last 7 days.";
  return install ? `To install it: ${install}` : "";
}

/**
 * Why history cannot run on this computer, with what to do about it (gitAdvice), or null when git
 * is ready. Pompom works either way (release plan, "Getting git"); `init` says this.
 */
export async function gitTrouble(): Promise<string | null> {
  const { git } = platform();
  try {
    git.program();
  } catch (error) {
    return (error as Error).message;
  }
  const scratch = mkdtempSync(join(tmpdir(), "pompom-git-"));
  try {
    const v = await new Git(scratch, scratch).version();
    if (v.ok) return null;
    const tooOld = /too old/.test(v.reason);
    const advice = gitAdvice(tooOld);
    return `${v.reason} Pompom works, but keeps no long-term history until git is ${tooOld ? "newer" : "working"}.${advice ? ` ${advice}` : ""}`;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
