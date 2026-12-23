// Any Markdown file (docs/markdown-reader-plan.md, Reading): an opened file set by the same renderer
// as notes, so a README reads like a well-set page. Links resolve inside the grant only, through
// its one table (reach.ts): a Markdown link as GitHub reads it, relative to the file; a wikilink by
// Obsidian's rules among the folder's files; an embed read through the grant. Anything outside the
// grant is never read, and its link is blocked, so the page can offer the open panel instead.
// Addresses name the grant by id and the file by its name inside it, never a real path.
import { closeSync, fstatSync, lstatSync, type Stats } from "node:fs";
import { posix } from "node:path";
import { LinkResolver, type ResolvedLink } from "../links/resolve.ts";
import type { LinkRef } from "../markdown/parse.ts";
import { type RenderEnvironment, type Rendered, renderNote } from "../render/render.ts";
import { decodeUrlPath } from "../vault/paths.ts";
import { listFolder } from "./files.ts";
import type { OpenedGrant } from "./grants.ts";
import { openReached, type ReachGuard, reach, readCapped } from "./reach.ts";
import { cloudState, realHome } from "./volumes.ts";
import { MAX_BYTES } from "./writer.ts";

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const MARKDOWN = /\.(md|markdown|mdown|mkd)$/i;
const IMAGE = /\.(png|jpe?g|gif|webp|avif|bmp|svg|heic|heif)$/i;
/**
 * A wikilink to a file that is not a note: Obsidian names a note without `.md`, so a name with a
 * dot (`Release.v1`) is a note unless it ends as a file of another kind does. A type not listed
 * only starts the panel at the file's folder, since no such note is there: never a grant.
 */
const ATTACHMENT =
  /\.(png|jpe?g|gif|webp|avif|bmp|svg|heic|heif|tiff?|ico|pdf|mp[34]|m4[av]|aac|aiff?|opus|wav|ogg|ogv|flac|mov|webm|mkv|avi|mpe?g|3gp|zip|gz|tgz|rar|7z|docx?|xlsx?|pptx?|pages|numbers|key|odt|ods|odp|rtf|txt|csv|tsv|json|ya?ml|toml|xml|html?|css|js|mjs|ts|tsx|jsx|py|rb|go|rs|java|c|h|cpp|swift|sh|canvas|excalidraw|base|epub|dmg|pkg|app|exe)$/i;
/** A link's target as a path, `%2E` and the like read; as written if it does not decode. */
const decoded = (t: string) => {
  try {
    return decodeURIComponent(t);
  } catch {
    return t;
  }
};

/** The page's address for an opened file, and for a picture or PDF it shows. */
export const openedHref = (grantId: string, rel: string, anchor?: string) =>
  `#/opened/${grantId}/${encodePath(rel)}${anchor ? `?at=${encodeURIComponent(anchor)}` : ""}`;
export const openedFileHref = (grantId: string, rel: string) =>
  `/opened-file/${grantId}/${encodePath(rel)}`;

/** How long a folder's names are used again for wikilinks before it is listed afresh. */
const NAMES_MS = 5_000;
/** At most this many folders' names kept at once, the least recently listed going first. */
const NAMES_KEPT = 16;
const names = new Map<string, { at: number; resolver: LinkResolver }>();

function resolverFor(grant: OpenedGrant, root: string, now: number): LinkResolver {
  const kept = names.get(grant.id);
  if (kept && now - kept.at < NAMES_MS) return kept.resolver;
  // A folder over the listing cap resolves among the files listed: by name, within the budget.
  const resolver = new LinkResolver(listFolder(root).files, []);
  names.delete(grant.id);
  names.set(grant.id, { at: now, resolver });
  for (const id of names.keys()) {
    if (names.size <= NAMES_KEPT) break;
    names.delete(id);
  }
  return resolver;
}

/** A grant closed: its folder's names go with it (Codex review 2). */
export function forgetOpenedNames(grantId: string): void {
  names.delete(grantId);
}

/** How many folders' names are kept now: for tests. */
export const openedNamesKept = () => names.size;

/**
 * Render the text of `file` (its name inside the grant; a file grant's own name for a file grant)
 * as the page shows it. `root` is the grant's real folder for a folder grant.
 */
export function renderOpened(
  grant: OpenedGrant,
  file: string,
  text: string,
  guard: ReachGuard,
  o: { codeAndPictures?: boolean; emoji?: boolean; now?: number } = {},
): Rendered {
  const own = grant.kind === "file" ? file : undefined;
  // The name reach() knows a file by: "" for a file grant's own file.
  const relOf = (p: string) => (p === own ? "" : p);
  const folderRoot = grant.kind === "folder" ? reach(grant, "", "list", guard) : undefined;

  const reached = (rel: string): ResolvedLink["status"] | string => {
    if (grant.kind === "file" && rel !== own) return "blocked";
    const r = reach(grant, relOf(rel), "read", guard);
    if (r.ok) return grant.kind === "file" ? (own as string) : r.rel;
    return r.code === "not_found" ? "broken" : "blocked";
  };
  const answer = (
    link: LinkRef,
    at: string | ResolvedLink["status"],
    /** Where a blocked link leads from the grant's place, when it is to a Markdown file. */
    leads?: string,
  ): ResolvedLink => {
    if (at !== "broken" && at !== "blocked") return { ...link, to: at, status: "ok" };
    // Outside what was opened: the page offers macOS's panel there, so a wider grant is the user's own
    // act in the system's window (plan, Reading). A picture beside a file opened alone offers its
    // folder; a link to Markdown, the file; anything else stays as it is.
    const outside: ResolvedLink["outside"] =
      at !== "blocked"
        ? undefined
        : link.embed && IMAGE.test(decoded(link.target))
          ? grant.kind === "file"
            ? { pictures: true }
            : undefined
          : !link.embed && leads !== undefined && MARKDOWN.test(leads)
            ? { link: leads }
            : !link.embed &&
                link.source !== "markdown" &&
                grant.kind === "file" &&
                !ATTACHMENT.test(link.target.trim())
              ? // A wikilink from a file alone: the file it names beside it, by Obsidian's name.
                {
                  link: MARKDOWN.test(link.target.trim())
                    ? link.target.trim()
                    : `${link.target.trim()}.md`,
                }
              : undefined;
    return {
      ...link,
      to: null,
      status: at,
      reason: at === "broken" ? "no such file" : "outside what you opened",
      ...(outside ? { outside } : {}),
    };
  };

  const resolve = (link: LinkRef, from: string): ResolvedLink => {
    if (link.source === "markdown") {
      let t: string;
      try {
        t = decodeUrlPath(link.target).trim();
      } catch {
        return answer(link, "broken");
      }
      if (t === "") return { ...link, to: from, status: "ok" };
      if (t.includes("\\") || t.includes("\0")) return answer(link, "blocked");
      if (t.startsWith("/")) return answer(link, "blocked", posix.normalize(t));
      // As GitHub reads it: relative to the file, `./` or not.
      const joined = posix.normalize(posix.join(dirOf(from), t));
      if (joined === ".." || joined.startsWith("../")) return answer(link, "blocked", joined);
      return answer(link, reached(joined), joined);
    }
    if (grant.kind === "file" || !folderRoot?.ok) {
      // One file alone: a wikilink to itself only.
      const key = LinkResolver.keyOf(link.target);
      return key === LinkResolver.keyOf(own ?? "") && own
        ? answer(link, own)
        : answer(link, "blocked");
    }
    const r = resolverFor(grant, folderRoot.real, o.now ?? Date.now()).resolveTarget(
      link.target,
      from,
      false,
    );
    if (r.status === "ok" && r.to) return answer(link, reached(r.to));
    // A picture or PDF beside the file, named as Obsidian names one: looked for in its folder.
    const beside = posix.normalize(posix.join(dirOf(from), link.target.trim()));
    if (!beside.startsWith("../") && /\.[a-z0-9]{2,5}$/i.test(beside) && !/\.md$/i.test(beside)) {
      const at = reached(beside);
      if (at !== "broken") return answer(link, at);
    }
    return answer(link, r.status === "blocked" ? "blocked" : "broken");
  };

  const env: RenderEnvironment = {
    resolve,
    read: (p) => {
      const r = reach(grant, relOf(p), "read", guard);
      if (!r.ok || r.kind !== "markdown") return undefined;
      try {
        const fd = openReached(r.real);
        try {
          // A cloud file not downloaded yet, or one macOS could not tell about, is not read:
          // reading it would hold the server until it downloads (Codex). Its flags are read by
          // name, so the name must still be the file opened once they are.
          const st = fstatSync(fd);
          const unsure = { asLink: "could not be checked, so it is shown as a link." };
          const state = cloudState(r.real, st, realHome());
          if (state === "away")
            return { asLink: "is not downloaded yet, so it is shown as a link." };
          if (state === "unknown") return unsure;
          let at: Stats;
          try {
            at = lstatSync(r.real);
          } catch {
            return unsure;
          }
          if (at.dev !== st.dev || at.ino !== st.ino) return unsure;
          const bytes = readCapped(fd, MAX_BYTES);
          if (bytes.length > MAX_BYTES)
            return { asLink: "is over 2 MB, so it is shown as a link." };
          return bytes.toString("utf8").replace(/^﻿/, "");
        } finally {
          closeSync(fd);
        }
      } catch {
        return undefined;
      }
    },
    noteHref: (p, anchor) => openedHref(grant.id, p, anchor),
    fileHref: (p) => openedFileHref(grant.id, p),
    // Tags in an opened file search that folder, never the vault.
    tagHref: (t) => `#/opened/${grant.id}?q=${encodeURIComponent(`#${t}`)}`,
    mermaid: "browser",
    // A link never makes a note in the vault from a file outside it.
    newNotes: false,
    editable: true,
    asNote: true,
    codeAndPictures: o.codeAndPictures ?? false,
    emoji: o.emoji ?? false,
  };
  return renderNote(file, text, env);
}
