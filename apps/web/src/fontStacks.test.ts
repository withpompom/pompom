// Chinese font stacks name Noto CJK both ways (Songti bold question, 30 November 2026, through
// Desk): Linux distributions install "Noto Serif CJK SC" / "Noto Sans CJK SC", Google Fonts
// "Noto Serif SC" / "Noto Sans SC". A stack naming one must name the other too (either order), so
// Linux finds the real face (and its real bold) by name rather than by the system's generic fallback.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const FILES = [
  "apps/web/src/styles.css",
  "apps/web/src/GraphPage.tsx",
  "apps/web/src/mermaid.ts",
  "packages/core/src/graph/print/render.ts",
];

describe("Chinese font stacks name Noto CJK by both names", () => {
  for (const file of FILES)
    test(file, () => {
      // Comments left out first, so a quoted name in one never stands in for the stack's own.
      const text = readFileSync(join(ROOT, file), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1");
      const found: string[] = [];
      // Each stack is one statement (up to its ";"), however many lines it takes.
      for (const stack of text.split(";"))
        for (const kind of ["Serif", "Sans"]) {
          // Every stack naming the Google Fonts name, quoted either way, must name the Linux one.
          if (!new RegExp(`["']Noto ${kind} SC["']`).test(stack)) continue;
          found.push(kind);
          expect(stack, `${file}: a stack with "Noto ${kind} SC"`).toMatch(
            new RegExp(`["']Noto ${kind} CJK SC["']`),
          );
        }
      expect(found.length, `${file} names a Noto SC font`).toBeGreaterThan(0);
    });
});
