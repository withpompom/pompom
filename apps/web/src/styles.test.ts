import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

// A brace lost in a merge once made browsers drop every rule after it (25 October 2026): the
// stylesheet's braces must pair, outside comments and strings.
test("the stylesheet's braces pair, so no rule swallows the ones after it", () => {
  const css = readFileSync(join(import.meta.dirname, "styles.css"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
  let depth = 0;
  let line = 1;
  for (const c of css) {
    if (c === "\n") line++;
    if (c === "{") depth++;
    if (c === "}") depth--;
    expect(depth, `a closing brace with nothing open, near line ${line}`).toBeGreaterThanOrEqual(0);
  }
  expect(depth, "a rule left open").toBe(0);
});

// An echoed task's tick was drawn as a data: picture, which the app's policy refuses (img-src
// 'self', packages/server/src/server.ts): every ticked echo showed an ink box with no tick, read as
// empty (5 December 2026). A stylesheet loads no data: picture; fonts may be (font-src data:).
test("no stylesheet draws a data: picture, which the page's own policy refuses", () => {
  for (const name of readdirSync(import.meta.dirname).filter((f) => f.endsWith(".css"))) {
    const css = readFileSync(join(import.meta.dirname, name), "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    const refused = [...css.matchAll(/url\(\s*["']?data:([^;,"')]*)/g)]
      .map((m) => m[1] ?? "")
      .filter((type) => !type.startsWith("font/") && !type.startsWith("application/font"));
    expect(refused, `${name} has a data: picture the page cannot load`).toEqual([]);
  }
});

// A screen reader's words showed in the top bar, as their rule held only inside notes, the search
// panel and the capture card (18 December 2026).
test("words for a screen reader alone are hidden everywhere, by one rule", () => {
  const css = readFileSync(join(import.meta.dirname, "styles.css"), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
  const rules = [...css.matchAll(/([^{}]*\.sr-only[^{}]*)\{/g)].map((m) => (m[1] ?? "").trim());
  expect(rules).toEqual([".sr-only.sr-only"]);
});
