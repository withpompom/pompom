// The hamster that greets a person once their first notebook on this computer is made (20 December
// 2026). Drawn only where the terminal is known to show it; any doubt means `init`'s plain words.

import { platform } from "@pompom/core";
import { COLOURS, PIXELS } from "./greeting-art.ts";

export interface Terminal {
  /** Whether what is printed goes to a terminal. */
  tty: boolean;
  columns: number | undefined;
  env: Record<string, string | undefined>;
  platform: string;
}

export const here = (): Terminal => ({
  tty: Boolean(process.stdout.isTTY),
  columns: process.stdout.columns,
  env: process.env,
  platform: platform().system,
});

/** The art is 23 wide; a window narrower than this gets words alone. */
const LEAST_COLUMNS = 30;
/** Wide enough for the welcome beside the art (48 cells, and one spare); else it goes below. */
const BESIDE_COLUMNS = 49;
/** The line of the art the welcome stands beside: level with the eyes. */
const EYES = 4;

/** The colours to draw in, or none. An older Apple Terminal says neither, so never gets 24-bit. */
export function colours(t: Terminal): "truecolor" | "256" | null {
  const { env } = t;
  if (!t.tty || env.NO_COLOR !== undefined || env.TERM === "dumb") return null;
  if (!t.columns || t.columns < LEAST_COLUMNS) return null;
  // The half blocks need UTF-8. A Windows console says nothing here, and is judged by its colours.
  if (t.platform !== "win32" && !/utf-?8/i.test(env.LC_ALL || env.LC_CTYPE || env.LANG || ""))
    return null;
  if (env.COLORTERM === "truecolor" || env.COLORTERM === "24bit" || env.WT_SESSION)
    return "truecolor";
  return /-256color$/.test(env.TERM ?? "") ? "256" : null;
}

type Mode = "truecolor" | "256";

/** The white of the fur, as the art has it. */
const FUR = "#FFFDF9";

/** The colour's part of a code: `38;...` for the letter itself, `48;...` for behind it. */
function code(mode: Mode, colour: readonly [string, number], layer: 38 | 48): string {
  const [rgb, indexed] = colour;
  if (mode === "256") return `${layer};5;${indexed}`;
  return `${layer};2;${[1, 3, 5].map((i) => Number.parseInt(rgb.slice(i, i + 2), 16)).join(";")}`;
}

/**
 * The hamster's ten lines. A cell of one colour is a space on that background, which leaves no gap
 * between lines in Menlo; dark features over the white fur are drawn from below, so no second edge
 * shows above the eyes. Each line ends with the colours put back.
 */
export function hamster(mode: Mode): string[] {
  return Array.from({ length: PIXELS.length / 2 }, (_, line) => {
    const top = PIXELS[line * 2] ?? "";
    const bottom = PIXELS[line * 2 + 1] ?? "";
    let last = "";
    let out = "";
    for (let x = 0; x < top.length; x++) {
      const t = COLOURS[top[x] ?? "."];
      const b = COLOURS[bottom[x] ?? "."];
      const same = t?.[0] === b?.[0];
      const below = !t || (b !== undefined && t[0] === FUR);
      const fg = same ? undefined : below ? b : t;
      const bg = below ? t : b;
      const codes = `${fg ? code(mode, fg, 38) : "39"};${bg ? code(mode, bg, 48) : "49"}`;
      if (codes !== last) out += `\x1b[${codes}m`;
      last = codes;
      out += same ? " " : below ? "▄" : "▀";
    }
    return `${out}\x1b[0m`;
  });
}

/** The hamster and a welcome, to stand above `init`'s own lines; undefined where not drawn. */
export function greeting(t: Terminal): string | undefined {
  const mode = colours(t);
  if (!mode) return undefined;
  const pink = code(mode, ["#D4577E", 168], 38);
  const welcome = `\x1b[1;${pink}mWelcome to Pompom!\x1b[0m`;
  const beside = (t.columns ?? 0) >= BESIDE_COLUMNS;
  const rows = hamster(mode).map((row, i) =>
    beside && i === EYES ? `   ${row}    ${welcome}` : `   ${row}`,
  );
  return ["", ...rows, "", ...(beside ? [] : [welcome, ""])].join("\n");
}
