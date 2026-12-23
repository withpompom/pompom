// Plain words on screen (5 November 2026): the words we use among ourselves stay off the
// screens. The list is design/README.md's "Words on screen" table, read here, so there is one list.
// This reads the screens' visible text (JSX text, and strings that read as words) in apps/web/src
// and the Settings catalogue, and fails on a listed phrase, naming the words to use instead.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");

/** The table's rows: each phrase not to show, and what to say instead. */
function wordList(): { phrase: string; instead: string }[] {
  const readme = readFileSync(join(ROOT, "design/README.md"), "utf8");
  const section = readme.split("## Words on screen")[1]?.split("\n## ")[0] ?? "";
  const rows: { phrase: string; instead: string }[] = [];
  for (const line of section.split("\n")) {
    const cells = line.split("|").map((c) => c.trim());
    if (cells.length < 4 || !cells[1] || cells[1] === "Not on screen" || /^-+$/.test(cells[1]))
      continue;
    for (const phrase of cells[1].split(","))
      rows.push({ phrase: phrase.trim(), instead: cells[2] ?? "" });
  }
  return rows;
}

/** Exceptions, each with its reason: "file:phrase". */
const ALLOWED: Record<string, string> = {
  "apps/web/src/captureData.ts:token":
    "names a kind of secret found in a capture (a key or token), which is what the person pasted",
};

/** Files that hold no screen text. */
const SKIP = new Set([
  // The registry of keys, read by the keys test, never shown.
  "apps/web/src/pageKeys.ts",
  // The stale-page audit's decided list: function names and kinds of code, never shown.
  "apps/web/src/staleMoveSites.ts",
]);

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* walk(path);
    else yield path;
  }
}

/** Comments blanked, keeping line numbers. */
const uncommented = (src: string) =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");

/**
 * The bits of a file that can reach a screen, with their line, read line by line (no parser:
 * TypeScript 7 has no stable one in JavaScript): strings in double quotes and backticks (single
 * quotes too in .ts, where an apostrophe is never JSX text), and in .tsx the text between tags and
 * lines of text alone. Not read: a string written over several lines, a single-quoted string in
 * .tsx, and a lower-case string of three words or fewer (read as a key, a class or a command name).
 */
function visibleText(file: string, src: string): { line: number; text: string }[] {
  const tsx = file.endsWith(".tsx");
  const strings = tsx
    ? /"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g
    : /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
  const out: { line: number; text: string }[] = [];
  uncommented(src)
    .split("\n")
    .forEach((code, i) => {
      const found = [...code.matchAll(strings)].map((m) => m[0].slice(1, -1));
      if (tsx) {
        for (const m of code.matchAll(/>([^<>{}=;"`]*[A-Za-z][^<>{}=;"`]*)</g))
          found.push(m[1] as string);
        if (/^\s*[A-Za-z][^<>{}=;"`]*$/.test(code)) found.push(code);
      }
      for (const raw of found) {
        const text = raw.replace(/\$\{[^}]*\}/g, " ").trim();
        // Not words for a person: keys, class names, routes and command names (lower case, three
        // words at most, nothing else), and strings with no two words and no capital.
        if (/^[a-z][a-z0-9-]*( [a-z0-9-]+){0,2}$/.test(text)) continue;
        if (!/[A-Za-z] [A-Za-z]/.test(text) && !/^[A-Z]/.test(text)) continue;
        out.push({ line: i + 1, text });
      }
    });
  return out;
}

// The cloud runners are sent no design/ or docs/ (the runner archive builder); the Mac's own suite runs it.
describe.skipIf(!existsSync(join(ROOT, "design/README.md")))(
  "plain words on screen (design/README.md, Words on screen)",
  () => {
    it("reads the list from design/README.md", () => {
      const list = wordList();
      expect(list.length).toBeGreaterThan(10);
      expect(list.map((w) => w.phrase)).toContain("let go");
    });

    it("no screen and no Settings row shows a listed phrase", () => {
      const list = wordList().map((w) => ({
        ...w,
        re: new RegExp(
          `\\b${w.phrase.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&").replace(/ /g, "\\s+")}(s|es)?\\b`,
          "i",
        ),
      }));
      const files = [
        ...walk(join(ROOT, "apps/web/src")),
        join(ROOT, "packages/core/src/settings/catalogue.ts"),
      ].filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
      const misses: string[] = [];
      for (const path of files) {
        const file = relative(ROOT, path);
        if (SKIP.has(file)) continue;
        for (const { line, text } of visibleText(file, readFileSync(path, "utf8")))
          for (const w of list)
            if (w.re.test(text) && !ALLOWED[`${file}:${w.phrase}`])
              misses.push(
                `${file}:${line} shows "${w.phrase}" in "${text.slice(0, 80)}"; instead: ${w.instead}`,
              );
      }
      expect(misses).toEqual([]);
    });
  },
);
