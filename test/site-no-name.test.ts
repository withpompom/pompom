import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// withpompom.com is public: no file the site serves or deploys names the user who decides
// (7 December 2026). Dates stay ("decided 23 October 2026"); the user goes. The name is built
// from parts so this file never carries it as a word itself.
const NAME = new RegExp(`\\b${["H", "u"].join("")}(go)?\\b`);
/** The packed model's encoded numbers hold two letters between signs by chance: never words. */
const words = (line: string) => line.replace(/[A-Za-z0-9+/=]{200,}/g, " ");
const root = join(import.meta.dirname, "..");
/** Media, fonts and print files (archive text checked in site-mascot.test.ts): every other file is read as text, so a new kind is never skipped. */
const BINARY = new Set([
  ".stl",
  ".3mf",
  ".zip",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".mp4",
  ".webm",
  ".woff2",
  ".woff",
]);

function textFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return textFiles(path);
    return BINARY.has(extname(name).toLowerCase()) ? [] : [path];
  });
}

describe("the public site names no one", () => {
  it("has no person's name in any text file of site/ or scripts/site/", () => {
    const files = [...textFiles(join(root, "site")), ...textFiles(join(root, "scripts", "site"))];
    expect(files.length).toBeGreaterThan(5);
    const named = files.flatMap((f) =>
      readFileSync(f, "utf8")
        .split("\n")
        .flatMap((line, i) => (NAME.test(words(line)) ? [`${relative(root, f)}:${i + 1}`] : [])),
    );
    expect(named).toEqual([]);
  });

  it("would catch the name in a comment, and not inside another word", () => {
    expect(NAME.test(`/* (${["H", "u"].join("")}, 23 October 2026) */`)).toBe(true);
    expect(NAME.test(`signed by ${["H", "u", "g", "o"].join("")}`)).toBe(true);
    expect(NAME.test(words(`/* ${"abcd".repeat(60)} ${["H", "u"].join("")} */`))).toBe(true);
    expect(NAME.test("Hue, Hub, Shu, Human")).toBe(false);
  });
});
