// propertiesOnly reads a note's properties exactly as parseNote does, from the property block alone
// (28 November 2026: Echoes parsed every note whole to learn who made it).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parseNote, propertiesOnly } from "./parse.ts";

const CASES = [
  "",
  "No properties.\n",
  "---\ncreated_by: Claude\n---\n\nText.\n",
  "---\r\ncreated_by: you\r\n---\r\nText\r\n",
  "---   \ntitle: Trailing spaces on the fence\n---\t\nText\n",
  "---\n---\nEmpty block.\n",
  "---\ncreated_by: Claude\n---",
  "---\nnot closed: true\n\nText\n",
  "----\na: 1\n----\nFour dashes are a rule.\n",
  "---\n- a list\n- not a map\n---\nText\n",
  "---\njust a string\n---\n",
  "---\nbad: [unclosed\n---\nText\n",
  "---\ncreated_by: you\ncreated_by: Claude\n---\nDuplicate keys (Stream C's review)\n",
  "---\na: 1\n--- not a fence\nb: 2\n---\nText\n",
  "Text first\n---\na: 1\n---\n",
  " ---\na: 1\n---\nIndented fence\n",
  "---\ntags: [a, b]\naliases:\n  - x\n---\n# Heading\n\n---\n\nA rule after.\n",
  "---\ncafé: é\n---\nNFC\n",
  '---\nquote: "---"\n---\n',
  "﻿---\na: 1\n---\nWith a byte order mark\n",
];

it("gives the properties parseNote gives, for every kind of property block", () => {
  for (const text of CASES)
    expect(propertiesOnly(text), JSON.stringify(text)).toEqual(parseNote("x.md", text).properties);
});

it("gives the properties parseNote gives for every note of the sample vault", () => {
  const root = join(import.meta.dirname, "../../../../fixtures");
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((n) => {
      const p = join(d, n);
      return statSync(p).isDirectory() ? walk(p) : p.endsWith(".md") ? [p] : [];
    });
  const files = walk(root);
  expect(files.length).toBeGreaterThan(20);
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    expect(propertiesOnly(text), f).toEqual(parseNote("x.md", text).properties);
  }
});
