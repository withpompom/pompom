// Your emoji (docs/emoji-plan.md, section 4): the skin tone new emoji are put in with, kept in
// pompom.yaml as `emoji_skin_tone`, and the recent and frequent emoji read from your notes by
// `emoji recent`. Nothing is written when an emoji is picked: the lists follow your notes.

import { call } from "../api.ts";

/** The tones as `pompom.yaml` names them, in the table's order: 0 is the default yellow. */
export const TONES = ["none", "light", "medium-light", "medium", "medium-dark", "dark"] as const;
export type ToneName = (typeof TONES)[number];

let tone = 0;
let recent: string[] = [];
let frequent: { emoji: string; uses: number }[] = [];
let uses = new Map<string, number>();
let loading: Promise<void> | undefined;
let loadedAt = 0;

/** The tone chosen, 0 for none, 1 light to 5 dark. */
export const toneNow = () => tone;

/** How often you have written an emoji in your notes, for ranking within a tier. */
export const useOf = (emoji: string) => uses.get(emoji) ?? 0;

/**
 * The *Frequently used* row: the recent first, then the most frequent in your notes, each once, up
 * to 24 (section 4).
 */
export function frequentlyUsed(limit = 24): string[] {
  const out: string[] = [];
  for (const e of [...recent, ...frequent.map((f) => f.emoji)]) {
    if (out.length >= limit) break;
    if (!out.includes(e)) out.push(e);
  }
  return out;
}

/**
 * Read the tone and the lists, at most every 30 seconds unless `fresh`: an emoji just put in reaches
 * the index within a second of the save, and the picker asks again as it opens.
 */
/** Whether your emoji have been asked for once already in this window. */
export const emojiUseAsked = () => loading !== undefined;

export function loadEmojiUse(fresh = false): Promise<void> {
  if (loading && !fresh && performance.now() - loadedAt < 30_000) return loading;
  loadedAt = performance.now();
  loading = (async () => {
    const [settings, mine] = await Promise.all([
      call<{ settings: { emoji_skin_tone?: unknown } }>("settings show", {}).catch(() => null),
      call<{ recent: string[]; frequent: { emoji: string; uses: number }[] }>(
        "emoji recent",
        {},
      ).catch(() => null),
    ]);
    const named = settings?.settings.emoji_skin_tone;
    const i = TONES.indexOf(named as ToneName);
    if (i >= 0) tone = i;
    if (mine) {
      recent = mine.recent;
      frequent = mine.frequent;
      uses = new Map(mine.frequent.map((f) => [f.emoji, f.uses]));
    }
  })();
  return loading;
}

/** Choose the tone for new emoji: at once here, and written to pompom.yaml. */
export function setTone(to: number): Promise<void> {
  if (to < 0 || to > 5) return Promise.resolve();
  tone = to;
  return call("settings set", { name: "emoji_skin_tone", value: TONES[to] }).then(
    () => undefined,
    () => undefined,
  );
}

/** For tests: the state as given. */
export function setEmojiUseForTest(o: {
  tone?: number;
  recent?: string[];
  frequent?: { emoji: string; uses: number }[];
}) {
  if (o.tone !== undefined) tone = o.tone;
  if (o.recent) recent = o.recent;
  if (o.frequent) {
    frequent = o.frequent;
    uses = new Map(o.frequent.map((f) => [f.emoji, f.uses]));
  }
  loading = Promise.resolve();
  loadedAt = performance.now();
}
