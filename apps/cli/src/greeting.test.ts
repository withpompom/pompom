import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "./cli.ts";
import { colours, greeting, hamster, type Terminal } from "./greeting.ts";
import { COLOURS, PIXELS } from "./greeting-art.ts";

const mac256: Terminal = {
  tty: true,
  columns: 80,
  env: { TERM: "xterm-256color", LANG: "en_GB.UTF-8" },
  platform: "darwin",
};
const with_ = (env: Terminal["env"], more: Partial<Terminal> = {}): Terminal => ({
  ...mac256,
  ...more,
  env: { ...mac256.env, ...env },
});

describe("the colours the hamster is drawn in", () => {
  it("24-bit only where the terminal says it draws it", () => {
    expect(colours(mac256)).toBe("256");
    expect(colours(with_({ COLORTERM: "truecolor" }))).toBe("truecolor");
    expect(colours(with_({ COLORTERM: "24bit" }))).toBe("truecolor");
    expect(colours(with_({ WT_SESSION: "x" }, { platform: "win32" }))).toBe("truecolor");
  });

  it("none where there is any doubt", () => {
    expect(colours(with_({}, { tty: false }))).toBeNull();
    expect(colours(with_({ NO_COLOR: "1" }))).toBeNull();
    expect(colours(with_({ NO_COLOR: "" }))).toBeNull();
    expect(colours(with_({ TERM: "256color" }))).toBeNull();
    expect(colours(with_({ TERM: "dumb", COLORTERM: "truecolor" }))).toBeNull();
    expect(colours(with_({ TERM: "xterm" }))).toBeNull();
    expect(colours(with_({ LANG: "C" }))).toBeNull();
    expect(colours(with_({ LC_ALL: "C" }))).toBeNull();
    expect(colours(with_({}, { columns: undefined }))).toBeNull();
    expect(colours(with_({}, { columns: 29 }))).toBeNull();
    // An old Windows console says neither.
    expect(colours({ tty: true, columns: 120, env: {}, platform: "win32" })).toBeNull();
  });
});

describe("the art", () => {
  const bare = stripVTControlCharacters;

  it("is 20 rows of 23 pixels, every one a known colour, none of the terminal's first 16", () => {
    expect(PIXELS).toHaveLength(20);
    for (const row of PIXELS) {
      expect(row).toHaveLength(23);
      for (const p of row) if (p !== ".") expect(COLOURS[p]).toBeDefined();
    }
    for (const [, indexed] of Object.values(COLOURS)) expect(indexed).toBeGreaterThanOrEqual(16);
  });

  it("draws 10 lines of 23 cells, each ending with the colours put back", () => {
    for (const mode of ["truecolor", "256"] as const) {
      const rows = hamster(mode);
      expect(rows).toHaveLength(10);
      for (const row of rows) {
        expect([...bare(row)]).toHaveLength(23);
        expect(row.endsWith("\x1b[0m")).toBe(true);
      }
    }
  });

  it("draws dark over fur from below, so no second edge shows above the eyes", () => {
    for (let line = 0; line < 10; line++)
      for (let x = 0; x < 23; x++) {
        const top = COLOURS[PIXELS[line * 2]?.[x] ?? "."];
        const bottom = COLOURS[PIXELS[line * 2 + 1]?.[x] ?? "."];
        if (top?.[0] !== "#FFFDF9" || !bottom || bottom[0] === "#FFFDF9") continue;
        const cells = [...bare(hamster("256")[line] ?? "")];
        expect(cells[x], `line ${line}, cell ${x}`).toBe("▄");
      }
  });

  it("is the same picture in both, with no 24-bit colour in the 256 one", () => {
    expect(hamster("256").map(bare)).toEqual(hamster("truecolor").map(bare));
    expect(greeting(mac256)).not.toContain(";2;");
  });

  it("draws each cell's two pixels, as decoded from the codes", () => {
    const at = (cell: string | undefined) => (cell && cell !== "." ? COLOURS[cell]?.[1] : null);
    hamster("256").forEach((row, line) => {
      let fg: number | null = null;
      let bg: number | null = null;
      let x = 0;
      // biome-ignore lint/suspicious/noControlCharactersInRegex: each code, or one drawn cell
      for (const [, codes, cell] of row.matchAll(/\x1b\[([0-9;]*)m|(.)/gu)) {
        if (cell === undefined) {
          const n = (codes ?? "").split(";").map(Number);
          for (let i = 0; i < n.length; i++) {
            if (n[i] === 38 || n[i] === 48) {
              const colour = n[i + 2] ?? null;
              if (n[i] === 38) fg = colour;
              else bg = colour;
              i += 2;
              continue;
            }
            if (n[i] === 39 || n[i] === 0) fg = null;
            if (n[i] === 49 || n[i] === 0) bg = null;
          }
          continue;
        }
        const drawn = cell === " " ? [bg, bg] : cell === "▀" ? [fg, bg] : [bg, fg];
        expect(drawn, `line ${line}, cell ${x}`).toEqual([
          at(PIXELS[line * 2]?.[x]),
          at(PIXELS[line * 2 + 1]?.[x]),
        ]);
        x++;
      }
    });
  });
});

describe("where the welcome stands", () => {
  const lines = (columns: number) => {
    const drawn = greeting({ ...mac256, columns });
    return drawn === undefined ? undefined : stripVTControlCharacters(drawn).split("\n");
  };
  const welcomed = (l: string[]) => l.findIndex((x) => x.includes("Welcome to Pompom!"));

  it("beside the hamster's eyes from 49 columns, in lines no wider than the window", () => {
    const l = lines(49) ?? [];
    // The first line is empty; the art follows, and the welcome is on its fifth line.
    expect(welcomed(l)).toBe(5);
    expect(l[5]).toMatch(/ {4}Welcome to Pompom!$/);
    expect(Math.max(...l.map((x) => [...x].length))).toBeLessThanOrEqual(48);
    expect(l).toHaveLength(12);
  });

  it("below the hamster from 30 to 48 columns", () => {
    for (const columns of [30, 48]) {
      const l = lines(columns) ?? [];
      expect(welcomed(l), `${columns}`).toBe(12);
      expect(l[12]).toBe("Welcome to Pompom!");
      expect(Math.max(...l.map((x) => [...x].length))).toBeLessThanOrEqual(columns);
    }
  });

  it("nowhere under 30", () => {
    expect(lines(29)).toBeUndefined();
  });
});

describe("pompom init greets a person once, on the first notebook", () => {
  let dir: string;
  const ENV = ["HOME", "POMPOM_HOME", "POMPOM_CACHE", "POMPOM_VAULT"];
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pompom-greeting-"));
    for (const k of ENV) saved[k] = process.env[k];
    process.env.HOME = join(dir, "user");
    process.env.POMPOM_HOME = join(dir, "home");
    process.env.POMPOM_CACHE = join(dir, "cache");
    delete process.env.POMPOM_VAULT;
  });
  afterEach(() => {
    for (const k of ENV)
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    rmSync(dir, { recursive: true, force: true });
  });

  async function init(name: string, terminal: Terminal, ...more: string[]) {
    let out = "";
    let err = "";
    const code = await runCli(
      ["init", join(dir, name), "--no-service", ...more],
      { out: (t) => (out += `${t}\n`), err: (t) => (err += `${t}\n`) },
      { cwd: dir, ask: async () => null, terminal },
    );
    expect(code, err).toBe(0);
    expect(existsSync(join(dir, name, "pompom.yaml"))).toBe(true);
    return out;
  }

  it("above init's own lines, then never again", async () => {
    const path = "我的 笔记 with a long name that goes on and on past the width of a window";
    const first = await init(path, mac256);
    expect(stripVTControlCharacters(first)).toMatch(
      /Welcome to Pompom!\n(.*\n){5}\nYour notebook is ready in /,
    );
    expect(first).toContain(path);
    expect(first).toContain("\x1b[");
    expect(await init(path, mac256)).not.toContain("Welcome");
    expect(await init("second", mac256)).not.toContain("Welcome");
  }, 30_000);

  it("never into a pipe or --json", async () => {
    const piped = await init("piped", { ...mac256, tty: false });
    expect(piped.startsWith("Your notebook is ready in ")).toBe(true);
    rmSync(join(dir, "home"), { recursive: true, force: true });
    rmSync(join(dir, "cache"), { recursive: true, force: true });
    expect(JSON.parse(await init("json", mac256, "--json")).made).toBe(true);
  }, 30_000);
});
