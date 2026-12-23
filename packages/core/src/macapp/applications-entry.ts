// Finder's entry is an alias when possible: Launchpad ignores symbolic links.
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import type { AppPaths } from "./app.ts";

const run = promisify(execFile);

/** Foundation alone: no Finder Automation permission, registry changes or windows. */
export const ALIAS_SOURCE = String.raw`import Foundation
import Darwin

func target(_ entry: URL) -> String? {
    if let link = try? FileManager.default.destinationOfSymbolicLink(atPath: entry.path) {
        return link.hasPrefix("/") ? link : entry.deletingLastPathComponent().path + "/" + link
    }
    guard (try? entry.resourceValues(forKeys: [.isAliasFileKey]))?.isAliasFile == true,
          let data = try? URL.bookmarkData(withContentsOf: entry) else { return nil }
    var stale = false
    if let url = try? URL(resolvingBookmarkData: data, options: [.withoutUI, .withoutMounting],
                          relativeTo: nil, bookmarkDataIsStale: &stale) { return url.isFileURL ? url.path : nil }
    guard let path = NSURL.resourceValues(forKeys: [.pathKey], fromBookmarkData: data)?[.pathKey] as? String,
          path.hasPrefix("/"), !FileManager.default.fileExists(atPath: path) else { return nil }
    return path
}

func realOrMissing(_ path: String) -> String? {
    if let p = realpath(path, nil) {
        defer { free(p) }
        return String(cString: p)
    }
    guard errno == ENOENT else { return nil }
    var info = stat()
    guard lstat(path, &info) != 0, errno == ENOENT else { return nil }
    let name = (path as NSString).lastPathComponent
    let parent = (path as NSString).deletingLastPathComponent
    guard name != ".", name != "..", parent != path, let real = realOrMissing(parent) else { return nil }
    return real + "/" + name
}

func owned(_ entry: URL, _ app: URL, _ machine: URL) -> Bool {
    guard let target = target(entry) else { return false }
    var a = stat(), b = stat()
    if stat(target, &a) == 0 {
        return stat(app.path, &b) == 0 && a.st_dev == b.st_dev && a.st_ino == b.st_ino
    }
    guard errno == ENOENT else { return false }
    guard let path = realOrMissing(target), let root = realOrMissing(machine.path) else { return false }
    return path.hasPrefix(root + "/")
}

let args = CommandLine.arguments
do {
    if args.count == 4 && args[1] == "make" {
        let data = try URL(fileURLWithPath: args[2]).bookmarkData(
            options: .suitableForBookmarkFile, includingResourceValuesForKeys: [.pathKey], relativeTo: nil)
        try URL.writeBookmarkData(data, to: URL(fileURLWithPath: args[3]))
    } else if args.count == 3 && args[1] == "inspect" {
        let path = target(URL(fileURLWithPath: args[2]))
        let data = try JSONSerialization.data(withJSONObject: ["target": path.map { $0 as Any } ?? NSNull()])
        FileHandle.standardOutput.write(data)
    } else if args.count == 5 && args[1] == "remove" {
        let entry = URL(fileURLWithPath: args[2])
        var before = stat(), after = stat()
        guard lstat(entry.path, &before) == 0 else { exit(errno == ENOENT ? 0 : 1) }
        guard owned(entry, URL(fileURLWithPath: args[3]), URL(fileURLWithPath: args[4])),
              lstat(entry.path, &after) == 0, before.st_dev == after.st_dev,
              before.st_ino == after.st_ino, before.st_mtimespec.tv_sec == after.st_mtimespec.tv_sec,
              before.st_mtimespec.tv_nsec == after.st_mtimespec.tv_nsec else { exit(2) }
        guard unlink(entry.path) == 0 else { exit(1) }
        print("Removed ~/Applications/Pompom.app.")
    } else { exit(64) }
} catch { exit(1) }
`;

export interface EntryOptions {
  makeAlias?: (target: string, entry: string) => void;
  aliasTarget?: (entry: string) => string | undefined;
  log?: (line: string) => void;
}

/**
 * Under the test runner, the user's own ~/Applications is never read or written: every test
 * passes a temporary home, and one that forgot must not make an entry on the Mac running it.
 */
export function realHomeInTests(paths: AppPaths): boolean {
  return !!process.env.VITEST && paths.applicationsEntry.startsWith(homedir() + sep);
}

export const APPLICATIONS_CONFLICT =
  "~/Applications/Pompom.app is not Pompom's entry; Spotlight may not find Pompom.";

function snapshot(path: string): string | undefined {
  try {
    const s = lstatSync(path, { bigint: true });
    const bytes = s.isSymbolicLink() ? readlinkSync(path) : s.isFile() ? readFileSync(path) : "";
    return `${s.dev}:${s.ino}:${s.mode}:${s.mtimeNs}:${createHash("sha256").update(bytes).digest("hex")}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Resolve existing parents too, so a dangling link through a folder outside the machine is foreign. */
function realOrMissing(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    try {
      if (lstatSync(path).isSymbolicLink()) throw new Error("Unresolved symbolic link");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const parent = dirname(path);
    if (parent === path || basename(path) === ".." || basename(path) === ".") throw error;
    return join(realOrMissing(parent), basename(path));
  }
}

function aliasTarget(paths: AppPaths, entry: string): string | undefined {
  const out = execFileSync(paths.aliasHelper, ["inspect", entry], {
    encoding: "utf8",
    timeout: 10_000,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const value = JSON.parse(out) as { target?: unknown };
  return typeof value.target === "string" && isAbsolute(value.target) ? value.target : undefined;
}

export function applicationsEntryState(
  paths: AppPaths,
  o: EntryOptions = {},
): "missing" | "current" | "stale" | "foreign" {
  if (realHomeInTests(paths)) return "current";
  try {
    const s = lstatSync(paths.applicationsEntry);
    const link = s.isSymbolicLink() ? readlinkSync(paths.applicationsEntry) : undefined;
    const target =
      link !== undefined
        ? isAbsolute(link)
          ? link
          : `${dirname(paths.applicationsEntry)}/${link}`
        : s.isFile()
          ? (o.aliasTarget ?? ((entry) => aliasTarget(paths, entry)))(paths.applicationsEntry)
          : undefined;
    if (!target) return "foreign";
    try {
      const a = statSync(target);
      const b = statSync(paths.app);
      return a.dev === b.dev && a.ino === b.ino ? "current" : "foreign";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return "foreign";
      // A live target is never ours just because the built app is missing.
      try {
        statSync(target);
        return "foreign";
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") return "foreign";
      }
      const rel = relative(realpathSync(paths.machine), realOrMissing(target));
      return rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
        ? "stale"
        : "foreign";
    }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" &&
      snapshot(paths.applicationsEntry) === undefined
      ? "missing"
      : "foreign";
  }
}

/** Built once per source version, outside the app so uninstall can use it before removing it. */
async function prepareAliasHelper(paths: AppPaths, work: string): Promise<void> {
  const version = createHash("sha256").update(`${process.arch}\n${ALIAS_SOURCE}`).digest("hex");
  try {
    if (
      statSync(paths.aliasHelper).isFile() &&
      readFileSync(`${paths.aliasHelper}.version`, "utf8") === version
    )
      return;
  } catch {
    // Built below.
  }
  // swiftc's system stub otherwise opens Apple's tools installer.
  await run("/usr/bin/xcode-select", ["-p"], { timeout: 10_000 });
  const source = join(work, "alias.swift");
  const program = join(work, "pompom-alias");
  writeFileSync(source, ALIAS_SOURCE, { mode: 0o600 });
  await run("/usr/bin/swiftc", ["-O", "-o", program, source], {
    timeout: 120_000,
  });
  mkdirSync(dirname(paths.aliasHelper), { recursive: true, mode: 0o700 });
  renameSync(program, paths.aliasHelper);
  writeFileSync(`${paths.aliasHelper}.version`, version, { mode: 0o600 });
}

/** Called under the app's lock. A conflict or failed alias never prevents the app from working. */
export async function ensureApplicationsEntry(
  paths: AppPaths,
  o: EntryOptions = {},
): Promise<void> {
  const log = o.log ?? console.error;
  if (realHomeInTests(paths)) return;
  let work: string | undefined;
  try {
    if (!statSync(paths.app).isDirectory()) return;
    const folder = dirname(paths.applicationsEntry);
    try {
      mkdirSync(folder, { mode: 0o755 });
      chmodSync(folder, 0o755);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (!lstatSync(folder).isDirectory()) throw new Error("Applications is not a folder");
    const before = snapshot(paths.applicationsEntry);
    const state = applicationsEntryState(paths, o);
    if (state === "current") return;
    if (state === "foreign") {
      log(APPLICATIONS_CONFLICT);
      return;
    }
    work = mkdtempSync(join(folder, ".pompom-entry-"));
    const staged = join(work, "Pompom.app");
    let kind = "Finder alias";
    try {
      if (o.makeAlias) o.makeAlias(paths.app, staged);
      else {
        await prepareAliasHelper(paths, work);
        await run(paths.aliasHelper, ["make", paths.app, staged], {
          timeout: 10_000,
        });
      }
    } catch {
      rmSync(staged, { force: true });
      symlinkSync(paths.app, staged);
      kind = "symbolic link (the Finder alias could not be made)";
    }
    if (snapshot(paths.applicationsEntry) !== before) {
      log(
        "~/Applications/Pompom.app changed while Pompom was making its entry; it was left as it is.",
      );
      return;
    }
    if (before === undefined) {
      // An exclusive link cannot overwrite a file that appeared since the check.
      if (lstatSync(staged).isSymbolicLink()) symlinkSync(paths.app, paths.applicationsEntry);
      else linkSync(staged, paths.applicationsEntry);
      unlinkSync(staged);
    } else renameSync(staged, paths.applicationsEntry);
    log(`Made ~/Applications/Pompom.app as a ${kind}.`);
  } catch {
    log("Could not make ~/Applications/Pompom.app; Spotlight may not find Pompom.");
  } finally {
    if (work) rmSync(work, { recursive: true, force: true });
  }
}
