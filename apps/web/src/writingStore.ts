// The Writing settings as the page knows them (docs/spelling-plan.md, section 5): spelling marks,
// fixing clear typos as you type, completing words, and which English is suggested. Each is a line
// in the vault's pompom.yaml, read and written through the settings commands, as Dim the rest is
// (dimStore.ts). This module keeps the values this page last saw, so the editor can read them
// without asking, and tells whoever listens when they change.
import { call, onChange } from "./api.ts";

export interface Writing {
  spelling: boolean;
  fix_typos: boolean;
  complete_words: boolean;
  complete_phrases: boolean;
  complete_pinyin: boolean;
  english: "british" | "american";
}

const DEFAULTS: Writing = {
  spelling: true,
  fix_typos: true,
  complete_words: true,
  complete_phrases: true,
  complete_pinyin: true,
  english: "british",
};

let now: Writing = { ...DEFAULTS };
let confirmed: Writing = { ...DEFAULTS };
const listeners = new Set<() => void>();

const same = (a: Writing, b: Writing) =>
  a.spelling === b.spelling &&
  a.fix_typos === b.fix_typos &&
  a.complete_words === b.complete_words &&
  a.complete_phrases === b.complete_phrases &&
  a.complete_pinyin === b.complete_pinyin &&
  a.english === b.english;

const set = (to: Writing) => {
  if (same(to, now)) return;
  now = to;
  for (const l of [...listeners]) l();
};

/** Whether the settings have been read from the vault once: until then nothing is marked or offered. */
let loaded = false;

/** The Writing settings, as last read or chosen; all off until they have been read once. */
const UNREAD: Writing = {
  ...DEFAULTS,
  spelling: false,
  fix_typos: false,
  complete_words: false,
  complete_phrases: false,
  complete_pinyin: false,
};
export const writingNow = (): Writing => (loaded ? now : UNREAD);

let stopWatching: (() => void) | undefined;

/** Told whenever a value changes; the returned function stops it. */
export function onWriting(listener: () => void): () => void {
  listeners.add(listener);
  if (!stopWatching)
    stopWatching = onChange((c) => {
      if (c.type === "changed" && (c.all || !c.paths || c.paths.includes("pompom.yaml")))
        void loadWriting();
    });
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopWatching?.();
      stopWatching = undefined;
    }
  };
}

/** Bumped by every save and every read: an answer to an older one is out of date and dropped. */
let generation = 0;
let unanswered = 0;
let queue: Promise<void> = Promise.resolve();

const onOff = (v: unknown, fallback: boolean) =>
  v === "on" ? true : v === "off" ? false : fallback;

/** Read the settings from the vault; a server that cannot answer leaves them as they were. */
export async function loadWriting(): Promise<void> {
  const mine = ++generation;
  await queue;
  if (mine !== generation) return;
  try {
    const r = await call<{ settings: Record<string, unknown> }>("settings show", {});
    if (mine !== generation) return;
    const s = r.settings;
    confirmed = {
      spelling: onOff(s.spelling, DEFAULTS.spelling),
      fix_typos: onOff(s.fix_typos, DEFAULTS.fix_typos),
      complete_words: onOff(s.complete_words, DEFAULTS.complete_words),
      complete_phrases: onOff(s.complete_phrases, DEFAULTS.complete_phrases),
      complete_pinyin: onOff(s.complete_pinyin, DEFAULTS.complete_pinyin),
      english: s.english === "american" ? "american" : "british",
    };
    if (!loaded) {
      loaded = true;
      now = confirmed;
      for (const l of [...listeners]) l();
    } else set(confirmed);
  } catch {}
}

/**
 * Choose one: shown at once, kept in pompom.yaml, and put back to the last confirmed value if the
 * vault would not keep it. Saves go one at a time, in the order chosen.
 */
export function setWriting<K extends keyof Writing>(name: K, value: Writing[K]): Promise<void> {
  generation++;
  unanswered++;
  set({ ...now, [name]: value });
  const written = typeof value === "boolean" ? (value ? "on" : "off") : value;
  const save = queue.then(() =>
    call("settings set", { name, value: written }).then(
      () => {
        confirmed = { ...confirmed, [name]: value };
        return true;
      },
      () => false,
    ),
  );
  queue = save.then((ok) => {
    unanswered--;
    if (!ok && unanswered === 0) set(confirmed);
  });
  return queue;
}
