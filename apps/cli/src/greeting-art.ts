// The Pompom hamster, celebrating: style 03 Detail, one still pose, 23 cells by 10. Adapted from the
// Pompom hamster artwork by Robonaissance (https://withpompom.com/mascot/, CC BY 4.0).

/** Twenty rows of square pixels, two to a line of text; a dot is the terminal's own background. */
export const PIXELS: readonly string[] = [
  ".....c.....d.....e.....",
  ".a.bbbc..bb.db..bbeb...",
  "..affffbbbfffbbbffffbg.",
  "..bfaabfffffffffbaafb.g",
  ".dbfabfffffffffffbafb..",
  "dhdbbfffffffffffffbb.d.",
  ".d..bfffffffffffffb.dhd",
  "..iifffjfffffffjfffiid.",
  ".ikaifjfjfffffjfjfiaki.",
  "..iifjfffjfifjfffjfii..",
  "lllfaaafffmmmfffaaaflll",
  "..bffffffffaffffffffb..",
  "ellfffffffffffffffffll.",
  ".ebnfffffffffffffffnbd.",
  "...bnfffffffffffffnb..d",
  "...bnnfffffffffffnnb...",
  "....bnbbnnnnnnnbbnb....",
  ".....bkabbbbbbbakb.....",
  "......bb.......bb......",
  ".......................",
];

/** Each letter in 24-bit colour, and as its nearest of the 256 colours (never one of the first 16). */
export const COLOURS: Readonly<Record<string, readonly [rgb: string, indexed: number]>> = {
  a: ["#FFB1BE", 217],
  b: ["#594654", 239],
  c: ["#73B5E5", 74],
  d: ["#FFD367", 221],
  e: ["#B9A1FF", 147],
  f: ["#FFFDF9", 231],
  g: ["#87DACA", 116],
  h: ["#FFF0BB", 229],
  i: ["#DF758A", 174],
  j: ["#25232E", 235],
  k: ["#FFD1D4", 224],
  l: ["#BDA9A7", 145],
  m: ["#B94C68", 131],
  n: ["#EAE0DC", 254],
};
