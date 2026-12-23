// The table at once, for code that cannot wait (the search index, which runs inside a transaction).
// Its own entry, so a screen that imports `@pompom/emoji` never carries the table in its first
// bundle: the web app loads it with `loadEmoji`, which shares this one copy.
import { EmojiData } from "./index.ts";
import { TABLE } from "./table.ts";

let made: EmojiData | undefined;

/** The emoji table, parsed on first use and kept. */
export function emojiNow(): EmojiData {
  made ??= new EmojiData(TABLE);
  return made;
}
