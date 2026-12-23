// What Pompom Capture copies stays on this Mac (decided 8 December 2026): every clipboard write in
// apps/capture/main.swift is prepared for this Mac only, so Universal Clipboard never offers a
// capture Pompom copies to the user's other devices. No macOS call reads that option back, and
// the other side needs a second device, so this reads the source: the one write, prepared
// current-host-only before it, and data set on a pasteboard item, never straight on a pasteboard.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const MAIN = join(import.meta.dirname, "../../../../../apps/capture/main.swift");

/**
 * Swift source with comments taken out and every string literal emptied, so neither words in a
 * comment nor a string's contents count as code, and braces outside them balance. Block comments
 * nest in Swift; strings may be multi-line (""") and hold interpolations, whose code is kept out too.
 */
function codeOnly(src: string): string {
  let out = "";
  let i = 0;
  while (i < src.length) {
    if (src.startsWith("//", i)) {
      while (i < src.length && src[i] !== "\n") i++;
    } else if (src.startsWith("/*", i)) {
      let depth = 0;
      do {
        if (src.startsWith("/*", i)) {
          depth++;
          i += 2;
        } else if (src.startsWith("*/", i)) {
          depth--;
          i += 2;
        } else i++;
      } while (depth > 0 && i < src.length);
      out += " ";
    } else if (src[i] === '"') {
      const close = src.startsWith('"""', i) ? '"""' : '"';
      i += close.length;
      while (i < src.length && !src.startsWith(close, i)) i += src[i] === "\\" ? 2 : 1;
      i += close.length;
      out += '""';
    } else out += src[i++];
  }
  return out;
}

/** The body of `func name(`, from its opening brace to the brace that closes it. */
function body(code: string, name: string): string {
  const at = code.indexOf(`func ${name}(`);
  expect(at, `func ${name} is in main.swift`).toBeGreaterThan(-1);
  const open = code.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === "{") depth++;
    else if (code[i] === "}" && --depth === 0) return code.slice(open, i + 1);
  }
  throw new Error(`func ${name} never closes`);
}

const count = (s: string, re: RegExp) => s.match(new RegExp(re.source, "g"))?.length ?? 0;
const WRITE = /\.writeObjects\s*\(/;
const HOST_ONLY =
  /\.prepareForNewContents\s*\(\s*with:\s*\[?\s*(?:NSPasteboard\.ContentsOptions)?\.currentHostOnly\s*\]?\s*\)/;

describe("Pompom Capture's copies stay on this Mac", () => {
  const code = codeOnly(readFileSync(MAIN, "utf8"));

  test("the clipboard is written in one place, prepared for this Mac only first", () => {
    expect(count(code, WRITE)).toBe(1);
    expect(count(code, /\.prepareForNewContents\s*\(/)).toBe(1);
    const copy = body(code, "copyToClipboard");
    const prepared = copy.search(HOST_ONLY);
    expect(prepared, "prepared current-host-only in copyToClipboard").toBeGreaterThan(-1);
    expect(copy.search(WRITE)).toBeGreaterThan(prepared);
  });

  test("nothing clears, declares or sets a pasteboard any other way", () => {
    expect(code).not.toMatch(/\.clearContents\s*\(/);
    expect(code).not.toMatch(/\.declareTypes\s*\(/);
    // Data goes onto the one NSPasteboardItem in copyToClipboard, whatever a pasteboard is called.
    const setters = [...code.matchAll(/([\w.]+)\s*\.\s*set(?:Data|String|PropertyList)\s*\(/g)];
    expect(setters.map((m) => m[1])).toEqual(setters.map(() => "item"));
    expect(count(code, /\bNSPasteboardItem\s*\(/)).toBe(1);
  });

  test("comments and strings never count as code", () => {
    expect(codeOnly('// a/*b\nlet x = 1 /* c /* d */ e */ let s = "f // g { \\" h"')).toBe(
      '\nlet x = 1   let s = ""',
    );
    expect(codeOnly('let m = """\nwriteObjects(\n"""\nz')).toBe('let m = ""\nz');
  });
});
