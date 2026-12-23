// Who made a note, from git, for the notes Pompom's records and index say nothing about: after the
// cache was deleted, or the index rebuilt past the records' seven days. The author of the commit
// that first added the note made it; you have written in it if you authored a commit after.
import type { Git } from "../history/git.ts";

export interface Origin {
  creator: string | null;
  byYou: boolean;
}

const known = new Map<string, Map<string, Origin>>();

/** Look the notes up, once each per process. A vault with no history tells nothing. */
export async function gitOrigins(git: Git, paths: string[]): Promise<Map<string, Origin>> {
  const memo = known.get(git.root) ?? new Map<string, Origin>();
  known.set(git.root, memo);
  const out = new Map<string, Origin>();
  const todo = [...new Set(paths)].filter((p) => !memo.has(p)).slice(0, 100);
  if (todo.length > 0 && git.exists) {
    const creators = new Map<string, string>();
    try {
      const { out: text } = await git.run(
        [
          "log",
          "--diff-filter=A",
          "--no-renames",
          "--format=%x01%an",
          "--name-only",
          "--",
          ...todo,
        ],
        { settings: ["core.quotepath=false"] },
      );
      let author = "";
      // Newest first, so the last time a path was added is the first.
      for (const line of text.toString("utf8").split("\n")) {
        if (line.startsWith("\u0001")) author = line.slice(1);
        else if (line !== "") creators.set(line, author);
      }
    } catch {
      // No usable history: nothing is said.
    }
    for (const p of todo) {
      const creator = creators.get(p) ?? null;
      let byYou = creator?.toLowerCase() === "you";
      if (creator !== null && !byYou) {
        try {
          const { out: log } = await git.run(["log", "--format=%an", "--", p]);
          const authors = log.toString("utf8").split("\n").filter(Boolean);
          // The last line is the commit that added it.
          byYou = authors.slice(0, -1).some((a) => a.toLowerCase() === "you");
        } catch {
          byYou = false;
        }
      }
      memo.set(p, { creator, byYou });
    }
  }
  for (const p of paths) {
    const o = memo.get(p);
    if (o) out.set(p, o);
  }
  return out;
}
