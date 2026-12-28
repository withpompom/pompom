// Text typed but not yet saved, kept in this browser at every change, so nothing typed is lost if
// a save cannot be made, the page is closed or the note goes. Offered back when the note opens.
// Two slots: the text being typed now, and text from earlier waiting for an answer, so neither
// can overwrite the other.
import { offeredKey, readDraftKey, typingKey } from "@pompom/core/draft-keys";

export interface Draft {
  text: string;
  at: number;
  /** An opened file's grant then, so its copies go when closing it forgets them. */
  grant?: string;
  /** What that grant opened, by the name of the file or folder itself (knownPlace). */
  top?: string;
  /** The editor that typed it, for the slot of text being typed (hunt W, finding 7). */
  owner?: string;
}

/**
 * What an opened file's words are kept under: the file itself, never its grant, whose id is another
 * once it is closed and opened again (its words were then never offered: 21 December 2026). By the
 * editor's key for it (openedKey), once the file has been read.
 */
const places = new Map<string, string>();
export const keptPath = (path: string) => places.get(path) ?? path;
/** The grant in an opened file's key; none for a note. */
export const grantIn = (path: string): string | undefined =>
  /^\/\/opened\/([^/]*)\//.exec(path)?.[1];

/** The place of what each grant opened: the same when it is closed and opened again. */
const tops = new Map<string, string>();
export const topIn = (path: string): string | undefined => tops.get(grantIn(path) ?? "");

/**
 * The opened file `path` is kept under `place`; an offer kept under its grant before goes there.
 * `top` is the place of the file or folder its grant opened.
 */
export function knownPlace(path: string, place: string, top?: string) {
  const grant = grantIn(path);
  if (grant && top) tops.set(grant, top);
  if (places.get(path) === place) return;
  places.set(path, place);
  const before = readKey(offeredKey(path));
  if (!before) return;
  const k = readKey(offeredKey(place))
    ? typingKey(`aside-${Date.now()}-${Math.random()}`, place)
    : offeredKey(place);
  if (
    writeKey(k, { ...before, grant: grantIn(path), top: topIn(path) }) &&
    readKey(k)?.text === before.text
  )
    removeKey(offeredKey(path));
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
/**
 * The words this browser keeps no copy of, with the note each was typed in ("" for a new one): the
 * page may have the only copy (a save on its way may still have landed). Read by the page shown once this browser is no longer opened in Pompom,
 * which takes the editor's place (outside check R05, 17 December 2026).
 */
export const unkeptWords = (): { path: string; text: string }[] =>
  [...unkept]
    .filter(([, text]) => text.trim() !== "")
    .map(([k, text]) => ({
      path: readDraftKey(k)?.path ?? "",
      // A new note's empty title or body leaves an empty line.
      text: readDraftKey(k) ? text : text.replace(/^\n+|\n+$/g, ""),
    }));
const removeKey = (k: string) => {
  try {
    localStorage.removeItem(k);
  } catch {
    // Nothing to clear.
  }
};

/** Every key in the browser's storage, read before any is removed. */
const storedKeys = (): string[] =>
  Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter(
    (k) => k !== null,
  );

/** A copy of words typed in a note, with the key it is kept under. */
export interface KeptDraft extends Draft {
  key: string;
}

/** One editor's own copy of what it is typing, under its own name. */
export function typingCopy(owner: string) {
  return {
    keep(path: string, text: string) {
      const k = typingKey(owner, keptPath(path));
      if (writeKey(k, { text, at: Date.now(), owner, grant: grantIn(path), top: topIn(path) }))
        unkept.delete(k);
      else unkept.set(k, text);
    },
    clear(path: string) {
      const k = typingKey(owner, keptPath(path));
      removeKey(k);
      unkept.delete(k);
    },
    /** Whether exactly `text` is kept for `path`, read back from the browser's storage. */
    holds(path: string, text: string): boolean {
      const k = typingKey(owner, keptPath(path));
      return !unkept.has(k) && readKey(k)?.text === text;
    },
    /** Cleared only if it is exactly the text now saved: newer typing stays. */
    clearIfSaved(path: string, saved: string) {
      const k = typingKey(owner, keptPath(path));
      if (readKey(k)?.text === saved) removeKey(k);
      // Text that could not be kept is safe once it is saved.
      if (unkept.get(k) === saved) unkept.delete(k);
    },
  };
}

/** Where Pompom said the note of each path with words kept is now (none: no move known), and when. */
const askedWhere = new Map<string, { at: number; now?: string | undefined }>();
const ASK_AGAIN_MS = 60_000;

export const drafts = {
  /** Every copy of words typed in the note at `path`, other editors' and the old single one. */
  typedIn(path: string, mine: string): KeptDraft[] {
    const found: KeptDraft[] = [];
    const at = keptPath(path);
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        const named = readDraftKey(k);
        if (!named || named.kind === "offered") continue;
        // An opened file's copies from before they were kept under the file (knownPlace) too.
        if (named.path !== at && named.path !== path) continue;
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
    return readKey(offeredKey(keptPath(path)));
  },
  /** Whether the copy is now in the offer's slot, read back the same (storage may be full). */
  offer(path: string, text: string, at = Date.now()): boolean {
    const k = offeredKey(keptPath(path));
    return (
      writeKey(k, { text, at, grant: grantIn(path), top: topIn(path) }) && readKey(k)?.text === text
    );
  },
  /**
   * A place for one version set aside in this browser: the offer's slot, or, with other words
   * already waiting in it, a copy of its own, offered once those are answered. Returns what keeps
   * a text there, replacing what it kept before, and says whether it is kept, read back the same.
   */
  aside(path: string): (text: string) => boolean {
    const k = drafts.offered(path)
      ? typingKey(`aside-${Date.now()}-${Math.random()}`, keptPath(path))
      : offeredKey(keptPath(path));
    return (text) =>
      writeKey(k, { text, at: Date.now(), grant: grantIn(path), top: topIn(path) }) &&
      readKey(k)?.text === text;
  },
  /** The words shown were answered: their copy goes, never others put in its place since. */
  settle(path: string, shown: Draft) {
    if (drafts.offered(path)?.text === shown.text) removeKey(offeredKey(keptPath(path)));
  },
  clearOffered(path: string) {
    removeKey(offeredKey(keptPath(path)));
  },
  /**
   * A file or folder closed and its earlier saves forgotten, as asked: its words kept here go too,
   * those from an earlier time it was open included (`top`, its own place). Returns the places it had.
   */
  forgetGrant(grant: string, top?: string): Set<string> {
    const its = new Set([...places].filter(([p]) => grantIn(p) === grant).map(([, at]) => at));
    try {
      for (const k of storedKeys()) {
        const path = readDraftKey(k)?.path;
        if (path === undefined || !path.startsWith("//opened/")) continue;
        const d = readKey(k);
        if (
          its.has(path) ||
          grantIn(path) === grant ||
          d?.grant === grant ||
          (top !== undefined && (d?.top === top || path.startsWith(`//opened/${top}/`)))
        ) {
          removeKey(k);
          unkept.delete(k);
        }
      }
    } catch {
      // Storage not allowed: nothing kept here.
    }
    return its;
  },
  /**
   * Words still offered for a note that has moved, kept for where it is now. Where others are
   * already offered there, both are kept; the old copy goes only once the new one is there.
   */
  moveOffered(from: string, to: string) {
    const waiting = drafts.offered(from);
    if (!waiting || from === to) return;
    if (drafts.offered(to)) void drafts.carry(from, to);
    else if (drafts.offer(to, waiting.text, waiting.at)) drafts.clearOffered(from);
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
  /** Every path with words kept here. */
  paths(): string[] {
    try {
      return [...new Set(storedKeys().flatMap((k) => readDraftKey(k)?.path ?? []))];
    } catch {
      // Storage not allowed: nothing kept here.
      return [];
    }
  },
  /** Something has just moved: where each note is now is asked afresh. */
  askWhereAgain: () => askedWhere.clear(),
  /**
   * Words kept for notes that have since moved to `to`, by Pompom's record of where each went
   * (`whereNow`): carried there. A note moved while it was not open had them offered nowhere.
   * Asked only where copies wait under another note's path, and of each path once in a while: most
   * are of notes deleted since. Whether any were carried.
   */
  async carryMoved(
    to: string,
    whereNow: (from: string) => Promise<string | null | undefined>,
  ): Promise<boolean> {
    let any = false;
    const said = (p: string) => askedWhere.get(p);
    const due = drafts.paths().filter((p) => {
      if (p === to || p.startsWith("//opened/")) return false;
      const last = said(p);
      return !last || last.now === to || Date.now() - last.at > ASK_AGAIN_MS;
    });
    // Those last known to be here first, then those never asked or longest ago: however many wait,
    // each has its turn.
    const turn = (p: string) => (said(p)?.now === to ? -1 : (said(p)?.at ?? 0));
    due.sort((a, b) => turn(a) - turn(b));
    for (const p of due.slice(0, 50)) {
      const now = await whereNow(p).catch(() => null);
      if (now === null) continue;
      if (now !== to) {
        askedWhere.set(p, { at: Date.now(), now });
        continue;
      }
      askedWhere.delete(p);
      await drafts.carry(p, to);
      any = true;
    }
    return any;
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
