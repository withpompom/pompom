import { lstatSync, readFileSync, type Stats, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { featuresAtStart, isBundle, machineDir, platform } from "@pompom/core";

// biome-ignore lint/style/noInferrableTypes: the declaration file must not name the development switch
export const EARLY_WINDOW: string = "early-window";

/** One path, with or without its last line ending; spaces can belong to the path. */
function line(file: string): string {
  const value = readFileSync(file, "utf8").replace(/\r?\n$/, "");
  if (!value || /[\r\n]/.test(value) || value.includes("\0")) throw new Error("Expected one path.");
  return value;
}

function sharedGit(ownLocation: string): string | undefined {
  let dir = resolve(ownLocation);
  for (;;) {
    const git = join(dir, ".git");
    let entry: Stats | undefined;
    try {
      entry = statSync(git);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (entry?.isDirectory()) return git;
    if (entry) {
      if (!entry.isFile()) return;
      const pointer = line(git);
      if (!pointer.startsWith("gitdir: ")) return;
      const gitdir = resolve(dir, pointer.slice("gitdir: ".length));
      if (!statSync(gitdir).isDirectory()) return;
      return resolve(gitdir, line(join(gitdir, "commondir")));
    }
    const up = dirname(dir);
    if (up === dir) return;
    dir = up;
  }
}

/** A development-only choice, read by the CLI at start, never by the server or a command. */
export function dockPreview({
  machine = machineDir(),
  ownLocation = import.meta.dirname,
  system = platform().system,
  piece = featuresAtStart()["dock-app"],
  bundle = isBundle,
  uid = process.getuid?.(),
  log = () => {},
  lstat = lstatSync,
}: {
  machine?: string;
  ownLocation?: string;
  system?: NodeJS.Platform;
  piece?: boolean;
  bundle?: boolean;
  uid?: number;
  log?: (message: string) => void;
  lstat?: (path: string) => Pick<Stats, "uid" | "isFile" | "isSymbolicLink">;
} = {}): boolean {
  if (system !== "darwin" || !piece || bundle || uid === undefined) return false;
  const file = join(machine, EARLY_WINDOW);
  try {
    const entry = lstat(file);
    if (entry.isSymbolicLink() || !entry.isFile() || entry.uid !== uid) return false;
  } catch {
    return false;
  }
  let honoured = false;
  try {
    const named = line(file);
    const own = sharedGit(ownLocation);
    if (own && isAbsolute(named)) {
      const a = statSync(own);
      const b = statSync(named);
      // Paths may differ in case or go through links; only the folder's identity counts.
      honoured = a.isDirectory() && b.isDirectory() && a.dev === b.dev && a.ino === b.ino;
    }
  } catch {
    // A missing or damaged checkout must never turn the window on.
  }
  log(
    honoured
      ? "The Dock window is on early on this Mac (early-window)"
      : "early-window names another checkout; the window stays off",
  );
  return honoured;
}
