// The printout's colours: always the light theme, ink on white paper (graph print plan, section 1).
// Topic colours keep their hue but darken until writing in them reads on white (4.5 to 1). Colour by
// works as on the screen (apps/web/src/GraphPage.tsx, noteColour), from the same slots.
import { SLOTS } from "../colours.ts";

/** The light steps of --topic-0 to --topic-9 in apps/web/src/styles.css. */
export const TOPIC_LIGHT = [
  "#c1577d",
  "#e77200",
  "#8f5e1f",
  "#2e5a18",
  "#999902",
  "#168b68",
  "#099fd6",
  "#03557f",
  "#8d4fc8",
  "#9a0068",
] as const;

export const INK = "#16181d";
export const MUTED = "#4a5060";
export const EDGE = "#c9cdd6";
export const LOOSE = "#a5a8b0";
/** The private ring, in ink round the dot, as the screen draws it. */
export const PRIVATE_RING = INK;

const rgb = (h: string) => [0, 1, 2].map((i) => Number.parseInt(h.slice(1 + i * 2, 3 + i * 2), 16));
const hex = (c: number[]) =>
  `#${c
    .map((v) =>
      Math.max(0, Math.min(255, Math.round(v)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;

function luminance(h: string): number {
  const [r, g, b] = rgb(h).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contrast against white paper. */
export const onWhite = (h: string) => 1.05 / (luminance(h) + 0.05);

/** The colour, darkened towards black in small steps until it reads on white at 4.5 to 1. */
export function readable(h: string): string {
  let c = rgb(h);
  for (let k = 0; k < 40 && onWhite(hex(c)) < 4.5; k++) c = c.map((v) => v * 0.95);
  return hex(c);
}

export const TOPIC_PRINT = TOPIC_LIGHT.map(readable);

export function mix(a: string, b: string, t: number): string {
  const p = rgb(a);
  const q = rgb(b);
  return hex(p.map((v, i) => v + ((q[i] as number) - v) * t));
}

export const slotColour = (slot: number) =>
  slot < 0 ? MUTED : (TOPIC_PRINT[slot % SLOTS] as string);

/** The same hash the screen colours folders and tags by. */
export function hashIndex(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) % SLOTS;
}
