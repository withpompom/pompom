// A capture's picture for the card and the tray (docs/capture-step3-plan.md, part A item 3): the
// first picture part of the current revision only, PNG, JPEG, GIF or WebP by its bytes, or HEIC by
// its `ftyp` box (turned into JPEG by the computer's own tool); never SVG, never a file whose name
// says picture and whose bytes do not. Over 40 megapixels by its header, nothing is decoded and
// nothing is served. A preview is made by picture copies over the capture's own files, under a
// made-up name whose extension comes from the bytes, then published into the capture's
// `previews/` folder the way the checker publishes its results: under a claim, for the revision
// still current, its bytes counted with the capture's and refused past the limits.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { CommandError } from "../commands/registry.ts";
import { type CopySource, largestNamedSize, PictureCopies } from "../markdown/picture-copies.ts";
import { shapeOf } from "../markdown/picture-shape.ts";
import { makePrivateDir } from "../platform/private.ts";
import { PARTS_FILE } from "./check.ts";
import { isHeic, type Part, pdfPictureFile } from "./check-worker.ts";
import { flushDir } from "./files.ts";
import { clearForAll } from "./lifecycle.ts";
import { kindOf, MOST_PIXELS } from "./picture-bytes.ts";
import { CAPTURE_LIMIT, type CaptureQueue, CONTENT_LIMIT, ID, type Row } from "./queue.ts";

/** The widths a card's picture is made at: a card is never wider than 1440 px at twice the pixels. */
export const CARD_WIDTHS = [480, 960, 1440] as const;
/** The folder in a capture's folder that holds its previews. */
export const PREVIEWS = "previews";

/** The width a preview is made at for one asked for: the smallest at least it, else the largest. */
export function cardWidth(asked: number): number {
  return CARD_WIDTHS.find((w) => w >= asked) ?? 1440;
}

type Kind = "png" | "jpg" | "gif" | "webp" | "heic";
const TYPES: Record<Exclude<Kind, "heic">, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

/** What is served: a file (opened without following a link), or bytes made and not kept. */
export type CapturePictureResult =
  | { file: string; type: string }
  | { bytes: Buffer; type: string }
  /** No room to make a copy now: asked again later. */
  | "busy"
  /** Nothing to show: the card shows the kind's icon. */
  | null;

/** A capture's folder as the row says: in kept/ while it is kept. */
function folderOf(q: CaptureQueue, row: Row): string {
  return row.state === "kept" ? join(q.root, "kept", row.id) : join(q.root, row.id);
}

/** A plain file's bytes, opened without following a link, at most `most`; null otherwise. */
function readPlain(file: string, most: number): Buffer | null {
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    return null;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > most) return null;
    const b = Buffer.alloc(st.size);
    let at = 0;
    while (at < st.size) {
      const n = readSync(fd, b, at, st.size - at, at);
      if (n === 0) break;
      at += n;
    }
    return at === st.size ? b : null;
  } finally {
    closeSync(fd);
  }
}

/** A plain file in the capture's folder (never a link): its size and time. */
function plainStat(file: string): { size: number; mtimeMs: number } | undefined {
  const st = lstatSync(file, { throwIfNoEntry: false });
  return st?.isFile() ? { size: st.size, mtimeMs: st.mtimeMs } : undefined;
}

/** The kind its bytes say, of the kinds a card shows; null for any other. */
export function showableKind(bytes: Buffer): Kind | null {
  return kindOf(bytes) ?? (isHeic(bytes) ? "heic" : null);
}

/**
 * The made-up names picture copies sees, `<id>/<revision>/<part number>.<kind>`, mapped back to
 * the capture's own files: a name the bytes do not back is never handed to sharp or the HEIC tool.
 */
export function captureSource(queueRoot: string): CopySource {
  const fileOf = (path: string): string | undefined => {
    // `<part>@<gen>-<tag>.png` is a PDF part's first page as its check drew it, in that result.
    const m =
      /^([0-9a-z]{16})\/(\d{1,16})\/(\d{1,4})(?:@(\d{1,16}-[0-9a-z]{8}))?\.(png|jpg|gif|webp|heic)$/.exec(
        path,
      );
    if (!m || !ID.test(m[1] as string)) return undefined;
    const id = m[1] as string;
    const result = m[4] ? `result-${m[2]}-${m[4]}` : null;
    for (const dir of [join(queueRoot, id), join(queueRoot, "kept", id)]) {
      const parts = readPlain(join(dir, PARTS_FILE), 1024 * 1024);
      if (!parts) continue;
      try {
        const list = JSON.parse(parts.toString("utf8")) as Part[];
        const p = list[Number(m[3])];
        if (p?.as !== "file" || /[/\\]/.test(p.file) || p.file.startsWith(".")) return undefined;
        return result ? join(dir, result, pdfPictureFile(p.file)) : join(dir, p.file);
      } catch {
        return undefined;
      }
    }
    return undefined;
  };
  return {
    stat: (path) => {
      const f = fileOf(path);
      return f ? plainStat(f) : undefined;
    },
    read: async (path, most) => {
      const f = fileOf(path);
      const b = f ? readPlain(f, Math.min(most, CONTENT_LIMIT)) : null;
      if (!b) throw new Error("Not a capture's picture");
      // The bytes must still say what the name says.
      const kind = showableKind(b);
      if (!kind || !path.endsWith(`.${kind}`)) throw new Error("Not the picture it was");
      return b;
    },
  };
}

/** Picture copies for one queue, in its tmp/ (swept once this process is gone). */
export function capturePictureCopies(queueRoot: string): PictureCopies {
  return new PictureCopies(
    join(queueRoot, "tmp", `pictures-${process.pid}`),
    captureSource(queueRoot),
  );
}

/** Picture work for one capture, one request at a time (keyed by queue and capture). */
const working = new Map<string, Promise<unknown>>();

/**
 * `work` run once the capture's earlier picture work is done: two tabs asking for the same
 * preview never take each other's copy, and the second finds the first's published.
 */
async function oneAtATime<T>(key: string, work: () => Promise<T>): Promise<T> {
  const before = working.get(key) ?? Promise.resolve();
  const mine = before.then(work);
  const tail = mine.catch(() => {});
  working.set(key, tail);
  try {
    return await mine;
  } finally {
    if (working.get(key) === tail) working.delete(key);
  }
}

/** The capture as it must be to show anything of it: there, not going, the revision asked. */
function current(q: CaptureQueue, o: { id: string; revision: number; scoped?: boolean }): Row {
  const row = q.get(o.id);
  if (!row || row.state === "staged" || row.state === "purging" || (o.scoped && !clearForAll(row)))
    throw new CommandError("not_found", "No such capture.");
  // Only the current revision: a covered copy's original is never shown again.
  if (row.revision !== o.revision)
    throw new CommandError("conflict", "That capture has changed. Look again.");
  return row;
}

/**
 * One capture's picture for Pompom's own screens (`capture picture`, and its GET route): for the
 * current revision only, at a card's width. `scoped` is the terminal without the Private grant,
 * which sees only captures clear for all (a picture never is: it is not read).
 */
export async function capturePicture(
  q: CaptureQueue,
  copies: PictureCopies,
  o: { id: string; revision: number; width: number; scoped?: boolean },
): Promise<CapturePictureResult> {
  const row = current(q, o);
  const dir = folderOf(q, row);
  const listed = readPlain(join(dir, PARTS_FILE), 1024 * 1024);
  if (!listed) return null;
  let parts: Part[];
  try {
    parts = JSON.parse(listed.toString("utf8")) as Part[];
  } catch {
    return null;
  }
  // Its first picture part, by its bytes.
  let found:
    | { index: number; file: string; bytes: Buffer; kind: Kind; result?: string }
    | undefined;
  for (const [index, p] of parts.entries()) {
    if (
      p?.as !== "file" ||
      typeof p.file !== "string" ||
      /[/\\]/.test(p.file) ||
      p.file.startsWith(".")
    )
      continue;
    const file = join(dir, p.file);
    const bytes = readPlain(file, CONTENT_LIMIT);
    const kind = bytes ? showableKind(bytes) : null;
    if (bytes && kind) {
      found = { index, file, bytes, kind };
      break;
    }
  }
  // Else a PDF's first page, drawn by its check (capture step 4, part A item 7): PNG by its bytes.
  const result = row.state === "checking" ? null : row.result_dir;
  const tag = result
    ? new RegExp(`^result-${row.revision}-(\\d{1,16}-[0-9a-z]{8})$`).exec(result)
    : null;
  if (!found && result && tag)
    for (const [index, p] of parts.entries()) {
      if (
        p?.as !== "file" ||
        typeof p.file !== "string" ||
        /[/\\]/.test(p.file) ||
        p.file.startsWith(".")
      )
        continue;
      const file = join(dir, result, pdfPictureFile(p.file));
      const bytes = readPlain(file, CONTENT_LIMIT);
      if (bytes && kindOf(bytes) === "png") {
        found = { index, file, bytes, kind: "png", result: tag[1] as string };
        break;
      }
    }
  if (!found) return null;
  // Its size from its header, before anything decodes it. An iPhone picture's every named size
  // counts (a small thumbnail may be named before the picture itself), the largest judged.
  const shape =
    found.kind === "heic"
      ? largestNamedSize(found.bytes)
      : shapeOf(found.bytes.subarray(0, 512 * 1024));
  if (!shape || !shape.width || shape.width * shape.height > MOST_PIXELS) return null;
  const width = cardWidth(o.width);
  // As shown: shapeOf has already applied a JPEG's turning.
  const own = shape.width;
  // Small enough as it is: its own bytes, never an iPhone picture's (always its converted JPEG). A
  // GIF is never made smaller (picture copies keeps its frames as they are), so it is served as
  // it is, as the editor serves one.
  const asItIs = found.kind === "heic" ? null : { file: found.file, type: TYPES[found.kind] };
  if (asItIs && (own <= width * 1.15 || found.kind === "gif")) return asItIs;
  const at = found;
  return oneAtATime(`${q.root}\0${row.id}`, async () => {
    // Read again once its turn comes: an earlier asking may have published (a claim taken), or
    // the capture may have been let go or changed while this one waited.
    const now = current(q, o);
    const name = `${now.revision}-w${width}`;
    // Made before (by an earlier asking too): served from the capture's previews.
    for (const [ext, type] of [
      ["jpg", "image/jpeg"],
      ["webp", "image/webp"],
    ] as const) {
      const file = join(folderOf(q, now), PREVIEWS, `${name}.${ext}`);
      if (plainStat(file)) return { file, type };
    }
    const source = `${now.id}/${now.revision}/${at.index}${at.result ? `@${at.result}` : ""}.${at.kind}`;
    // An iPhone picture's converted copy is made first and goes once this asking is done, so
    // nothing of the capture is left outside its folder (or its count) after it is let go.
    const full = at.kind === "heic" ? await copies.full(source) : null;
    let copy: { file: string; type: string } | null = null;
    try {
      if (at.kind === "heic" && !full) return copies.busy ? "busy" : null;
      copy = full && own <= width * 1.15 ? full : ((await copies.preview(source, width)) ?? full);
      // No copy made (a picture its decoder refuses): nothing shown, never the original.
      if (!copy) return copies.busy ? "busy" : null;
      const made = readPlain(copy.file, CAPTURE_LIMIT);
      if (!made) return null;
      const ext = copy.type === "image/webp" ? "webp" : "jpg";
      // Published into the capture's previews, or, when it cannot be (another holder, no room),
      // served once and not kept: only while the capture is still there at this revision.
      const published = publishPreview(q, now, copy.file, `${name}.${ext}`, made.length);
      if (published) return { file: published, type: copy.type };
      current(q, o);
      return { bytes: made, type: copy.type };
    } finally {
      // Whatever was not published goes (a published copy was moved away).
      if (copy) rmSync(copy.file, { force: true });
      if (full) rmSync(full.file, { force: true });
    }
  });
}

/**
 * A preview put into a capture's `previews/` under a claim taken for the moment: only while
 * nobody else claimed the capture since it was read, for the same revision, its bytes added to the
 * row's in the same transaction, refused past the capture's 60 MB or the queue's limit. The path
 * it was published at, or null.
 */
function publishPreview(
  q: CaptureQueue,
  seen: Row,
  made: string,
  name: string,
  size: number,
): string | null {
  const held = q.claim(seen.id, [seen.state]);
  if (!held) return null;
  try {
    // Another holder took it between: its work may have moved or changed the folder.
    if (held.claim_gen !== seen.claim_gen + 1 || held.revision !== seen.revision) return null;
    const dir = folderOf(q, held);
    const target = join(dir, PREVIEWS, name);
    const tmp = join(q.root, "tmp", `${seen.id}-preview-${process.pid}-${name}`);
    const done = q.fenced(() =>
      q.holding(seen.id, held.claim_gen, seen.revision, (row) => {
        if (row.bytes + size > CAPTURE_LIMIT || q.used() + size > q.limit) return false;
        makePrivateDir(join(dir, PREVIEWS));
        renameSync(made, tmp);
        renameSync(tmp, target);
        flushDir(join(dir, PREVIEWS));
        q.db.prepare("update captures set bytes = bytes + ? where id = ?").run(size, seen.id);
        return true;
      }),
    );
    return done === true ? target : null;
  } catch {
    return null;
  } finally {
    q.release(seen.id, held.claim_gen);
  }
}
