// The embedding model's files on this computer (docs/related-notes-plan.md, section 4): one fixed
// address on withpompom.com, each file's exact size and hash written here, downloaded only when
// asked, into the machine's own folder (two vaults share one copy; deleting a cache keeps it).
// One lock for everything that changes the folder; each download writes to a partial file kept
// between tries and continued where it ended (download.ts); a file is moved into place only once its
// hash matches; and each time the model is loaded its bytes are hashed again, the same copy then
// handed to the runner. Which model is data (`ModelRecord`): Related notes' e5-small, and search by
// meaning's bge-m3 (docs/search-by-meaning-plan.md, sections 4 and 6).
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { machineDir } from "../commands/config.ts";
import { FetchFailed, guardedGet } from "../update/stage.ts";
import {
  deadlineFor,
  fileMatches,
  partialSize,
  Restart,
  receivePartial,
  stoppedWhy,
  withdraws,
} from "./download.ts";
import { LockHeld, takeLock } from "./lock.ts";

/**
 * A model described by data, not by constants (docs/search-by-meaning-plan.md, section 6): its
 * files, the length of its vectors, how a text's numbers are pooled, the prefix put before a text,
 * and the most tokens it reads at once. Its cut-offs join it with step 4. Search reads the vector
 * length from it; a generation of vectors is bound to the whole record (`recordId`), so a changed
 * file, pooling or prefix is a new generation and never mixed with the old.
 */
export interface ModelRecord {
  /** Its folder in the machine's own `models/` and its address under withpompom.com/models/. */
  name: string;
  /** What it is for, in the words its damaged file is named by. */
  purpose: string;
  /** Each file's exact size and SHA-256. */
  files: Record<string, { size: number; sha256: string }>;
  dim: number;
  /** "mean": the average over the tokens; "cls": the first token's numbers. */
  pooling: "mean" | "cls";
  /** Put before every text the model reads. */
  prefix: string;
  /** No text is read past this many tokens. */
  maxTokens: number;
  /**
   * The bar's cut-off for Close in meaning, by the search's language: the score below which a note
   * is not shown, set where 8 in 10 searches the notes do not answer show nothing (step 1, 212
   * such searches a language; card 7). Not part of `recordId`: a new cut-off reads nothing again.
   */
  closeIn?: { han: number; other: number };
  /**
   * Filing by meaning's cut-off and margin for each direction, the passage's language into the
   * note's (`en>zh`: an English passage into a Chinese note; docs/filing-meaning-plan.md, sections
   * 2.4 and 4, decision 3), set on the bench; a direction not here stays off, so no Maybe is offered
   * in it. Not part of `recordId`: a new cut-off reads nothing again, and its version is kept with
   * each verdict so a new one works them out again.
   */
  filing?: {
    version: string;
    directions?: Partial<
      Record<
        "en>en" | "en>zh" | "zh>en" | "zh>zh" | "mixed>en" | "mixed>zh",
        { cutoff: number; margin: number }
      >
    >;
  };
}

/** multilingual-e5-small (Microsoft, MIT), 8 bits, from the Xenova conversion, checked 25 October 2026. */
export const E5_SMALL: ModelRecord = {
  name: "e5-small-q8",
  purpose: "related notes",
  files: {
    "model_int8.onnx": {
      size: 118_054_593,
      sha256: "4d24e2bc01a447951524466ef533e52944bf48509e6552810bcee1a2711cb02c",
    },
    "tokenizer.json": {
      size: 17_082_730,
      sha256: "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39",
    },
    "tokenizer_config.json": {
      size: 443,
      sha256: "a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b",
    },
  },
  dim: 384,
  pooling: "mean",
  prefix: "query: ",
  maxTokens: 512,
};

/**
 * bge-m3 (BAAI, MIT), 8 bits, from the Xenova conversion (Hugging Face `Xenova/bge-m3`, `onnx/`),
 * checked 10 November 2026: the files step 1 measured (docs/search-by-meaning-plan.md, section 2).
 * Its vector is the first token's, scaled to length 1, with no prefix.
 */
export const BGE_M3: ModelRecord = {
  name: "bge-m3-q8",
  purpose: "search by meaning",
  files: {
    "model_int8.onnx": {
      size: 568_456_694,
      sha256: "a206e10e995aa2a833924bcd725ba5dd6c3425cd34bac3cf2b5677cd2a1c51d6",
    },
    "tokenizer.json": {
      size: 17_082_821,
      sha256: "6710678b12670bc442b99edc952c4d996ae309a7020c1fa0096dd245c2faf790",
    },
    "tokenizer_config.json": {
      size: 1_173,
      sha256: "7e4c1cc848840aeccdd763458c18dd525eb0f795c992e00ebe9c28554e7db2d4",
    },
  },
  dim: 1024,
  pooling: "cls",
  prefix: "",
  maxTokens: 512,
  // Chinese searches for English notes, and English searches for Chinese notes (step1-cutoff).
  closeIn: { han: 0.592, other: 0.5874 },
  // The bench's fourth run (3,000 passages, plan section 8): English into English passed the bar on
  // the held-out half of the fixture vault and held with the same cut-off in a vault of 30 notes.
  // Every direction on (24 November 2026, through Desk: "Turn on Chinese and mixed in alpha.30
  // too", for friends' early feedback; plan section 8, "Every direction on"): the others with the
  // fourth run's own cut-offs on the tuning half (Stream C). Version 2: verdicts kept at 1 are
  // judged again.
  filing: {
    version: "2",
    directions: {
      "en>en": { cutoff: 0.7, margin: 0.03 },
      "en>zh": { cutoff: 0.69, margin: 0.01 },
      "zh>en": { cutoff: 0.69, margin: 0.02 },
      "zh>zh": { cutoff: 0.7, margin: 0.055 },
      "mixed>en": { cutoff: 0.7, margin: 0.02 },
      "mixed>zh": { cutoff: 0.72, margin: 0.025 },
    },
  },
};

/** The whole record in one name: a change to any of it is another model. */
export function recordId(r: ModelRecord): string {
  const files = Object.keys(r.files)
    .sort()
    .map((n) => [n, r.files[n]?.size, r.files[n]?.sha256]);
  const body = JSON.stringify([r.name, files, r.dim, r.pooling, r.prefix, r.maxTokens]);
  return `${r.name}/${createHash("sha256").update(body).digest("hex").slice(0, 16)}`;
}

export const recordBytes = (r: ModelRecord) =>
  Object.values(r.files).reduce((a, f) => a + f.size, 0);

/** Its size as the user is told it: 135 MB, 585 MB. */
export const recordMB = (r: ModelRecord) => Math.floor(recordBytes(r) / 1_000_000);

const SITE = "https://withpompom.com/models/";
const HOSTS = ["withpompom.com"] as const;
const baseOf = (r: ModelRecord) => `${SITE}${r.name}/`;

/** Each file's fixed address: its name under its own hash, so a changed file is a new address. */
export const modelUrlOf = (r: ModelRecord, name: string) =>
  `${baseOf(r)}${(r.files[name] as { sha256: string }).sha256.slice(0, 16)}/${name}`;

/** The machine's own folder for a model. */
export const modelDirOf = (r: ModelRecord, root = machineDir()) => join(root, "models", r.name);

// Related notes' model, by the names it has always had.
export const MODEL_NAME = E5_SMALL.name;
export const MODEL_FILES = E5_SMALL.files;
export const MODEL_BYTES = recordBytes(E5_SMALL);
export const modelUrl = (name: string) => modelUrlOf(E5_SMALL, name);
export const modelDir = (root = machineDir()) => modelDirOf(E5_SMALL, root);

/**
 * Switching the piece on yourself asks for the model, so the server fetches it at its next start
 * (decision 2), once: this record says it has been asked for since the piece was last switched on,
 * so a failed or stopped download is not tried again behind the user's back, and switching the
 * piece on again (`pompom features on related-notes`) clears it (Codex: the folder's existence
 * stood for this, and did not).
 */
const askedFile = (root: string) => join(root, "models", "related-asked");
export const fetchAsked = (root = machineDir()) => existsSync(askedFile(root));
export function markFetchAsked(root = machineDir()) {
  try {
    mkdirSync(join(root, "models"), { recursive: true, mode: 0o700 });
    writeFileSync(askedFile(root), new Date().toISOString(), { mode: 0o600 });
  } catch {
    // Not kept: at worst it is asked for again at the next start.
  }
}
export function clearFetchAsked(root = machineDir()) {
  rmSync(askedFile(root), { force: true });
}

/**
 * The user said yes to a model (at the install, or Get it), and the yes is kept until the file is
 * here (docs/search-by-meaning-plan.md, section 4): the opposite of `related-asked`, which means "do
 * not fetch again". It names the exact model, so a later version cannot read an old yes as a yes to
 * a different file. Removed when the files are here with their hashes checked (`getModelFiles`), or
 * when the user presses Stop; a shutdown, a failed download or an update leaves it.
 */
const wantedFile = (r: ModelRecord, models: string) => join(models, `${r.name}.wanted`);
export function markWanted(r: ModelRecord, root = machineDir()) {
  const models = join(root, "models");
  mkdirSync(models, { recursive: true, mode: 0o700 });
  // Written whole and moved into place, so a crash never leaves a yes half written (rule 6).
  const tmp = `${wantedFile(r, models)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ model: recordId(r), at: new Date().toISOString() })}\n`, {
    mode: 0o600,
  });
  renameSync(tmp, wantedFile(r, models));
  clearDeclined(r, root);
}
/** Whether this very model is wanted: a yes to another record is no yes to this one. */
export function isWanted(r: ModelRecord, root = machineDir()): boolean {
  try {
    const w = JSON.parse(readFileSync(wantedFile(r, join(root, "models")), "utf8")) as {
      model?: unknown;
    };
    return w.model === recordId(r);
  } catch {
    return false;
  }
}
export function clearWanted(r: ModelRecord, root = machineDir()) {
  rmSync(wantedFile(r, join(root, "models")), { force: true });
}

/**
 * The user said no to a model, at the install or with Not now (docs/search-by-meaning-plan.md,
 * section 3): kept with its moment, so the install asks only once and the offer comes back at most
 * once a week. Any record of this name is a no, whichever model it named: the no was to the offer,
 * not to one file. A yes removes it.
 */
const declinedFile = (r: ModelRecord, models: string) => join(models, `${r.name}.declined`);
export function markDeclined(r: ModelRecord, root = machineDir(), at = new Date()) {
  const models = join(root, "models");
  mkdirSync(models, { recursive: true, mode: 0o700 });
  const tmp = `${declinedFile(r, models)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ model: recordId(r), at: at.toISOString() })}\n`, {
    mode: 0o600,
  });
  renameSync(tmp, declinedFile(r, models));
}
/** When the user last said no, or undefined if never. */
export function declinedAt(r: ModelRecord, root = machineDir()): Date | undefined {
  try {
    const d = JSON.parse(readFileSync(declinedFile(r, join(root, "models")), "utf8")) as {
      at?: unknown;
    };
    const at = typeof d.at === "string" ? new Date(d.at) : undefined;
    // A record that cannot be read is still a no, as if said just now: never asked again at once.
    return at && Number.isFinite(at.getTime()) ? at : new Date();
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? undefined : new Date();
  }
}
export function clearDeclined(r: ModelRecord, root = machineDir()) {
  rmSync(declinedFile(r, join(root, "models")), { force: true });
}

/**
 * The model a use has accepted (docs/search-by-meaning-plan.md, section 6): written once that model
 * has read the whole vault, in the machine's folder, so deleting the cache never loses which model
 * the user's notes were read with. A later version that changes the model reads it to know the
 * old one keeps answering until the new one has read everything. Only the record is built in 0.1.
 */
const acceptedFile = (use: "search", models: string) => join(models, `${use}-accepted.json`);
export function markAccepted(use: "search", r: ModelRecord, root = machineDir()) {
  const models = join(root, "models");
  mkdirSync(models, { recursive: true, mode: 0o700 });
  const file = acceptedFile(use, models);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ model: recordId(r), at: new Date().toISOString() })}\n`, {
    mode: 0o600,
  });
  renameSync(tmp, file);
}
/** The accepted model's whole record name (`recordId`), or null when none has read a vault yet. */
export function acceptedModel(use: "search", root = machineDir()): string | null {
  try {
    const a = JSON.parse(readFileSync(acceptedFile(use, join(root, "models")), "utf8")) as {
      model?: unknown;
    };
    return typeof a.model === "string" ? a.model : null;
  } catch {
    return null;
  }
}

export type ModelState =
  | { state: "here" }
  | { state: "missing" }
  | { state: "getting"; got: number; total: number; byThis: boolean };

const progressFile = (dir: string) => join(dir, "download.json");

/** Whether the files are here (by size: the hash is checked when they are loaded), or coming. */
export function modelStateOf(r: ModelRecord, dir: string, byThis = false): ModelState {
  try {
    const p = JSON.parse(readFileSync(progressFile(dir), "utf8")) as { got: number; pid: number };
    if (typeof p.got === "number" && isAlive(p.pid))
      return { state: "getting", got: p.got, total: recordBytes(r), byThis };
  } catch {
    // No download under way.
  }
  // By size only, never by reading the whole model: the hash is checked when the files are loaded.
  const here = Object.entries(r.files).every(([name, f]) => {
    try {
      return statSync(join(dir, name)).size === f.size;
    } catch {
      return false;
    }
  });
  return { state: here ? "here" : "missing" };
}
export const modelState = (dir = modelDir(), byThis = false) => modelStateOf(E5_SMALL, dir, byThis);

const isAlive = (pid: unknown) => {
  if (typeof pid !== "number") return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

export class ModelDamaged extends Error {
  constructor(r: ModelRecord = E5_SMALL) {
    super(`The file for ${r.purpose} is damaged. Get it again (${recordMB(r)} MB).`);
  }
}

/** A model's files as read: the bytes the runner takes, and its tokenizer. */
export interface LoadedModel {
  model: Uint8Array;
  tokenizer: unknown;
  tokenizerConfig: unknown;
}

/**
 * The model's files, each read once and hashed: the same bytes go to the runner, which lets go of
 * them once it has loaded (`loadEmbedder`), so 585 MB is not held twice for the worker's life.
 */
export function loadModelFilesOf(r: ModelRecord, dir: string): LoadedModel {
  const read = (name: string) => {
    let bytes: Buffer;
    try {
      bytes = readFileSync(join(dir, name));
    } catch {
      throw new ModelDamaged(r);
    }
    const f = r.files[name] as { size: number; sha256: string };
    if (bytes.length !== f.size || createHash("sha256").update(bytes).digest("hex") !== f.sha256)
      throw new ModelDamaged(r);
    return bytes;
  };
  return {
    model: read("model_int8.onnx"),
    tokenizer: JSON.parse(read("tokenizer.json").toString("utf8")),
    tokenizerConfig: JSON.parse(read("tokenizer_config.json").toString("utf8")),
  };
}
export const loadModelFiles = (dir = modelDir()) => loadModelFilesOf(E5_SMALL, dir);

/** How the response for one file is fetched: from `from` on when a partial is here. */
export type ModelRequest = (
  url: string,
  signal: AbortSignal,
  from?: number,
) => ReturnType<typeof guardedGet>;

export interface GetOptions {
  dir?: string;
  signal?: AbortSignal;
  onProgress?: (got: number, total: number) => void;
  /** Tests only: how one file's response is fetched; by default the guarded fetch. */
  request?: ModelRequest;
  /** From a folder on this computer instead (the terminal's `--from`), checked the same way. */
  from?: string;
  /** Tests only: other files than the model's, and how long a reply's headers may take. */
  files?: ModelRecord["files"];
  headersMs?: number;
  /** Tests only: the first try's deadline, in place of the one scaled to what is left. */
  deadline?: number;
}

/** The answer's headers must come within this, or the try is "no connection". */
const HEADERS_MS = 60_000;

/**
 * Get a model's files, or say in fixed words why not: "no connection", "the server refused",
 * "the file did not match", "not enough space on this computer", "stopped", or that another
 * Pompom is already getting it. Files already here and whole are kept, and so is a partial file
 * after a failed connection: the next try asks only for the rest. Once every file is here and
 * matches, a yes to this model is let go (`clearWanted`).
 */
export async function getModelFiles(r: ModelRecord, o: GetOptions = {}): Promise<void> {
  const dir = o.dir ?? modelDirOf(r);
  const release = lockFolder(dir);
  try {
    // Holding the lock, an older version's temporary file is one whose owner has gone. The kept
    // partials (`.partial`) are this version's and stay.
    for (const f of readdirSync(dir))
      if (f.endsWith(".part")) rmSync(join(dir, f), { force: true });
    const files = o.files ?? r.files;
    const total = Object.values(files).reduce((a, f) => a + f.size, 0);
    const wanted: [string, { size: number; sha256: string }][] = [];
    for (const [name, f] of Object.entries(files)) {
      if (await fileMatches(join(dir, name), f)) continue;
      // A partial already whole (a crash between its last byte and its move) is moved now, before
      // the space is counted, so it never asks for room for a second copy (Codex).
      const part = join(dir, `${name}.partial`);
      if (partialSize(part) >= f.size) {
        if (await fileMatches(part, f)) {
          renameSync(part, join(dir, name));
          continue;
        }
        rmSync(part, { force: true });
      }
      wanted.push([name, f]);
    }
    const need = wanted.reduce((a, [name, f]) => a + f.size - kept(dir, name, f.size), 0);
    if (wanted.length === 0) {
      letGoOfYes(r, dir, o);
      return;
    }
    if (!o.from && freeBytes(dir) < need * 1.1)
      throw new FetchFailed("not enough space on this computer");
    let before = total - wanted.reduce((a, [, f]) => a + f.size, 0);
    const say = (got: number) => {
      // The progress file is only for another Pompom to show: a failure to write it is not a
      // failure to download (Codex: an ENOSPC here escaped the stream's callback).
      try {
        writeFileSync(progressFile(dir), JSON.stringify({ pid: process.pid, got }), {
          mode: 0o600,
        });
      } catch {
        // Not shown elsewhere this time.
      }
      o.onProgress?.(got, total);
    };
    say(before);
    for (const [name, f] of wanted) {
      const part = join(dir, `${name}.partial`);
      if (o.from) {
        const bytes = readFileSync(join(o.from, name));
        if (
          bytes.length !== f.size ||
          createHash("sha256").update(bytes).digest("hex") !== f.sha256
        )
          throw new FetchFailed("the file did not match");
        writeFileSync(part, bytes, { mode: 0o600 });
      } else {
        // A deadline for each file that scales with what is left of it, fresh for each try, so a
        // slow line still finishes, a trickle does not run for ever, and a long first file does
        // not use up the next one's time (Codex).
        const deadline = o.deadline ?? deadlineFor(f.size - kept(dir, name, f.size));
        await fetchOne(o, r, name, f, part, deadline, (n) => say(before + n));
      }
      renameSync(part, join(dir, name));
      before += f.size;
      say(before);
    }
    letGoOfYes(r, dir, o);
  } finally {
    // The lock is let go whatever the tidying meets (Codex).
    try {
      rmSync(progressFile(dir), { force: true });
    } finally {
      release();
    }
  }
}
export const getModel = (o: GetOptions = {}) => getModelFiles(E5_SMALL, o);

/** The files are here: a yes kept for them is done with (only for a folder in a `models/`). */
function letGoOfYes(r: ModelRecord, dir: string, o: GetOptions) {
  if (o.files || basename(dirname(dir)) !== "models") return;
  try {
    clearWanted(r, dirname(dirname(dir)));
  } catch {
    // Left: the next start finds the files here and lets it go then.
  }
}

/** How much of a file's partial is here and worth continuing. */
const kept = (dir: string, name: string, size: number) => {
  const n = partialSize(join(dir, `${name}.partial`));
  return n > 0 && n < size ? n : 0;
};

/** One file into its partial, continued where it can be, and afresh at most once more. */
async function fetchOne(
  o: GetOptions,
  r: ModelRecord,
  name: string,
  f: { size: number; sha256: string },
  part: string,
  firstDeadline: number,
  onBytes: (n: number) => void,
): Promise<void> {
  let deadline = firstDeadline;
  for (let fresh = false; ; fresh = true) {
    let have = partialSize(part);
    // A partial as long as the file goes straight to the hash; one longer is not the file.
    if (have >= f.size) {
      if (have === f.size && (await fileMatches(part, f))) return;
      rmSync(part, { force: true });
      have = 0;
    }
    // The headers have their own time, so a reply that never starts does not wait for the deadline.
    const headers = new AbortController();
    const signal = AbortSignal.any([...(o.signal ? [o.signal] : []), headers.signal]);
    const timer = setTimeout(
      () => headers.abort(new DOMException("no headers", "TimeoutError")),
      o.headersMs ?? HEADERS_MS,
    );
    let res: Awaited<ReturnType<ModelRequest>>;
    try {
      res = await (
        o.request ??
        ((u, s, from) =>
          guardedGet(u, {
            hosts: HOSTS,
            prefix: baseOf(r),
            signal: s,
            from,
            log: { dir: machineDir(), kind: "model-download" },
          }))
      )(o.files ? `${baseOf(r)}test/${name}` : modelUrlOf(r, name), signal, have || undefined);
    } catch (e) {
      // Stop before any byte came still withdraws the partial; a shutdown keeps it.
      if (withdraws(o.signal)) rmSync(part, { force: true });
      if (e instanceof FetchFailed) throw e;
      throw new FetchFailed(signal.aborted ? stoppedWhy(signal) : "no connection");
    } finally {
      clearTimeout(timer);
    }
    try {
      await receivePartial(res, part, f, have, { deadline, signal: o.signal, onBytes });
      return;
    } catch (e) {
      if (!(e instanceof Restart)) throw e;
      rmSync(part, { force: true });
      if (fresh) throw new FetchFailed("the file did not match");
      // Fetched afresh: the whole file gets the time a whole file needs (Stream D, Codex).
      deadline = Math.max(deadline, deadlineFor(f.size));
    }
  }
}

/** The folder's lock, the folder made first; a folder removed meanwhile is made again. */
function lockFolder(dir: string): () => void {
  for (let tries = 0; ; tries++) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      return takeLock(join(dir, "folder-lock.db"));
    } catch (e) {
      if (e instanceof LockHeld) throw new FetchFailed("another Pompom is getting it");
      if ((e as NodeJS.ErrnoException).code === "ENOENT" && tries < 3) continue;
      throw e;
    }
  }
}

/**
 * Remove the model's folder. Everything in it goes while the lock is held, so no download can
 * start in it meanwhile; then the lock, then the folder itself only if it is empty (a download that
 * began just after keeps its folder).
 */
export function removeModel(dir = modelDir()) {
  if (!existsSync(dir)) return;
  const release = lockFolder(dir);
  try {
    for (const f of readdirSync(dir))
      if (f !== "folder-lock.db") rmSync(join(dir, f), { force: true, recursive: true });
  } finally {
    release();
  }
  try {
    rmdirSync(dir);
  } catch {
    // Not empty: a download began after the lock was let go, and its folder stays.
  }
}

function freeBytes(dir: string): number {
  try {
    const s = statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}
