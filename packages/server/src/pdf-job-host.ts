// The server's PDF text job (docs/capture-step4-1b-plan.md, section 3), which reads the vault's
// pictures too where Pompom Read reads (docs/capture-step5-plan.md, part B item 2; on battery only
// private ones): in the background, one PDF or picture at a time, through the same lane as captures' PDFs (pdf-reader.ts), so a capture's PDF always
// goes first. It pauses while the user writes and for 30 seconds after, unless a question for a cloud
// model waits on private PDFs (`hurry`). It wakes when the index changes; a stop ends its reading
// and keeps nothing of it, so the PDF is read again from the start next time.
import { statSync } from "node:fs";
import { join } from "node:path";
import {
  PDF_SNAPSHOTS,
  PDF_STORE_FILE,
  type PdfIndexView,
  type PdfJobProgress,
  PdfStore,
  type PdfVersionWanted,
  pdfJobStep,
  readPdfsAgain,
  readPictureVersionIntoStore,
  readVersionIntoStore,
} from "@pompom/core";

export interface PdfJobOptions {
  index: PdfIndexView;
  vaultRoot: string;
  cacheDir: string;
  /** The user is writing: the job waits. */
  writing: () => boolean;
  /** After each PDF the store took, so what depends on it (the quotation check) is told. */
  onStored?: () => void;
  /**
   * Private PDFs' and pictures' versions in history, the trash and recent undo the quotation check
   * waits on: read after the vault's own PDFs and pictures, one a step, from their own bytes.
   */
  versions?: () => PdfVersionWanted[];
  /** For tests: the reader. */
  read?: Parameters<typeof pdfJobStep>[0]["read"];
  /** Pompom Read, for scanned pages: asked each step, so an app built meanwhile is used. */
  pictures?: () => Parameters<typeof pdfJobStep>[0]["pictures"];
  /** On battery: of the vault's pictures, only private ones are read (capture step 5, merge 2). */
  onBattery?: () => boolean;
  /** How long to wait between looks while the user writes, and when nothing is left. */
  pauseMs?: number;
  idleMs?: number;
}

export class PdfJobHost {
  #store: PdfStore;
  /** The store file's inode when opened: another means it was deleted and made again. */
  #storeIno: number;
  readonly #o: PdfJobOptions;
  readonly #stop = new AbortController();
  readonly #skip = new Set<string>();
  readonly #refused = new Map<string, string>();
  /** Versions tried this round that could not be read (their bytes gone, too large, taken). */
  readonly #versionsTried = new Set<string>();
  /**
   * Versions passed over for a reason of the moment (a picture giving way to a capture, a reader
   * busy or not there): tried again after the idle wait and at once when a question hurries the
   * job, as the vault's own are (Claude and Codex reviews of merge 2b).
   */
  readonly #versionsLater = new Set<string>();
  #wake: (() => void) | undefined;
  /** A poke that came while no sleep was there to wake: the next sleep ends at once. Without it, a
   * PDF added during a step that had already looked waited out the idle minute (pdf-job-typing's
   * test under the before-commit hook's load, 17 November 2026). */
  #poked = false;
  #hurry = 0;
  #running: Promise<void> | undefined;
  /** How far it has got; undefined when nothing is left. */
  progress: PdfJobProgress | undefined;

  constructor(o: PdfJobOptions) {
    this.#o = o;
    [this.#store, this.#storeIno] = openBound(o.cacheDir);
  }

  /** The store as it is now: one deleted or replaced while the job runs is opened again. */
  get store(): PdfStore {
    return this.#store;
  }

  /**
   * Deleted or made again by another process since it was opened (Codex review of merge 1b,
   * finding 7), or made again in place by an opener under another reader: opened afresh, with a new epoch if it was made new, and what this round passed over
   * tried again. The next step then drops the index's text copied from the old store
   * (dropPdfTextNotFrom) and copies it from this one. Called between steps, so no reading of this
   * job is under way in the old store.
   */
  #reopenIfReplaced(): void {
    if (inoOf(this.#store.file) === this.#storeIno && this.#store.epochHolds()) return;
    const old = this.#store;
    [this.#store, this.#storeIno] = openBound(this.#o.cacheDir);
    old.close();
    this.#skip.clear();
    this.#refused.clear();
    this.#versionsTried.clear();
    this.#versionsLater.clear();
  }

  /** For tests: the signal that stops the job, to count what listens on it. */
  get stopSignal(): AbortSignal {
    return this.#stop.signal;
  }

  start(): void {
    this.#running ??= this.#loop();
  }

  /** The index changed: look again now; PDFs passed over this round are tried again. */
  poke(): void {
    this.#skip.clear();
    this.#versionsTried.clear();
    this.#versionsLater.clear();
    this.#poked = true;
    this.#wake?.();
  }

  /** A cloud question waits on private PDFs: read through the user's writing until it is released. */
  hurry(): () => void {
    this.#hurry++;
    // What this round passed over (a picture that gave way to a capture, a reader busy) is tried
    // again at once, so a question never waits on it for the next change (Codex, merge 2a).
    this.#skip.clear();
    this.#versionsLater.clear();
    this.#poked = true;
    this.#wake?.();
    let done = false;
    return () => {
      if (!done) this.#hurry--;
      done = true;
    };
  }

  /**
   * Read again: a PDF passed over for good (too large, a link) is tried once more, and one whose
   * reading failed or ran out of time is forgotten and read again; with no path, every such PDF.
   */
  async readAgain(path?: string): Promise<boolean> {
    if (path === undefined) this.#refused.clear();
    else this.#refused.delete(path);
    let known = false;
    try {
      known = await readPdfsAgain(this.#o.index, this.store, path);
    } finally {
      this.poke();
    }
    return known;
  }

  async #sleep(ms: number): Promise<void> {
    if (this.#poked) {
      this.#poked = false;
      return;
    }
    await new Promise<void>((resolve) => {
      const t = setTimeout(done, ms);
      const onStop = () => done();
      const signal = this.#stop.signal;
      function done() {
        clearTimeout(t);
        // Each sleep's listener goes with it, so a long run does not pile them up on the signal.
        signal.removeEventListener("abort", onStop);
        resolve();
      }
      this.#wake = done;
      if (signal.aborted) done();
      else signal.addEventListener("abort", onStop, { once: true });
    });
    this.#wake = undefined;
    // A poke during the sleep woke it: it is used up.
    this.#poked = false;
  }

  async #loop(): Promise<void> {
    const pause = this.#o.pauseMs ?? 5_000;
    const idle = this.#o.idleMs ?? 60_000;
    while (!this.#stop.signal.aborted) {
      if (this.#hurry === 0 && this.#o.writing()) {
        await this.#sleep(pause);
        continue;
      }
      let before: number;
      try {
        this.#reopenIfReplaced();
        before = this.store.revision();
      } catch {
        // The cache folder cannot be had now: try again later rather than spin.
        this.progress = undefined;
        await this.#sleep(idle);
        continue;
      }
      try {
        this.progress = await pdfJobStep({
          index: this.#o.index,
          store: this.store,
          vaultRoot: this.#o.vaultRoot,
          tmp: join(this.#o.cacheDir, PDF_SNAPSHOTS),
          signal: this.#stop.signal,
          skip: this.#skip,
          refused: this.#refused,
          pictures: this.#o.pictures?.() ?? null,
          privatePicturesOnly: () => this.#o.onBattery?.() === true,
          ...(this.#o.read ? { read: this.#o.read } : {}),
        });
      } catch {
        // The index closed or its worker stopped: try again later rather than spin.
        this.progress = undefined;
        await this.#sleep(idle);
        continue;
      }
      // The vault's own PDFs done: one version the quotation check waits on, if any.
      let version = false;
      if (!this.progress && !this.#stop.signal.aborted) {
        const key = (v: { hash: string; picture?: unknown }) =>
          `${v.picture ? "picture" : "pdf"}:${v.hash}`;
        const next = (this.#o.versions?.() ?? []).find(
          (v) => !this.#versionsTried.has(key(v)) && !this.#versionsLater.has(key(v)),
        );
        if (next) {
          version = true;
          this.#versionsTried.add(key(next));
          try {
            // A picture's version (capture step 5, merge 2b) is read by Pompom Read; where it does
            // not read here, the check never puts one on the list.
            const offered = next.picture ? this.#o.pictures?.() : undefined;
            const reading = offered?.resting?.() ? undefined : offered;
            if (next.picture) {
              const done = reading
                ? await readPictureVersionIntoStore(this.store, next, {
                    tmp: join(this.#o.cacheDir, PDF_SNAPSHOTS),
                    reading,
                    signal: this.#stop.signal,
                  })
                : undefined;
              if (!done || done.done === "lost" || done.done === "elsewhere") {
                // Read later rather than kept as tried until the vault changes. "elsewhere" is
                // another process holding its claim, or a reading already current (then the
                // check stops listing it).
                this.#versionsTried.delete(key(next));
                this.#versionsLater.add(key(next));
              }
            } else
              await readVersionIntoStore(this.store, next, {
                tmp: join(this.#o.cacheDir, PDF_SNAPSHOTS),
                signal: this.#stop.signal,
                privateSource: true,
                pictures: this.#o.pictures?.() ?? null,
                ...(this.#o.read ? { read: this.#o.read } : {}),
              });
          } catch {
            // Left as it was: tried again after the next change.
          }
        }
      }
      if (this.progress || this.store.revision() !== before) this.#o.onStored?.();
      // Nothing left to read: bm25's totals mended a step at a time, if they need it (choice 21),
      // never while the user writes, even when a question hurries the reading.
      let mending = false;
      if (!this.progress && !version && !this.#stop.signal.aborted && !this.#o.writing()) {
        try {
          mending = (await this.#o.index.mendPdfFts?.()) === true;
        } catch {
          // Left as it is: tried again after the next look.
        }
      }
      if (!this.progress && !version && !mending) {
        // Passed over this round for a reason of the moment (a picture that gave way to a capture,
        // a reader busy or not there): tried again after the idle wait, even with no change in the
        // vault to poke the job, so a private picture never holds the check for good (Codex review
        // of merge 2a, finding 3).
        const retry = this.#skip.size > 0 || this.#versionsLater.size > 0;
        await this.#sleep(idle);
        if (retry) {
          this.#skip.clear();
          this.#versionsLater.clear();
        }
      }
    }
  }

  async close(): Promise<void> {
    this.#stop.abort();
    this.#wake?.();
    await this.#running?.catch(() => undefined);
    this.store.close();
  }
}

function inoOf(file: string): number {
  try {
    return statSync(file).ino;
  } catch {
    return 0;
  }
}

/**
 * The store opened, with the inode of the file it opened: the file's inode the same just before
 * and just after opening, else opened again, so a store replaced while it was being opened is
 * never recorded under its replacement's inode (Codex recheck of merge 1b, finding 7).
 */
function openBound(cacheDir: string): [PdfStore, number] {
  for (let tries = 0; ; tries++) {
    const before = inoOf(join(cacheDir, PDF_STORE_FILE));
    const store = PdfStore.open(cacheDir);
    const after = inoOf(store.file);
    if ((before === after && after !== 0) || tries >= 4) return [store, after];
    store.close();
  }
}
