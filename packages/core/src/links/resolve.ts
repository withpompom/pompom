import { posix } from "node:path";
import type { LinkRef, ParsedNote } from "../markdown/parse.ts";

/** What the resolver needs to know about a note. */
export type NoteNames = Pick<ParsedNote, "path" | "aliases" | "headings" | "blockIds">;

import { decodeUrlPath } from "../vault/paths.ts";
import { findHeading, headingKey } from "./heading-path.ts";

export type LinkStatus = "ok" | "broken" | "blocked";

export interface ResolvedLink extends LinkRef {
  /** Vault path of the note or file the link reaches, or null. */
  to: string | null;
  status: LinkStatus;
  /** Why a link is broken or blocked, for people reading `pompom links`. */
  reason?: string;
  /**
   * An opened file's link leading outside what was opened (opened/render.ts), which the page offers
   * to open through macOS's panel: `link` is where it leads from the grant's own place, absent for
   * the grant's place itself; `pictures` for a picture beside a file opened alone ("Show pictures
   * from this folder").
   */
  outside?: { link?: string; pictures?: true };
}

const lower = (s: string) => s.normalize("NFC").toLowerCase();
const stripMd = (p: string) => p.replace(/\.md$/i, "");
const depth = (p: string) => p.split("/").length;
const isNote = (p: string) => /\.md$/i.test(p);
const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

export { headingKey };

/**
 * The key a file is found under by name: its last path segment, lower-cased, without `.md` for a
 * note. The index keeps it as `notes.link_key`, so the two can never disagree (scoped-names-plan).
 */
export function linkKeyOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return lower(path.toLowerCase().endsWith(".md") ? stripMd(name) : name);
}

/**
 * For a restricted reader (docs/scoped-names-plan.md): the notes that may be seen with a name or an
 * alias, read from the index's public-only rows, so the work follows public namesakes alone.
 */
export interface PublicNames {
  /** Public notes whose file name has this key. */
  notes(key: string): readonly string[];
  /** Public notes with this alias (lower-cased as the resolver does). */
  aliases(key: string): readonly string[];
}

/**
 * Resolves links the way Obsidian does: by file name, ignoring case; a path in the link matches the
 * end of a file's path; when several files match, one in the linking note's folder wins, then the
 * shortest path. Pompom also resolves a link by a note's aliases when no file name matches.
 */
export class LinkResolver {
  /** Lower-case name without `.md` for notes, with the extension for other files → paths. */
  readonly #byName = new Map<string, string[]>();
  readonly #byAlias = new Map<string, string[]>();
  /** The files that are not notes, by the same key: a restricted reader's name lookup reads only these. */
  readonly #filesByName = new Map<string, string[]>();
  readonly #paths = new Set<string>();
  /** Lower-case path → path, to find a file by its full path at once. */
  readonly #pathKeys = new Map<string, string>();
  readonly #notes = new Map<string, NoteNames>();

  constructor(files: string[], notes: NoteNames[]) {
    for (const path of files) this.addFile(path);
    for (const note of notes) this.addNote(note);
  }

  addFile(path: string) {
    this.#paths.add(path);
    this.#pathKeys.set(lower(path), path);
    const key = linkKeyOf(path);
    const list = this.#byName.get(key) ?? [];
    if (!list.includes(path)) list.push(path);
    this.#byName.set(key, list);
    if (!path.toLowerCase().endsWith(".md")) {
      const files = this.#filesByName.get(key) ?? [];
      if (!files.includes(path)) files.push(path);
      this.#filesByName.set(key, files);
    }
  }

  addNote(note: NoteNames) {
    this.#notes.set(note.path, note);
    if (!this.#paths.has(note.path)) this.addFile(note.path);
    for (const alias of note.aliases) {
      const list = this.#byAlias.get(lower(alias)) ?? [];
      if (!list.includes(note.path)) list.push(note.path);
      this.#byAlias.set(lower(alias), list);
    }
  }

  /**
   * Whether another file has this one's name, so a link to it is shown with its folder. With
   * `visible`, only among the files a restricted reader may see; without it, among all, which is
   * why the render passes it only for Pompom's own screens.
   */
  sharesName(path: string, visible?: (path: string) => boolean): boolean {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const key = lower(path.toLowerCase().endsWith(".md") ? stripMd(name) : name);
    return (this.#byName.get(key) ?? []).some((p) => p !== path && (!visible || visible(p)));
  }

  /**
   * The other files with this one's name (any case), so a link written to it names enough of its
   * path to be the one (links/file-link.ts). With `visible`, only those a restricted reader may see.
   */
  namesakes(path: string, visible?: (path: string) => boolean): string[] {
    return (this.#byName.get(linkKeyOf(path)) ?? []).filter(
      (p) => p !== path && (!visible || visible(p)),
    );
  }

  removeFile(path: string) {
    this.#paths.delete(path);
    if (this.#pathKeys.get(lower(path)) === path) this.#pathKeys.delete(lower(path));
    this.removeNote(path);
    const key = linkKeyOf(path);
    const list = (this.#byName.get(key) ?? []).filter((p) => p !== path);
    if (list.length) this.#byName.set(key, list);
    else this.#byName.delete(key);
    const files = (this.#filesByName.get(key) ?? []).filter((p) => p !== path);
    if (files.length) this.#filesByName.set(key, files);
    else this.#filesByName.delete(key);
  }

  removeNote(path: string) {
    const note = this.#notes.get(path);
    if (!note) return;
    this.#notes.delete(path);
    for (const alias of note.aliases) {
      const list = (this.#byAlias.get(lower(alias)) ?? []).filter((p) => p !== path);
      if (list.length) this.#byAlias.set(lower(alias), list);
      else this.#byAlias.delete(lower(alias));
    }
  }

  /** The key a link target is found under: its last path segment, lower-case, without `.md`. */
  static keyOf(target: string): string {
    const t = target.trim();
    const last = t.slice(t.lastIndexOf("/") + 1);
    return lower(/\.md$/i.test(last) ? stripMd(last) : last);
  }

  #pick(candidates: string[], from: string, visible?: (path: string) => boolean): string | null {
    if (candidates.length === 0) return null;
    const here = dirOf(from);
    const ranked = [...candidates].sort((a, b) => {
      const sa = dirOf(a) === here ? 0 : 1;
      const sb = dirOf(b) === here ? 0 : 1;
      return sa - sb || depth(a) - depth(b) || (a < b ? -1 : a > b ? 1 : 0);
    });
    if (!visible) return ranked[0] as string;
    // The first that may be seen, asking only of those ranked above it: hidden namesakes ranked
    // below the answer are never looked at, so the work does not grow with them (Codex,
    // 7 November 2026).
    for (const c of ranked) if (visible(c)) return c;
    return null;
  }

  #byPath(path: string): string | undefined {
    const key = lower(path);
    return this.#pathKeys.get(key) ?? this.#pathKeys.get(`${key}.md`);
  }

  /**
   * The file a link target reaches from the note at `from`, or why it does not. Wikilink targets are
   * literal text. Markdown link targets are URLs: they are decoded, `./` and `../` are relative to the
   * linking note, and any other folder path starts at the vault root.
   */
  resolveTarget(
    target: string,
    from: string,
    markdown: boolean,
    /**
     * For a restricted reader: only these files exist. Names resolve among them alone, so a hidden
     * note never takes a link from a note that may be seen, and never shows by its absence.
     */
    visible?: (path: string) => boolean,
    /**
     * With `visible`, for a restricted reader: the public notes by name and alias, from the index.
     * Names and aliases are then found among these and the files alone, never among hidden
     * namesakes, so the work does not grow with them (docs/scoped-names-plan.md).
     */
    publicNames?: PublicNames,
  ): { to: string | null; status: LinkStatus; reason?: string } {
    const byPath = (p: string) => {
      const hit = this.#byPath(p);
      return hit && (!visible || visible(hit)) ? hit : undefined;
    };
    const t = (markdown ? decodeUrlPath(target) : target).trim();
    if (t === "") return { to: from, status: "ok" };
    if (t.startsWith("/") || t.includes("\\") || t.includes("\0"))
      return { to: null, status: "blocked", reason: "not a vault path" };
    if (markdown && (t.startsWith("./") || t.startsWith("../"))) {
      const joined = posix.normalize(posix.join(dirOf(from), t));
      if (joined.startsWith("../") || joined === "..")
        return { to: null, status: "blocked", reason: "leaves the vault" };
      const hit = byPath(joined);
      return hit
        ? { to: hit, status: "ok" }
        : { to: null, status: "broken", reason: "no such note or file" };
    }
    if (t.split("/").includes(".."))
      return { to: null, status: "blocked", reason: "leaves the vault" };
    if (markdown && t.includes("/")) {
      const hit = byPath(posix.normalize(t));
      if (hit) return { to: hit, status: "ok" };
    }
    const segments = t.split("/");
    const last = segments[segments.length - 1] as string;
    const nameKey = lower(/\.md$/i.test(last) ? stripMd(last) : last);
    if (visible && publicNames)
      return this.#resolvePublic(t, segments, nameKey, from, visible, publicNames);
    let candidates = this.#byName.get(nameKey) ?? [];
    if (segments.length > 1) {
      const suffix = lower(stripMd(t));
      candidates = candidates.filter((c) => {
        const p = lower(stripMd(c));
        return p === suffix || p.endsWith(`/${suffix}`);
      });
    }
    const byName = this.#pick(candidates, from, visible);
    if (byName) return { to: byName, status: "ok" };
    if (segments.length === 1) {
      const byAlias = this.#pick(this.#byAlias.get(lower(t)) ?? [], from, visible);
      if (byAlias) return { to: byAlias, status: "ok" };
    }
    return { to: null, status: "broken", reason: "no such note or file" };
  }

  /**
   * A name or alias for a restricted reader: the public notes the index gives, kept only when this
   * resolver knows them too (it may lag another connection's commits), and the files by the same
   * key, each asked of `visible` as before. Ranked as `#pick` ranks all, so the first public
   * candidate is the first visible one; aliases only when no name matched, as for everyone.
   */
  #resolvePublic(
    t: string,
    segments: string[],
    nameKey: string,
    from: string,
    visible: (path: string) => boolean,
    names: PublicNames,
  ): { to: string | null; status: LinkStatus; reason?: string } {
    const notes = names.notes(nameKey).filter((p) => this.#notes.has(p) && this.#paths.has(p));
    let candidates = [...notes, ...(this.#filesByName.get(nameKey) ?? [])];
    if (segments.length > 1) {
      const suffix = lower(stripMd(t));
      candidates = candidates.filter((c) => {
        const p = lower(stripMd(c));
        return p === suffix || p.endsWith(`/${suffix}`);
      });
    }
    const pub = new Set(notes);
    // The public notes need no further question; the files are asked of `visible`, one each.
    const byName = this.#pick(candidates, from, (p) => pub.has(p) || (!isNote(p) && visible(p)));
    if (byName) return { to: byName, status: "ok" };
    if (segments.length === 1) {
      const key = lower(t);
      const byAlias = this.#pick(
        names
          .aliases(key)
          .filter((p) => this.#notes.get(p)?.aliases.some((a) => lower(a) === key) ?? false),
        from,
      );
      if (byAlias) return { to: byAlias, status: "ok" };
    }
    return { to: null, status: "broken", reason: "no such note or file" };
  }

  resolve(
    link: LinkRef,
    from: string,
    visible?: (path: string) => boolean,
    publicNames?: PublicNames,
  ): ResolvedLink {
    const r = this.resolveTarget(
      link.target,
      from,
      link.source === "markdown",
      visible,
      publicNames,
    );
    if (r.status !== "ok" || !link.anchor || !r.to) return { ...link, ...r };
    const target = this.#notes.get(r.to);
    if (!target) return { ...link, ...r };
    if (link.anchor.startsWith("^")) {
      return target.blockIds.includes(link.anchor.slice(1))
        ? { ...link, ...r }
        : { ...link, to: r.to, status: "broken", reason: `no block ${link.anchor}` };
    }
    // A heading link may name one heading or a path of them, `#Section#Sub`: the last must exist,
    // under the ones before it, in order.
    return findHeading(target.headings, link.anchor) !== -1
      ? { ...link, ...r }
      : { ...link, to: r.to, status: "broken", reason: `no heading "${link.anchor}"` };
  }
}
