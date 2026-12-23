// A capture folder's files (docs/capture-step2-plan.md parts A and B): written each flushed with a
// manifest last, checked against it, and measured. Kept apart from queue.ts so the checker's worker
// can use them without loading the database.
import { createHash } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, openSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makePrivateDir, writePrivateFile } from "../platform/private.ts";

/** One file a manifest lists. */
export interface Listed {
  name: string;
  sha256: string;
  size: number;
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** The files a folder's manifest lists, or null when it has none that can be trusted. */
export function manifestOf(dir: string): Listed[] | null {
  try {
    const listed = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as Listed[];
    if (!Array.isArray(listed)) return null;
    for (const f of listed)
      if (
        typeof f?.name !== "string" ||
        f.name.includes("/") ||
        f.name.includes("\\") ||
        f.name.startsWith(".") ||
        typeof f.size !== "number" ||
        typeof f.sha256 !== "string"
      )
        return null;
    return listed;
  } catch {
    return null;
  }
}

/** Whether every file a manifest lists is there with its size and hash. */
export function manifestHolds(dir: string): boolean {
  const listed = manifestOf(dir);
  if (!listed) return false;
  try {
    for (const f of listed) {
      const bytes = readFileSync(join(dir, f.name));
      if (bytes.length !== f.size || sha256(bytes) !== f.sha256) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Write a folder's files, then its manifest last, each flushed. */
export function writeWithManifest(dir: string, files: Map<string, Uint8Array>): void {
  makePrivateDir(dir);
  const listed: Listed[] = [];
  for (const [name, bytes] of files) {
    writePrivateFile(join(dir, name), bytes);
    listed.push({ name, sha256: sha256(bytes), size: bytes.length });
  }
  writePrivateFile(join(dir, "manifest.json"), `${JSON.stringify(listed)}\n`);
  flushDir(dir);
}

/** What a folder holds, in bytes, its subfolders included. */
export function folderBytes(dir: string): number {
  let n = 0;
  try {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const st = lstatSync(p);
      n += st.isDirectory() ? folderBytes(p) : st.size;
    }
  } catch {
    // Gone.
  }
  return n;
}

/** Make a rename in a folder durable, where the system allows. */
export function flushDir(dir: string) {
  try {
    const fd = openSync(dir, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Some systems cannot flush a folder.
  }
}
