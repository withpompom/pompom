// Any Markdown file (docs/markdown-reader-plan.md, Reading and Editing): what the note's editor does
// differently for a file opened from outside the vault. The same editor and the same one page, but
// read and saved through the grant's own commands, saved after a two-second pause rather than as
// often as a note, and with nothing of the vault's: no links made, no margin, no tasks, no
// attachments, no automatic edits. Everything opened counts as private for every route out.
import { call, openedFileHref, type Rendered } from "../api.ts";
import type { LinkTarget } from "../editor.ts";
import { openedHref } from "../route.ts";
import { knownPlace } from "./drafts.ts";

/** A file opened from outside the vault: its grant, and its name inside it ("" for a file grant). */
export interface OpenedPlace {
  grant: string;
  file: string;
}

/**
 * What the editor files an opened file's drafts, place and kept state under. Never a vault path,
 * which never starts with "/".
 */
export const openedKey = (o: OpenedPlace) => `//opened/${o.grant}/${o.file}`;

/** An opened file saves after this long without typing, and when it is left (plan, Editing). */
export const OPENED_SAVE_AFTER_MS = 2000;

/** What `opened render` answers. */
export interface OpenedRendered {
  file: string;
  title: string;
  html: string;
  warnings: string[];
  /** Where it is, for people: "~/project/docs". */
  where: string;
  /** The file's own name for what is kept of it, the same when it is closed and opened again. */
  place: string;
  /** The same for what its grant opened: the file, or the folder it is in. */
  top: string;
  /** Why it opens read only, in one line; absent when it can be written. */
  readOnly?: string;
  source?: { text: string; hash: string };
  blocks?: Rendered["blocks"];
  links?: Rendered["links"];
}

/** Render an opened file, or `text` as it would be, in the shape the editor reads a note's in. */
export async function renderOpened(
  o: OpenedPlace,
  text?: string,
  /** Share a render of the saved file already under way: the page's and the editor's. */
  share = false,
  signal?: AbortSignal,
): Promise<Rendered & { where: string; readOnly?: string }> {
  const r = await call<OpenedRendered>(
    "opened render",
    { id: o.grant, file: o.file, ...(text !== undefined ? { text } : {}) },
    signal,
    share,
  );
  // A grant closed and made again has another id: unsaved words are kept under the file itself.
  if (r.place)
    knownPlace(
      openedKey(o),
      `//opened/${r.place}/${r.file.slice(r.file.lastIndexOf("/") + 1)}`,
      r.top,
    );
  return {
    path: openedKey(o),
    title: r.title,
    html: r.html,
    warnings: r.warnings,
    // Private for every route out (rule 8): "Ask about this" and the like never offer it.
    meta: { folder: r.where, tags: [], aliases: [], modified: 0, private: true },
    where: r.where,
    ...(r.readOnly ? { readOnly: r.readOnly } : {}),
    ...(r.source ? { source: r.source } : {}),
    ...(r.blocks ? { blocks: r.blocks } : {}),
    ...(r.links ? { links: r.links } : {}),
  };
}

/** Save an opened file, if it is still the version with `hash`: as `note write` answers. */
export async function writeOpened(
  o: OpenedPlace,
  text: string,
  hash: string,
  named: { save: string; attempt: number },
) {
  const r = await call<{ hash: string }>("opened write", {
    id: o.grant,
    file: o.file,
    text,
    hash,
    ...named,
  });
  return { hash: r.hash, changedAfter: false };
}

/** The links an opened file's editor follows: inside the grant only, by the render's own map. */
export const openedLinks = (o: OpenedPlace) => ({
  /** A file in the same folder grant, at a heading or block. */
  href: (file: string, anchor?: string) => openedHref(o.grant, file, anchor),
  /** A picture or PDF it shows, keyed for that one file. */
  fileHref: (file: string) => openedFileHref(o.grant, file),
  /** A tag searches the opened folder, never the vault. */
  tagHref: (tag: string) => `${openedHref(o.grant)}?q=${encodeURIComponent(`#${tag}`)}`,
});

/** Why pictures and files cannot be pasted or dropped into an opened file. */
export const NO_ATTACHING =
  "Pictures and files are added to notes in your vault. This file is outside it, so Pompom leaves its folder as it is.";

/**
 * An opened folder's names, asked again after a few seconds: what `[[` offers. Kept for a few
 * folders at most, and forgotten when a grant closes (Codex review 3).
 */
const names = new Map<string, { at: number; files: Promise<string[]> }>();
const NAMES_KEPT = 8;
const MARKDOWN = /\.(md|markdown|mdown|mkd)$/i;

/** A grant closed: what its folder's `[[` offered goes with it. */
export const forgetOpenedTargets = (grant: string) => names.delete(grant);

/** How many folders' names are kept now: for tests. */
export const openedTargetsKept = () => names.size;

/** The files of an opened folder that a typed `[[` may name, as Obsidian names them. */
export const findOpenedTargets =
  (o: OpenedPlace) =>
  async (query: string): Promise<LinkTarget[]> => {
    let kept = names.get(o.grant);
    if (!kept || Date.now() - kept.at > 5000) {
      kept = {
        at: Date.now(),
        files: call<{ files: string[] }>("opened files", { id: o.grant }).then(
          (r) => r.files,
          () => [],
        ),
      };
      names.delete(o.grant);
      names.set(o.grant, kept);
      for (const id of names.keys()) {
        if (names.size <= NAMES_KEPT) break;
        names.delete(id);
      }
    }
    const q = query.trim().toLowerCase();
    const out: LinkTarget[] = [];
    for (const f of await kept.files) {
      if (!MARKDOWN.test(f) || f === o.file) continue;
      const name = f.slice(f.lastIndexOf("/") + 1).replace(MARKDOWN, "");
      if (q && !name.toLowerCase().includes(q)) continue;
      out.push({
        target: name,
        ...(f.includes("/") ? { detail: f.slice(0, f.lastIndexOf("/")) } : {}),
      });
      if (out.length >= 8) break;
    }
    return out;
  };
