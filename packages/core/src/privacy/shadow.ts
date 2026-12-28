// Links as a restricted reader sees them. The index resolves every link among all notes, so a
// hidden note can take a link that, without it, would reach a note the reader may see: a private
// "Target" beside a public one, say. For such a reader, links whose global target is hidden are
// resolved again among the visible files alone, so the answer is what it would be if the hidden
// notes did not exist. Only those links are redone, so the cost follows the hidden notes, not the
// vault.
import type { LinkRef } from "../markdown/parse.ts";
import type { SearchIndex } from "../search/store.ts";

/**
 * Whether a note or file may be shown to a reader that sees public notes only. With `words`, for the
 * words a note's links are written with, which are the note's own: a file counts by the notes that
 * show it, a PDF or picture too (`staysHere`, search/file-type.ts).
 */
export function publicOnly(
  index: Pick<SearchIndex, "privacyOf" | "attachmentLeaving"> &
    Partial<Pick<SearchIndex, "attachmentPrivacy">>,
  o: { words?: boolean } = {},
): (path: string) => boolean {
  return (path) => {
    if (/\.md$/i.test(path)) return index.privacyOf(path) === "public";
    return (o.words ? index.attachmentPrivacy?.(path) : index.attachmentLeaving(path)) === "public";
  };
}

export interface ScopedLink {
  src: string;
  srcId: number;
  raw: string;
  line: number;
  embed: boolean;
  /** The heading or block it points at (`^id` for a block), when it names one. */
  anchor?: string;
  source: string;
  /**
   * The link's place in the index (its rowid): links on one line keep their order in the source,
   * so rows shadowed and rows not sort the same way whether or not a hidden namesake exists.
   */
  order: number;
  /** Where it reaches among visible files, or null. */
  dest: string | null;
  status: "ok" | "broken" | "blocked";
  reason?: string;
}

interface Row {
  src_id: number;
  src: string;
  raw: string;
  target: string;
  anchor: string | null;
  display: string | null;
  embed: number;
  source: string;
  line: number;
  k: number;
}

/**
 * Links from visible notes whose global target is a hidden note, resolved again among visible
 * files. Each comes back with where it now reaches, which may be another note, or nothing. (A link to
 * a hidden attachment is left out where the link is shown, by the attachment's own privacy.)
 */
export function shadowedLinks(index: SearchIndex): readonly ScopedLink[] {
  // Kept until the index changes: any write, by this connection or another, moves the key. Worked
  // out anew, it took 0.7 s at 100,000 notes, and every search without the Private grant asked
  // for it (the 100,000-note probe, 1 November 2026).
  const key = indexState(index);
  const kept = shadows.get(index);
  if (kept && kept.key === key && kept.policy === index.policyRevision()) return kept.value;
  const value = shadowedNow(index);
  shadows.set(index, { key, policy: index.policyRevision(), value });
  return value;
}

/**
 * The index as it stands: SQLite's count of commits by other connections, this one's changes, and
 * the resolver's names, refreshed in memory (Codex review, 1 November 2026).
 */
function indexState(index: SearchIndex): string {
  const other = index.db.pragma("data_version", { simple: true }) as number;
  const own = (index.db.prepare("select total_changes() n").get() as { n: number }).n;
  // The resolver's names live in memory and move on without a write (refreshNames).
  return `${other}:${own}:${index.namesGeneration()}`;
}

const shadows = new WeakMap<
  SearchIndex,
  { key: string; policy: string | undefined; value: readonly ScopedLink[] }
>();

function shadowedNow(index: SearchIndex): readonly ScopedLink[] {
  const visible = publicOnly(index);
  const rows = index.db
    .prepare(
      `select s.id src_id, s.path src, l.raw, l.target, l.anchor, l.display, l.embed, l.source, l.line, l.rowid k
       from links l join notes s on s.id = l.src
       where s.private = 0 and s.path not in (select path from failed union select path from held) and l.dest is not null
         and (l.dest in (select path from notes where private != 0)
              or l.dest in (select path from failed union select path from held))
       order by s.path, l.line, l.rowid`,
    )
    .all() as Row[];
  const resolver = index.resolver();
  const names = index.publicNames();
  const out: ScopedLink[] = [];
  for (const r of rows) {
    const link: LinkRef = {
      raw: r.raw,
      target: r.target,
      ...(r.anchor ? { anchor: r.anchor } : {}),
      ...(r.display ? { display: r.display } : {}),
      embed: r.embed === 1,
      source: r.source as LinkRef["source"],
      line: r.line,
    };
    const res = resolver.resolve(link, r.src, visible, names);
    out.push({
      src: r.src,
      srcId: r.src_id,
      raw: r.raw,
      line: r.line,
      embed: r.embed === 1,
      ...(r.anchor ? { anchor: r.anchor } : {}),
      source: r.source,
      order: r.k,
      dest: res.to,
      status: res.status,
      ...(res.reason ? { reason: res.reason } : {}),
    });
  }
  return out;
}
