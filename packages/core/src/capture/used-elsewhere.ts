// Undo of a saved capture takes its pictures and files away with it. When a note that stays shows
// or links one of them, the Undo is refused before anything is touched, and the note is named: it
// would be left with a hole (Desk, 13 December 2026).
import { PlainError } from "../commands/registry.ts";
import { filesReached } from "../files/links-now.ts";
import type { SearchIndex } from "../search/store.ts";
import type { VaultWriter } from "../write/writer.ts";
import { withoutAdded } from "./keep.ts";

const isNote = (path: string) => /\.md$/i.test(path);

/**
 * The pictures and files a change added, which its Undo takes away: never its notes, nor another
 * file in its place now (a change set aside because the name was taken).
 */
export const filesAdded = (writer: VaultWriter, changeId: number): string[] =>
  (writer.changeInfo(changeId)?.files ?? [])
    .filter((f) => {
      if (f.op !== "create" || isNote(f.path)) return false;
      const now = writer.read(f.path);
      return now !== null && (!f.after || now.equals(f.after));
    })
    .map((f) => f.path);

/** Whether the refusal may name the note: on Pompom's own screens only. */
export const mayBeNamed = (ctx: { options: { client?: string } }): boolean =>
  (ctx.options.client ?? "cli") !== "cli";

/**
 * Throws the refusal when a file the change added is used by a note the Undo leaves. The index must
 * have every save so far (`settle`), and is opened only when the change added a file, so words alone
 * never wait for it. `named` false: no note's name is said at all (the terminal, whose grant could
 * be taken back, or a note made private, before the words arrive; Codex, 14 December 2026).
 */
export function refuseIfUsedElsewhere(
  openIndex: () => SearchIndex,
  writer: VaultWriter,
  changeId: number,
  named: boolean,
): void {
  const files = writer.changeInfo(changeId)?.files ?? [];
  const added = filesAdded(writer, changeId);
  if (added.length === 0) return;
  const index = openIndex();
  const own = new Set(files.filter((f) => isNote(f.path)).map((f) => f.path));
  const uses = new Map<string, string>();
  const rows = index.db
    .prepare(
      `select distinct n.path as path, n.title as title from links l join notes n on n.id = l.src
       where l.dest in (select value from json_each(?)) order by n.path`,
    )
    .all(JSON.stringify(added)) as { path: string; title: string }[];
  for (const r of rows) if (!own.has(r.path)) uses.set(r.path, r.title);
  // The note it was saved in, written in since: what the Undo leaves of it may show the picture
  // again, in a line of the user's own.
  for (const f of files) {
    if (!isNote(f.path) || !f.after) continue;
    const now = writer.read(f.path);
    if (!now || now.equals(f.after)) continue;
    const left = withoutAdded(now, f.before, f.after);
    if (!left) continue;
    const reached = filesReached(index.resolver(), f.path, left.toString("utf8"));
    if (added.some((path) => reached.has(path)))
      uses.set(f.path, rows.find((r) => r.path === f.path)?.title ?? f.path);
  }
  const [first] = uses;
  if (!first) return;
  const name = named ? `“${first[1]}”` : "Another note";
  const others = uses.size - 1;
  const who =
    others === 0 ? name : `${name} and ${others} other ${others === 1 ? "note" : "notes"}`;
  const kind = added.every((path) => /\.(png|jpe?g|gif|webp|avif|heic|svg)$/i.test(path))
    ? "picture"
    : "file";
  const it = `${added.length === 1 ? "the" : "a"} ${kind} this capture saved`;
  throw new PlainError(
    "refused",
    `${who} ${others === 0 ? "uses" : "use"} ${it}. Take it out there first, then undo.`,
  );
}
