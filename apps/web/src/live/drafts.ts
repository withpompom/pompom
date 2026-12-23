// Text typed but not yet saved, kept in this browser at every change, so nothing typed is lost if
// a save cannot be made, the page is closed or the note goes. Offered back when the note opens.
// Two slots: the text being typed now, and text from earlier waiting for an answer, so neither
// can overwrite the other.
import { offeredKey, readDraftKey, typingKey } from "@pompom/core/draft-keys";

export interface Draft {
  text: string;
  at: number;
  /** The editor that typed it, for the slot of text being typed (hunt W, finding 7). */
  owner?: string;
}

const lockName = (owner: string) => `pompom.editor:${owner}`;
const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;

/**
 * An editor, for as long as it is open on its note: it holds a lock of its own name, let go when
 * it closes, or when its tab closes or crashes. Another tab can then tell whether the words in the
 * typing slot belong to an editor still open (still on its screen, its saves under way) or were
 * left from earlier (hunt W, finding 7; per editor, not per tab: a tab that has moved on to
 * another note leaves its words to be offered, Claude's review).
 */
export function holdEditor(): { owner: string; release: () => void } {
  const owner =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random()}`;
  let release = () => {};
  try {
    const held = new Promise<void>((done) => {
      release = done;
    });
    void locks?.request(lockName(owner), () => held).catch(() => {});
  } catch {
    // No locks here: every kept copy is offered, as before.
  }
  return { owner, release: () => release() };
}

/**
 * The words being typed are kept per editor, under the editor's own name, so two editors of one
 * note (two tabs) never write over each other's copy (Codex, hunt W finding 7). A copy whose
 * editor has closed, or whose tab closed or crashed, is text from earlier, offered back when the
 * note next opens. `pompom.draft:<path>` is the single copy kept before (read, never written).
 */

const readKey = (k: string): Draft | undefined => {
  try {
    const raw = localStorage.getItem(k);
    const d = raw ? (JSON.parse(raw) as Draft) : undefined;
    return d && typeof d.text === "string" ? d : undefined;
  } catch {
    return undefined;
  }
};
/** Whether `d` was kept under `k`. */
const writeKey = (k: string, d: Draft): boolean => {
  try {
    localStorage.setItem(k, JSON.stringify(d));
    return true;
  } catch {
    // Storage full or not allowed: the save path still keeps what it can.
    return false;
  }
};

/**
 * The typing copies whose last write failed (storage full or not allowed), by key, with the text
 * that was not kept: words that would not be offered back if they are never saved (Codex, Dock
 * step 2.8). Cleared when that copy is written, cleared, or its text is saved.
 */
const unkept = new Map<string, string>();

/**
 * Whether every editor's words typed since its last save are kept in this browser, to be offered
 * back: false once a copy could not be written, until it is written or saved after all.
 */
export const draftsKept = (): boolean => unkept.size === 0;
/**
 * Words held somewhere that keeps no copy in this browser (`#/new` before its note is made), by a
 * name of their own: `undefined` once they are saved or gone.
 */
export function markUnkept(key: string, text: string | undefined): void {
  if (text === undefined) unkept.delete(`unkept:${key}`);
  else unkept.set(`unkept:${key}`, text);
}
const removeKey = (k: string) => {
  try {
    localStorage.removeItem(k);
  } catch {
    // Nothing to clear.
  }
};

/** A copy of words typed in a note, with the key it is kept under. */
export interface KeptDraft extends Draft {
  key: string;
}

/** One editor's own copy of what it is typing, under its own name. */
export function typingCopy(owner: string) {
  return {
    keep(path: string, text: string) {
      const k = typingKey(owner, path);
      if (writeKey(k, { text, at: Date.now(), owner })) unkept.delete(k);
      else unkept.set(k, text);
    },
    clear(path: string) {
      const k = typingKey(owner, path);
      removeKey(k);
      unkept.delete(k);
    },
    /** Whether exactly `text` is kept for `path`, read back from the browser's storage. */
    holds(path: string, text: string): boolean {
      const k = typingKey(owner, path);
      return !unkept.has(k) && readKey(k)?.text === text;
    },
    /** Cleared only if it is exactly the text now saved: newer typing stays. */
    clearIfSaved(path: string, saved: string) {
      const k = typingKey(owner, path);
      if (readKey(k)?.text === saved) removeKey(k);
      // Text that could not be kept is safe once it is saved.
      if (unkept.get(k) === saved) unkept.delete(k);
    },
  };
}

export const drafts = {
  /** Every copy of words typed in the note at `path`, other editors' and the old single one. */
  typedIn(path: string, mine: string): KeptDraft[] {
    const found: KeptDraft[] = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        const named = readDraftKey(k);
        if (!named || named.kind === "offered" || named.path !== path) continue;
        const owner = named.owner;
        if (owner === mine) continue;
        const d = readKey(k);
        if (d) found.push({ ...d, ...(owner ? { owner } : {}), key: k });
      }
    } catch {
      // Storage not allowed: nothing kept here.
    }
    return found.sort((a, b) => a.at - b.at);
  },
  remove(k: string) {
    removeKey(k);
  },
  /** A kept copy as it is now, read again by its key. */
  reread(d: KeptDraft): KeptDraft | undefined {
    const now = readKey(d.key);
    return now ? { ...now, ...(d.owner ? { owner: d.owner } : {}), key: d.key } : undefined;
  },
  /** Removed only if it is still exactly `d`: words written there since stay. */
  removeIfSame(d: KeptDraft) {
    const now = readKey(d.key);
    if (now && now.text === d.text && now.at === d.at) removeKey(d.key);
  },
  /** The copy waiting to be offered back, one per note. */
  offered(path: string): Draft | undefined {
    return readKey(offeredKey(path));
  },
  /** Whether the copy is now in the offer's slot, read back the same (storage may be full). */
  offer(path: string, text: string, at = Date.now()): boolean {
    return writeKey(offeredKey(path), { text, at }) && readKey(offeredKey(path))?.text === text;
  },
  clearOffered(path: string) {
    removeKey(offeredKey(path));
  },
  /**
   * Words kept for a note under another address, a title or an alias say, are offered at its own path; what an open
   * editor is still typing stays its own. Each is removed only once it is kept at the new path.
   */
  async carry(from: string, to: string): Promise<void> {
    const waiting = drafts.offered(from);
    const all: KeptDraft[] = drafts.typedIn(from, "");
    if (waiting) all.push({ ...waiting, key: offeredKey(from) });
    for (const [i, d] of all.entries()) {
      if (await drafts.heldByOpenEditor(d, "")) continue;
      const key = typingKey(`moved-${Date.now()}-${i}-${Math.random()}`, to);
      if (writeKey(key, { text: d.text, at: d.at }) && readKey(key)?.text === d.text)
        drafts.removeIfSame(d);
    }
  },
  /**
   * Whether a kept copy is another editor's that is still open: then it is that editor's words, on
   * its screen, not text left from earlier, and is neither offered here nor taken from it.
   */
  async heldByOpenEditor(d: Draft, mine: string): Promise<boolean> {
    if (!d.owner || d.owner === mine || !locks) return false;
    try {
      const { held = [] } = await locks.query();
      return held.some((l) => l.name === lockName(d.owner as string));
    } catch {
      return false;
    }
  },
};
