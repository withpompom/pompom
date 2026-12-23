// A page built from the index is only as current as the index. For a reader who may not see private
// notes, the notes a page shows are checked against the files as they are now, just before the page
// leaves: one whose words changed since it was indexed (by a hash of the file, not its size and time), and is not public as it now stands, is not
// shown. The index is brought up to date for those files and the page built again; anything still
// not current is left out, and a settings change not yet taken in leaves nothing.
import { createHash } from "node:crypto";
import { answerHeld, answerStaleSources } from "../privacy/boundary.ts";
import { classifyNote, readPolicy } from "../privacy/classify.ts";
import type { SearchIndex } from "../search/store.ts";
import type { Vault } from "../vault/vault.ts";

type Audience = "full" | "public";

/** Of these notes, the ones that may not be shown now, by what their files hold now. */
export function unsafe(index: SearchIndex, vault: Vault, paths: string[]): Set<string> {
  const out = new Set<string>();
  const row = index.db.prepare("select hash from notes where path = ?");
  const policy = readPolicy(vault);
  for (const path of new Set(paths)) {
    const was = row.get(path) as { hash: string | null } | undefined;
    let text: string;
    try {
      // Exact: never the words of a file a linked folder leads to, classified by this path.
      text = vault.readExact(path).toString("utf8");
    } catch {
      out.add(path);
      continue;
    }
    // By what the file holds, never size and time: an edit of the same length with its time put
    // back changes neither. Only the rows on the page are read. A saved answer unchanged itself is
    // fresh only while its sources are (docs/answer-privacy-plan.md, section 6): a source changed
    // since it was indexed holds it back, and is named too, so it is read again.
    if (was?.hash && was.hash === createHash("sha256").update(text).digest("hex")) {
      const stale = answerStaleSources(vault, path, index);
      if (stale.length > 0 || answerHeld(vault, path, text, index)) {
        out.add(path);
        for (const s of stale) out.add(s);
      }
      continue;
    }
    try {
      if (classifyNote(path, text, policy) !== "public") out.add(path);
      // Changed, and a saved answer (or one now): held back until the index has read it and its
      // sources as they are (docs/answer-privacy-plan.md, section 4), its stale sources named.
      else if (answerHeld(vault, path, text, index)) {
        out.add(path);
        for (const s of answerStaleSources(vault, path, index)) out.add(s);
      }
    } catch {
      out.add(path);
    }
  }
  return out;
}

/**
 * Of these notes, the ones whose files changed since the index read them, or cannot be read: a note
 * that makes a file public does so by what the index read, links included, so a changed one,
 * public or not, no longer vouches for a file until it is read again (Codex, 16 November 2026: a
 * public note that dropped its link still made a private-only file public).
 */
export function changed(index: SearchIndex, vault: Vault, paths: string[]): Set<string> {
  const out = new Set<string>();
  const row = index.db.prepare("select hash from notes where path = ?");
  for (const path of new Set(paths)) {
    const was = row.get(path) as { hash: string | null } | undefined;
    try {
      // Hashed as the index hashes a note: its text decoded as UTF-8, so a note with a byte that is
      // not UTF-8 is not changed for ever (as boundary.ts; Codex's review of c-restricted-agents).
      const text = vault.readExact(path).toString("utf8");
      const now = createHash("sha256").update(Buffer.from(text)).digest("hex");
      if (!was?.hash || was.hash !== now) out.add(path);
    } catch {
      out.add(path);
    }
  }
  return out;
}

/**
 * `build` the page, and check the notes it shows. `notesOf` names them, `without` takes some out,
 * and `nothing` is the page for a reader who may be shown none. `vouchersOf` names notes the page
 * relies on without showing them (a file's users), which must be unchanged since the index read them.
 */
export function guarded<T>(
  index: SearchIndex,
  vault: Vault,
  audience: Audience,
  build: () => T,
  notesOf: (page: T) => string[],
  without: (page: T, bad: Set<string>) => T,
  nothing: () => T,
  vouchersOf: (page: T) => string[] = () => [],
): T {
  if (audience === "full") return build();
  const policyCurrent = () => index.policyRevision() === readPolicy(vault).revision;
  let page = build();
  const check = (p: T) =>
    new Set([...unsafe(index, vault, notesOf(p)), ...changed(index, vault, vouchersOf(p))]);
  let bad = policyCurrent() ? check(page) : undefined;
  if (bad?.size === 0) return page;
  // Bring the index up to date for what changed, and ask again.
  try {
    index.syncPaths(bad ? [...bad] : []);
  } catch {
    // Left as it was: what is not current is left out below.
  }
  if (!policyCurrent()) return nothing();
  page = build();
  bad = check(page);
  return bad.size === 0 ? page : without(page, bad);
}
