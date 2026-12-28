// Several rows picked in Files, acted on together (docs/files-many-plan.md, "The group"). Plain
// data, no imports from the screen: which picked rows an action takes, which stay and why, and the
// group's name in words.
import { isGuidelines } from "./guidelines.ts";

/** A picked row that can act in a group: a note or a real folder. */
export interface Picked {
  path: string;
  folder: boolean;
  title: string;
  /** One of Pompom's own folders (Daily, Inbox, Private): it stays for every action. */
  own?: boolean;
  /** A private folder (locked): Make private leaves it, private already. */
  locked?: boolean;
}

export type GroupAction = "move" | "private" | "trash";

export interface Group {
  /** What the action takes, in the tree's order, each once. */
  roots: Picked[];
  /** Plain lines saying what stays and why, shown greyed under the action (nothing skipped silently). */
  stays: string[];
  /** Rows left because they are private already (Make private only). */
  already: number;
  /** "3 notes and 2 folders": what the action takes. */
  name: string;
}

/** Pompom's Private folder: a note or folder moved into it becomes private. */
export const PRIVATE_FOLDER = "Private";

/** Compared as the vault compares paths: the disk ignores case, and a name may come in either form. */
const key = (p: string) => p.normalize("NFC").toLowerCase();

/** Whether two paths are the same one, as the vault compares them. */
export const samePath = (a: string, b: string) => key(a) === key(b);

/**
 * The Private folder or anything in it, as core judges it (`inPrivateFolder`): case, Unicode form,
 * a dotless i and characters that do not show aside.
 */
export const inPrivate = (path: string) =>
  key(
    (path.split("/")[0] ?? "").replace(/\p{Default_Ignorable_Code_Point}/gu, "").toUpperCase(),
  ) === key(PRIVATE_FOLDER);

/** Whether `path` is `folder` itself or inside it. */
export const pathIn = (path: string, folder: string) =>
  key(path) === key(folder) || key(path).startsWith(`${key(folder)}/`);

const many = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** "3 notes and 2 folders", "1 note and 1 folder", "2 folders". */
export function groupName(rows: Array<{ folder: boolean }>): string {
  const folders = rows.filter((r) => r.folder).length;
  const notes = rows.length - folders;
  return [notes ? many(notes, "note") : "", folders ? many(folders, "folder") : ""]
    .filter(Boolean)
    .join(" and ");
}

/** "Daily", "Daily and Inbox", "Daily, Inbox and Private". */
const names = (xs: string[]) =>
  xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;

/**
 * The picked rows once each: duplicates in another case or form once, and anything inside a picked
 * folder dropped, since it goes with the folder (worked out from paths, so a note inside a folded,
 * picked folder still counts once, as the folder).
 */
export function distinct(picked: Picked[]): Picked[] {
  const once: Picked[] = [];
  for (const p of picked) if (!once.some((o) => key(o.path) === key(p.path))) once.push(p);
  return once.filter((p) => !once.some((f) => f !== p && f.folder && pathIn(p.path, f.path)));
}

/** What `action` takes of the picked rows, and what stays with the reason why. */
export function pickedGroup(picked: Picked[], action: GroupAction): Group {
  const rows = distinct(picked);
  const own = rows.filter((r) => r.own);
  const guidelines = rows.filter((r) => !r.folder && isGuidelines(r.path));
  const stays: string[] = [];
  if (own.length)
    stays.push(
      `${names(own.map((r) => r.title))} ${own.length === 1 ? "stays" : "stay"}: Pompom uses ${own.length === 1 ? "it" : "them"}.`,
    );
  let roots = rows.filter((r) => !r.own);
  // The AGENTS note stays where AI tools look; it can still go to the trash, after its question.
  if (action !== "trash" && guidelines.length) {
    stays.push("AGENTS stays at the top, where AI tools look.");
    roots = roots.filter((r) => !guidelines.includes(r));
  }
  let already = 0;
  if (action === "private") {
    const private_ = roots.filter((r) => inPrivate(r.path) || r.locked);
    already = private_.length;
    if (already)
      stays.push(
        already === 1
          ? `${private_[0]?.title} is private already.`
          : `${already} are private already.`,
      );
    roots = roots.filter((r) => !private_.includes(r));
  }
  return { roots, stays, already, name: groupName(roots) };
}
