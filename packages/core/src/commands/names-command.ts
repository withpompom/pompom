// `names fix` (release plan, D7): files and folders made elsewhere whose names will not work on
// Windows, or that differ from another in their folder only in case or in how a character is
// encoded, are renamed to names that work everywhere, through the usual renames, so every link to
// them is kept and each rename is one change `change undo` reverses. `doctor` lists them first.
import { z } from "zod";
import { portableName } from "../files/names.ts";
import { classifyNote, readPolicy } from "../privacy/classify.ts";
import { readGrant } from "../privacy/grants.ts";
import { clashKey, notPortable, pathKey } from "../vault/paths.ts";
import { inPrivateFolder } from "../vault/private.ts";
import { readSettings } from "../vault/settings.ts";
import type { Context } from "./context.ts";
import { noteRename } from "./file-commands.ts";
import { folderRename } from "./folder-commands.ts";
import { CommandError, defineCommand } from "./registry.ts";

/** Longer than this, a path is too long for Windows once a vault's own folder is added in front. */
export const TOO_LONG = 230;

/** One name that will not work on every system, and why, as `doctor` says it. */
export interface NameProblem {
  /** The file or folder to rename, as a vault path. */
  path: string;
  kind: "file" | "folder";
  why: string;
  /** Whether a rename can fix it (a path too long is shortened by hand). */
  fixable: boolean;
}

/**
 * The names in these files' paths that will not work on every system, shallowest first: a folder's
 * name is fixed before the files inside it. A pair that a disk ignoring case takes for one name
 * gives the later of the two.
 */
export function nameProblems(paths: string[]): NameProblem[] {
  const found = new Map<string, NameProblem>();
  const seen = new Map<string, Map<string, string>>();
  for (const path of [...paths].sort()) {
    const parts = path.split("/");
    let problem = false;
    for (let i = 0; i < parts.length && !problem; i++) {
      const name = parts[i] as string;
      const at = parts.slice(0, i + 1).join("/");
      const kind = i === parts.length - 1 ? "file" : "folder";
      const why = notPortable(name);
      if (why) {
        if (!found.has(at))
          found.set(at, { path: at, kind, why: `"${name}" ${why}`, fixable: true });
        problem = true;
        continue;
      }
      const folder = parts.slice(0, i).join("/");
      const names = seen.get(folder) ?? new Map<string, string>();
      seen.set(folder, names);
      const other = names.get(clashKey(name));
      if (other === undefined) names.set(clashKey(name), name);
      else if (other !== name) {
        if (!found.has(at))
          found.set(at, {
            path: at,
            kind,
            // A pair Pompom itself reads as one name (case or Unicode form alone) cannot be renamed
            // through its safe writes, which refuse a name with two spellings on disk; only a pair
            // that differs further (σ and ς) can.
            why:
              pathKey(name) === pathKey(other)
                ? `"${name}" and "${other}" are one name on Windows and on a Mac's usual disk; rename one of them in your file manager`
                : `"${name}" and "${other}" are one name on Windows and on a Mac's usual disk`,
            fixable: pathKey(name) !== pathKey(other),
          });
        problem = true;
      }
    }
    if (!problem && path.length > TOO_LONG)
      found.set(path, {
        path,
        kind: "file",
        why: "is too long a path for Windows; shorten it by hand",
        fixable: false,
      });
  }
  return [...found.values()].sort(
    (a, b) => a.path.split("/").length - b.path.split("/").length || (a.path < b.path ? -1 : 1),
  );
}

/** A name that works everywhere for `name`, not taken by any other in its folder. */
export function portableFor(name: string, taken: Set<string>): string {
  const dot = /\.[A-Za-z0-9]{1,8}$/.exec(name);
  const ext = dot ? dot[0] : "";
  const stem = portableName(ext ? name.slice(0, -ext.length) : name) || "Untitled";
  for (let n = 1; n < 1000; n++) {
    const candidate = `${stem}${n === 1 ? "" : ` ${n}`}${ext}`;
    if (notPortable(candidate) === null && !taken.has(clashKey(candidate))) return candidate;
  }
  throw new CommandError("refused", `Too many files are called ${stem} there.`);
}

/**
 * The new name for `name` among the names in its folder (`siblings`, spelt as on disk, its own
 * included): free beside every other, a sibling differing only in case or Unicode form included;
 * its own name, spelt exactly so, is free to keep with a changed case.
 */
export function newNameIn(name: string, siblings: Set<string>): string {
  return portableFor(name, new Set([...siblings].filter((n) => n !== name).map(clashKey)));
}

const fix = z.object({ from: z.string(), to: z.string(), change: z.number() });

/**
 * Who may be named: a terminal with the grant names every path; otherwise only notes known to be
 * public, by the index and by the note as it is now, as `doctor` does, and a folder outside the
 * Private folder holding one of them, whose path already shows the folder's name. Others are only
 * counted.
 */
function namer(ctx: Context): (path: string, kind: "file" | "folder", paths: string[]) => boolean {
  const vault = ctx.vault();
  const granted = readGrant(readSettings(vault).settings.id, "cli").granted;
  const policy = readPolicy(vault);
  const note = (path: string) => {
    if (inPrivateFolder(path) || !/\.md$/i.test(path)) return false;
    try {
      if (ctx.index().privacyOf(path) !== "public") return false;
      return classifyNote(path, vault.read(path), policy) === "public";
    } catch {
      return false;
    }
  };
  return (path, kind, paths) => {
    if (granted) return true;
    if (kind === "file") return note(path);
    if (inPrivateFolder(`${path}/x.md`)) return false;
    const inside = `${path}/`;
    return paths.some((p) => p.startsWith(inside) && note(p));
  };
}

/** The names already in each folder, as a disk ignoring case compares them. */
function namesByFolder(paths: string[]): Map<string, Set<string>> {
  const by = new Map<string, Set<string>>();
  for (const path of paths) {
    const parts = path.split("/");
    for (let i = 0; i < parts.length; i++) {
      const folder = parts.slice(0, i).join("/");
      const names = by.get(folder) ?? new Set<string>();
      by.set(folder, names);
      names.add(parts[i] as string);
    }
  }
  return by;
}

export const namesFix = defineCommand({
  name: "names fix",
  summary:
    "Rename files and folders whose names will not work on Windows or on a disk that ignores case, keeping every link to them",
  input: z.object({
    preview: z.boolean().default(false).describe("Show what would be renamed, and rename nothing"),
  }),
  output: z.object({
    preview: z.boolean(),
    /** Renamed (or, with preview, to be renamed); private ones are counted, not named. */
    fixed: z.array(fix.extend({ change: z.number().optional() })),
    unnamed: z.number(),
    /** What could not be renamed, and why. */
    left: z.array(z.object({ path: z.string(), why: z.string() })),
    leftUnnamed: z.number(),
  }),
  positional: [],
  effects: { vault: "write", cache: "read" },
  forAgents: "ask",
  clients: ["cli"],
  needsVault: true,
  async run(ctx, { preview }) {
    const named = namer(ctx);
    const fixed: Array<{ from: string; to: string; change?: number }> = [];
    const left: Array<{ path: string; why: string }> = [];
    let unnamed = 0;
    let leftUnnamed = 0;
    const tried = new Set<string>();
    /** Named or only counted, as judged before anything is renamed. */
    const say = (shown: boolean, list: () => void, count: () => void) => (shown ? list() : count());
    // The vault is read once, and again only after a folder is renamed (it moves what is in it);
    // a file renamed is put right in what was read. So the work follows the names to fix, not the
    // size of the vault times them.
    let paths: string[] = [];
    let problems: NameProblem[] = [];
    let folders = new Map<string, Set<string>>();
    const read = () => {
      paths = ctx
        .vault()
        .files()
        .map((f) => f.path);
      problems = nameProblems(paths);
      folders = namesByFolder(paths);
    };
    read();
    for (let round = 0; round < 10_000; round++) {
      const problem = problems.find((p) => !tried.has(p.path));
      if (!problem) break;
      tried.add(problem.path);
      const shown = named(problem.path, problem.kind, paths);
      if (!problem.fixable) {
        say(
          shown,
          () => left.push({ path: problem.path, why: problem.why }),
          () => leftUnnamed++,
        );
        continue;
      }
      const at = problem.path.lastIndexOf("/");
      const folder = at < 0 ? "" : problem.path.slice(0, at);
      const name = problem.path.slice(at + 1);
      const prefix = folder ? `${folder}/` : "";
      const names = folders.get(folder) ?? new Set<string>();
      folders.set(folder, names);
      const to = newNameIn(name, names);
      // Taken from now on, so two in one folder never get the same new name.
      names.add(to);
      if (preview) {
        // Nothing is renamed: each is shown once, a folder's files as they are now.
        say(
          shown,
          () => fixed.push({ from: problem.path, to: `${prefix}${to}` }),
          () => unnamed++,
        );
        continue;
      }
      try {
        const done =
          problem.kind === "folder"
            ? await folderRename.run(
                ctx,
                folderRename.input.parse({ folder: problem.path, name: to }),
              )
            : await noteRename.run(
                ctx,
                noteRename.input.parse({ note: problem.path, name: to.replace(/\.md$/i, "") }),
              );
        const change = (done as { change?: number }).change;
        say(
          shown,
          () =>
            fixed.push({
              from: problem.path,
              to: `${prefix}${to}`,
              ...(change !== undefined ? { change } : {}),
            }),
          () => unnamed++,
        );
        if (problem.kind === "folder") read();
        else {
          paths = paths.map((p) => (p === problem.path ? `${prefix}${to}` : p));
          problems = problems.filter((p) => p.path !== problem.path);
        }
      } catch (error) {
        say(
          shown,
          () => left.push({ path: problem.path, why: (error as Error).message }),
          () => leftUnnamed++,
        );
      }
    }
    return { preview, fixed, unnamed, left, leftUnnamed };
  },
  format: (o) => {
    const n = o.fixed.length + o.unnamed;
    const lines = [
      n === 0 && o.left.length + o.leftUnnamed === 0
        ? "Every name works on every system."
        : o.preview
          ? `Would rename ${n} ${n === 1 ? "file or folder" : "files and folders"}, keeping every link:`
          : `Renamed ${n} ${n === 1 ? "file or folder" : "files and folders"}, keeping every link:`,
      ...o.fixed.map(
        (f) =>
          `  ${f.from} → ${f.to}${f.change !== undefined ? ` (pompom change undo ${f.change})` : ""}`,
      ),
      o.unnamed ? `  and ${o.unnamed} that may be private, not named here.` : "",
      ...o.left.map((l) => `Left as it is: ${l.path}: ${l.why}`),
      o.leftUnnamed
        ? `Left as they are: ${o.leftUnnamed} that may be private, not named here.`
        : "",
    ];
    return lines.filter(Boolean).join("\n");
  },
});

export const NAMES_COMMANDS = [namesFix];
