// Any Markdown file (docs/markdown-reader-plan.md, Reading): a picture or PDF an opened file shows,
// for the server to stream to Pompom's page through the same per-file key and content policy as
// vault attachments. Only pictures and PDFs inside a grant, judged again as every use of a grant is,
// opened by its one name inside its very folder (openIn), without following a link.
import { closeSync, fstatSync } from "node:fs";
import { extname } from "node:path";
import { grantById, isGrantId } from "./grants.ts";
import { type OwnPlaces, placeFor } from "./places.ts";
import { openReached, ReachMoved, reach } from "./reach.ts";

/** At most this large: a picture is shown, not a disk read through the server. */
export const MAX_SERVED = 50 * 1024 * 1024;

export type Served =
  | { ok: true; fd: number; size: number; ext: string }
  | { ok: false; status: 400 | 403 | 404 };

/** The address's key path: never a vault path, which never starts with "/". */
export const openedKeyPath = (grantId: string, rel: string) => `/opened/${grantId}/${rel}`;

/**
 * Open the picture or PDF `rel` in grant `grantId` for the page. The caller streams from `fd` and
 * closes it. Fails with the status to answer; never says where anything is.
 */
export function openOpenedFile(
  vaultId: string,
  own: OwnPlaces,
  grantId: string,
  rel: string,
): Served {
  if (!isGrantId(grantId) || rel === "") return { ok: false, status: 400 };
  const grant = grantById(vaultId, grantId);
  if (!grant) return { ok: false, status: 404 };
  // Judged again as if made now: the grants file is in a folder any program running as the user writes.
  if (!placeFor(grant.path, grant.kind, own, grant.by).ok) return { ok: false, status: 403 };
  if (grant.kind !== "folder") return { ok: false, status: 404 };
  const r = reach(grant, rel, "read", { own, terminal: false });
  if (!r.ok) return { ok: false, status: r.code === "not_found" ? 404 : 403 };
  if (r.kind !== "picture" && r.kind !== "pdf") return { ok: false, status: 403 };
  // Opened by its one name inside its folder, with the process in that very folder, so a parent
  // swapped for a link and back between the check and the open cannot lead outside (Codex).
  let fd: number | undefined;
  try {
    fd = openReached(r.real);
    const st = fstatSync(fd);
    if (st.size > MAX_SERVED) {
      closeSync(fd);
      return { ok: false, status: 403 };
    }
    return { ok: true, fd, size: st.size, ext: extname(r.real).toLowerCase() };
  } catch (e) {
    if (fd !== undefined) closeSync(fd);
    return { ok: false, status: e instanceof ReachMoved ? 403 : 404 };
  }
}
