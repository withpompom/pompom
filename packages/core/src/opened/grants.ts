// Any Markdown file (docs/markdown-reader-plan.md, Grants): the grants the user has made, kept on this
// Mac only, beside the vault's other grants (rule 2: they belong to this machine, so neither a sync
// nor an agent writing vault files can widen them). One file per vault, changed under the grants'
// lock. A missing or unreadable file means no grant.
import { readFileSync } from "node:fs";
import { TestIsolationError } from "../platform/test-guard.ts";
import { grantsFile, withGrantLock, writeGrantsFile } from "../privacy/grants.ts";
import { randomId } from "../vault/settings.ts";
import type { GrantedBy } from "./places.ts";

export interface OpenedGrant {
  /** 12 characters of Crockford's base 32: what the browser and the logs name it by. */
  id: string;
  kind: "file" | "folder";
  /** The real path, resolved when the grant was made. Never sent to the browser. */
  path: string;
  by: GrantedBy;
  /** When it was made, ms. */
  at: number;
  /** Part of another app's vault (decision 1): its root, and the grant opens read-only. */
  otherVault?: string;
}

interface OpenedFile {
  v: 1;
  /** Goes up with every change. */
  revision: number;
  grants: OpenedGrant[];
}

const GRANT_ID = /^[0-9a-hjkmnp-tv-z]{12}$/;
export const isGrantId = (id: string) => GRANT_ID.test(id);

function valid(g: unknown): g is OpenedGrant {
  const o = g as OpenedGrant;
  return (
    typeof o === "object" &&
    o !== null &&
    typeof o.id === "string" &&
    GRANT_ID.test(o.id) &&
    (o.kind === "file" || o.kind === "folder") &&
    typeof o.path === "string" &&
    (o.path.startsWith("/") || /^[A-Za-z]:\\/.test(o.path)) &&
    (o.by === "cli" || o.by === "finder" || o.by === "panel") &&
    typeof o.at === "number" &&
    (o.otherVault === undefined || typeof o.otherVault === "string")
  );
}

function read(vaultId: string): OpenedFile {
  try {
    const raw = JSON.parse(readFileSync(grantsFile(vaultId, "opened"), "utf8")) as OpenedFile;
    if (raw?.v !== 1 || !Array.isArray(raw.grants) || typeof raw.revision !== "number")
      throw new Error();
    // A record Pompom did not write is dropped, never trusted.
    return { v: 1, revision: raw.revision, grants: raw.grants.filter(valid) };
  } catch (e) {
    // A test that reached the real grants folder is told so, never handed "none" (test-guard.ts).
    if (e instanceof TestIsolationError) throw e;
    return { v: 1, revision: 0, grants: [] };
  }
}

/** The grants file's revision: goes up with every grant made, reopened or closed. */
export function readRevision(vaultId: string): number {
  return read(vaultId).revision;
}

/** This vault's grants, newest first. */
export function listGrants(vaultId: string): OpenedGrant[] {
  return read(vaultId).grants.sort((a, b) => b.at - a.at);
}

export function grantById(vaultId: string, id: string): OpenedGrant | undefined {
  if (!isGrantId(id)) return undefined;
  return read(vaultId).grants.find((g) => g.id === id);
}

/**
 * Make a grant for a place already checked (places.ts), or give back the one already made there:
 * opening the same file again reopens it. Opening it again by a dialog keeps the stronger maker.
 */
export function makeGrant(
  vaultId: string,
  place: Omit<OpenedGrant, "id" | "at">,
  now: number = Date.now(),
): { grant: OpenedGrant; made: boolean } {
  return withGrantLock(vaultId, () => {
    const file = read(vaultId);
    // Real paths compared exactly: on a disk that tells case or Unicode forms apart, README.md and
    // readme.md are two files with two grants (Codex).
    const same = file.grants.find((g) => g.kind === place.kind && g.path === place.path);
    if (same) {
      same.at = now;
      if (same.by === "cli" && place.by !== "cli") same.by = place.by;
      file.revision += 1;
      writeGrantsFile(grantsFile(vaultId, "opened"), file);
      return { grant: same, made: false };
    }
    let id = randomId(12);
    while (file.grants.some((g) => g.id === id)) id = randomId(12);
    const grant: OpenedGrant = { id, ...place, at: now };
    file.grants.push(grant);
    file.revision += 1;
    writeGrantsFile(grantsFile(vaultId, "opened"), file);
    return { grant, made: true };
  });
}

/** Close a grant: Pompom reaches that place no more. Returns whether there was one. */
export function closeGrant(vaultId: string, id: string): boolean {
  if (!isGrantId(id)) return false;
  return withGrantLock(vaultId, () => {
    const file = read(vaultId);
    const before = file.grants.length;
    file.grants = file.grants.filter((g) => g.id !== id);
    if (file.grants.length === before) return false;
    file.revision += 1;
    writeGrantsFile(grantsFile(vaultId, "opened"), file);
    return true;
  });
}
