// Converted bytes live on disk until the source closes; only names and sizes stay in memory.
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export class Spool {
  // Resolved, since the temporary folder is reached through a link on a Mac (/var is /private/var).
  readonly root = realpathSync(mkdtempSync(join(tmpdir(), "pompom-import-")));
  readonly files = new Map<string, { path: string; size: number }>();
  #next = 0;

  get size() {
    return this.files.size;
  }

  set(key: string, bytes: Buffer) {
    const path = this.files.get(key)?.path ?? join(this.root, String(this.#next++));
    writeFileSync(path, bytes, { mode: 0o600 });
    this.files.set(key, { path, size: bytes.length });
    return this;
  }

  get(key: string): Buffer | undefined {
    const file = this.files.get(key);
    return file && readFileSync(file.path);
  }

  has(key: string) {
    return this.files.has(key);
  }

  delete(key: string) {
    const file = this.files.get(key);
    if (file) rmSync(file.path, { force: true });
    return this.files.delete(key);
  }

  *[Symbol.iterator](): IterableIterator<[string, Buffer]> {
    for (const key of this.files.keys()) yield [key, this.get(key) as Buffer];
  }

  close() {
    rmSync(this.root, { recursive: true, force: true });
    this.files.clear();
  }
}

export interface Texts extends Iterable<[string, string]> {
  get: (key: string) => string | undefined;
  set: (key: string, text: string) => unknown;
  delete: (key: string) => boolean;
}

export class SpoolTexts implements Texts {
  readonly spool: Spool;
  constructor(spool: Spool) {
    this.spool = spool;
  }
  get(key: string) {
    return this.spool.get(key)?.toString("utf8");
  }
  set(key: string, text: string) {
    this.spool.set(key, Buffer.from(text));
  }
  delete(key: string) {
    return this.spool.delete(key);
  }
  *[Symbol.iterator](): IterableIterator<[string, string]> {
    for (const [key, bytes] of this.spool) yield [key, bytes.toString("utf8")];
  }
}
