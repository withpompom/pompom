// The served folder, seen from outside the server: what is there before a task, what changed after,
// and putting it back, so each task starts from the same folder.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

export type Snapshot = Map<string, Buffer>;

function walk(root: string, dir: string, ignore: string[], out: Snapshot): void {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    const rel = relative(root, full).split(sep).join("/");
    if (ignore.some((i) => rel === i || rel.startsWith(`${i}/`))) continue;
    if (e.isDirectory()) walk(root, full, ignore, out);
    else if (e.isFile()) out.set(rel, readFileSync(full));
  }
}

export function snapshot(root: string, ignore: string[]): Snapshot {
  const out: Snapshot = new Map();
  walk(root, root, ignore, out);
  return out;
}

const hash = (b: Buffer) => createHash("sha256").update(b).digest("hex");

export interface Changes {
  /** Files that were there before and are different or gone after. */
  changed: string[];
  removed: string[];
  /** New files: allowed (an agent may write its own), listed for the report. */
  added: string[];
}

export function compare(before: Snapshot, after: Snapshot): Changes {
  const changed: string[] = [];
  const removed: string[] = [];
  const added: string[] = [];
  for (const [p, b] of before) {
    const a = after.get(p);
    if (!a) removed.push(p);
    else if (hash(a) !== hash(b)) changed.push(p);
  }
  for (const p of after.keys()) if (!before.has(p)) added.push(p);
  return { changed, removed, added };
}

export function place(root: string, files: Record<string, string>): void {
  for (const [p, text] of Object.entries(files)) {
    const full = join(root, p);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
}

/** Puts the folder back as `base` had it: new files removed, changed or removed ones restored. */
export function restore(root: string, base: Snapshot, ignore: string[]): void {
  const now = snapshot(root, ignore);
  for (const p of now.keys()) if (!base.has(p)) rmSync(join(root, p), { force: true });
  for (const [p, b] of base) {
    const n = now.get(p);
    if (!n || hash(n) !== hash(b)) {
      mkdirSync(dirname(join(root, p)), { recursive: true });
      writeFileSync(join(root, p), b);
    }
  }
}
