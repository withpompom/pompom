import { isUtf8 } from "node:buffer";

/**
 * Whether a note's bytes are UTF-8 text, so that words read from them and written back keep every
 * letter. Text in UTF-16 with no mark at its start can be valid UTF-8 byte for byte: every letter of
 * English is beside an empty byte, every letter of Russian, Arabic, Hindi or Thai beside another low
 * one, and its spaces and line breaks beside empty ones. So bytes with an empty one among them are
 * looked at once more: where half or more of every second byte is below the first printable one, the
 * text is two bytes a letter (or four), never UTF-8. A stray empty byte in a note says nothing, nor
 * does one among tabs and line breaks, nor a run of four or more, at its end or in it, which a crash
 * can leave: no letter of such text is four empty bytes.
 */
export function savedAsUtf8(bytes: Uint8Array): boolean {
  if (!isUtf8(bytes)) return false;
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end--;
  if (bytes.length - end < 4) end = bytes.length;
  const text = bytes.subarray(0, end);
  // UTF-8's own mark at the start settles it.
  if (!text.includes(0) || (text[0] === 0xef && text[1] === 0xbb && text[2] === 0xbf)) return true;
  const low: [number, number] = [0, 0];
  const empty: [number, number] = [0, 0];
  const breaks: [number, number] = [0, 0];
  let size = 0;
  for (let at = 0; at < end; at++) {
    const byte = text[at] as number;
    if (byte === 0) {
      let to = at;
      while (to < end && text[to] === 0) to++;
      // A hole, not letters: passed over, but for what keeps the bytes after it in step.
      if (to - at >= 4) {
        at = to - 1;
        continue;
      }
    }
    size++;
    const side = (at & 1) as 0 | 1;
    if (byte < 0x20) low[side]++;
    if (byte === 0) empty[side]++;
    if (byte === 0x09 || byte === 0x0a || byte === 0x0d) breaks[side]++;
  }
  const side = low[0] > low[1] ? 0 : 1;
  if (low[side] * 4 < size) return true;
  // Nearly all of them tabs and line breaks: words in short cells or lines, or letters of Hindi and
  // its neighbours, whose spaces give more empty bytes than one in 200. Thai's are none of these.
  return breaks[side] * 10 > low[side] * 9 && empty[side] * 400 < size;
}
