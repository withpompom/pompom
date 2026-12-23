import { execFileSync } from "node:child_process";
import {
  chownSync,
  closeSync,
  cpSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { dockPreview, EARLY_WINDOW } from "./dock-preview.ts";

/**
 * A worktree's `.git` file rewritten in place: Git for Windows marks it hidden, and Windows refuses
 * to open a hidden file for writing with truncation ("w"), so it is opened "r+" and cut instead.
 */
function rewrite(file: string, text: string): void {
  const fd = openSync(file, "r+");
  try {
    ftruncateSync(fd, 0);
    writeSync(fd, text, 0);
  } finally {
    closeSync(fd);
  }
}

const work = mkdtempSync(join(tmpdir(), "pompom-dock-preview-"));
const repo = join(work, "Repo");
const branch = join(work, "Branch");
const other = join(work, "Other");
const machine = join(work, "machine");
const file = join(machine, EARLY_WINDOW);
const ownLocation = join(repo, "apps/cli/src");
const shared = join(repo, ".git");
const uid = process.getuid?.() ?? lstatSync(work).uid;
const log = vi.fn();
const read = (o: Parameters<typeof dockPreview>[0] = {}) =>
  dockPreview({ machine, ownLocation, system: "darwin", piece: true, uid, log, ...o });

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: join(work, "no-config"), GIT_CONFIG_NOSYSTEM: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

beforeAll(() => {
  mkdirSync(ownLocation, { recursive: true });
  mkdirSync(other);
  mkdirSync(machine);
  git(repo, "init");
  git(
    repo,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--allow-empty",
    "-m",
    "fixture",
  );
  git(repo, "worktree", "add", "-b", "branch", branch);
  mkdirSync(join(branch, "apps/cli/src"), { recursive: true });
  git(other, "init");
});
beforeEach(() => {
  rmSync(file, { recursive: true, force: true });
  writeFileSync(file, `${shared}\n`, { mode: 0o600 });
  log.mockClear();
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

test.each([repo, branch])("honours this repository from %s", (checkout) => {
  expect(read({ ownLocation: join(checkout, "apps/cli/src") })).toBe(true);
  expect(log.mock.calls).toEqual([[`The Dock window is on early on this Mac (${EARLY_WINDOW})`]]);
});

test("compares folder identity through a symbolic link", () => {
  const linked = join(work, "linked");
  symlinkSync(shared, linked, "junction");
  writeFileSync(file, `${linked}\n`);
  expect(read()).toBe(true);
});

test("compares folder identity with a case-swapped path on a disk that ignores case", (ctx) => {
  const swapped = join(work, "rEPO", ".GIT");
  try {
    statSync(swapped);
  } catch {
    ctx.skip();
  }
  writeFileSync(file, `${swapped}\n`);
  expect(read()).toBe(true);
});

test("no file is silent", () => {
  rmSync(file);
  expect(read()).toBe(false);
  expect(log).not.toHaveBeenCalled();
});

test("another repository stays off and says why", () => {
  writeFileSync(file, `${join(other, ".git")}\n`);
  expect(read()).toBe(false);
  expect(log.mock.calls).toEqual([
    [`${EARLY_WINDOW} names another checkout; the window stays off`],
  ]);
});

test("a tree without .git stays off, even with another checkout as the working directory", () => {
  const exported = join(work, "export/apps/cli/src");
  cpSync(repo, join(work, "export"), {
    recursive: true,
    filter: (path) => path !== shared,
  });
  expect(read({ ownLocation: exported })).toBe(false);
  expect(log).toHaveBeenCalledWith(`${EARLY_WINDOW} names another checkout; the window stays off`);
});

test("the switch itself cannot be a symbolic link", () => {
  const target = join(work, "switch-target");
  writeFileSync(target, `${shared}\n`);
  rmSync(file);
  symlinkSync(target, file);
  expect(read()).toBe(false);
  expect(log).not.toHaveBeenCalled();
});

test("a non-regular switch is ignored", () => {
  rmSync(file);
  mkdirSync(file);
  expect(read()).toBe(false);
});

test("another owner's switch is ignored, using the injected lstat", () => {
  const lstat = vi.fn((path: string) => ({
    ...lstatSync(path),
    uid: uid + 1,
    isFile: () => true,
    isSymbolicLink: () => false,
  }));
  expect(read({ lstat })).toBe(false);
  expect(lstat).toHaveBeenCalledExactlyOnceWith(file);
  expect(log).not.toHaveBeenCalled();
});

test.skipIf(process.getuid?.() !== 0)("another owner's real file is ignored", () => {
  chownSync(file, 1, 1);
  expect(read()).toBe(false);
});

test.each(["linux", "win32"] as const)("stays off on %s", (system) => {
  expect(read({ system })).toBe(false);
  expect(log).not.toHaveBeenCalled();
});

test("stays off with the piece off", () => {
  expect(read({ piece: false })).toBe(false);
});

test("a portable bundle stays off even when kept inside a checkout", () => {
  expect(read({ bundle: true })).toBe(false);
});

test.each([
  "",
  ".git\n",
  `${shared}\n${shared}\n`,
  `${shared}\rjunk\n`,
  `${join(work, "missing")}\n`,
])("ignores an invalid path: %j", (content) => {
  writeFileSync(file, content);
  expect(read()).toBe(false);
});

test("a named regular file is not a shared git folder", () => {
  const target = join(work, "ordinary-file");
  writeFileSync(target, "");
  writeFileSync(file, `${target}\n`);
  expect(read()).toBe(false);
});

test("reads the switch once at each start, so removing it takes effect", () => {
  const lstat = vi.fn(lstatSync);
  expect(read({ lstat })).toBe(true);
  expect(lstat).toHaveBeenCalledExactlyOnceWith(file);
  rmSync(file);
  expect(read()).toBe(false);
});

test("a relative gitdir and commondir are resolved from their own files", () => {
  const gitFile = join(branch, ".git");
  const original = readFileSync(gitFile, "utf8");
  rewrite(gitFile, "gitdir: ../Repo/.git/worktrees/Branch\n");
  try {
    expect(read({ ownLocation: join(branch, "apps/cli/src") })).toBe(true);
  } finally {
    rewrite(gitFile, original);
  }
});

test.each(["not gitdir\n", `gitdir: ${join(work, "missing")}\n`])(
  "a broken worktree file stays off: %j",
  (content) => {
    const gitFile = join(branch, ".git");
    const original = readFileSync(gitFile, "utf8");
    rewrite(gitFile, content);
    try {
      expect(read({ ownLocation: join(branch, "apps/cli/src") })).toBe(false);
    } finally {
      rewrite(gitFile, original);
    }
  },
);
