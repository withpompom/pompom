// What the search by meaning commands reach (docs/search-by-meaning-plan.md, sections 3 and 8): the
// server's model worker, finder and download when it runs. Single totals in the status, never a
// note's name; the found notes carry their words, so whoever passes them on keeps the Private rule.

export interface MeaningStatus {
  model: "here" | "missing" | "getting" | "damaged";
  /** Bytes of the download so far, and in all. */
  got: number;
  size: number;
  /** Why the last download failed, in fixed words. */
  failed?: string;
  /** The user said yes and the file is not here yet (the install's question, or Get it). */
  wanted: boolean;
  /** The model's worker is up (reading, or ready for a search). */
  warm: boolean;
  reading: boolean;
  read: number;
  total: number;
  /** Pieces the finder holds, in the generation that answers. */
  pieces: number;
  /** The whole vault has been read once by the model in use. */
  complete: boolean;
  /** Notes the model could not read, as a count. */
  unreadable: number;
  /** Reading is still to finish and waits: while the user writes, or on battery. */
  paused?: "writing" | "battery";
}

export interface MeaningFound {
  path: string;
  score: number;
  /** The line the matched piece's passage starts on, and the piece's own words. */
  line: number;
  words: string;
  /**
   * The hash of the note's text the piece was read from: a caller that can read the note leaves
   * the row out when the note has changed since, so no row shows words the note no longer has.
   */
  noteHash?: string;
}

/**
 * A search's answer: the notes found; stale when a newer search from the same tab replaced it or
 * its signal stopped it; unavailable when the model or the finder could not answer (it is said, and
 * the next search tries again); other model when the notes were read by another model or runner.
 */
export type MeaningAnswer =
  | {
      state: "ready";
      found: MeaningFound[];
      /** For a stored vector's find: the meaning store's revision the finder answered from. */
      rev?: number;
    }
  | { state: "stale" | "unavailable" | "other model" | "no model" };

export interface MeaningService {
  /** The notes closest in meaning to a search, best first, each by its best piece. */
  search(
    tab: string,
    text: string,
    o?: { limit?: number; signal?: AbortSignal; skip?: string[] },
  ): Promise<MeaningAnswer>;
  status(): MeaningStatus;
  /**
   * The notes nearest a vector already read and kept (a day's passage for filing by meaning), with
   * no model run: the finder only. `model`: the reader that made it; another is refused.
   */
  findStored?(
    vector: Float32Array,
    model: string,
    o?: { limit?: number; skip?: string[] },
  ): Promise<MeaningAnswer>;
  /** Start getting the model, and keep the yes until it is here; returns at once. */
  get(): void;
  /** Stop a download and withdraw the yes. */
  stop(): void;
  /** Stop, let the model go and remove its file (585 MB); what has been read stays in the cache. */
  remove(): Promise<void>;
}
