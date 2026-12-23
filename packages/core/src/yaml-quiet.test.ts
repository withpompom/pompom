// YAML warnings quote a note's own words, and the yaml package sends them to process.emitWarning:
// stderr and the service's log, a route the Private rule does not list (5 December 2026). Core reads
// YAML only through yaml-quiet.ts, where warnings are silent and errors still throw.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { parseNote, propertiesOnly } from "./markdown/parse.ts";
import { parse, parseDocument } from "./yaml-quiet.ts";

const SECRET = "the secret meeting with Ana";
// An unresolved tag and a collection used as a key: both make the yaml package warn with the text.
const NOTE = `---\ntags: [private]\nplan: !unknowntag ${SECRET}\n---\n\nBody.\n`;
const KEYED = `? [${SECRET}]\n: 1\n`;

describe("YAML read in core never writes a note's words to stderr", () => {
  afterEach(() => vi.restoreAllMocks());
  const watch = () => {
    const warned = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    const said = vi.spyOn(console, "warn").mockImplementation(() => {});
    return () => [...warned.mock.calls, ...said.mock.calls].map((c) => String(c[0]));
  };

  test("an unresolved tag in a private note: the note parses, nothing is written", () => {
    const seen = watch();
    const note = parseNote("Private/plan.md", NOTE);
    expect(note.properties.plan).toBe(SECRET);
    expect(propertiesOnly(NOTE).plan).toBe(SECRET);
    expect(seen()).toEqual([]);
  });

  test("yaml's own debugging switches (LOG_TOKENS, LOG_STREAM) print nothing of a note (Codex's review)", () => {
    const seen = watch();
    const printed = vi.spyOn(console, "log").mockImplementation(() => {});
    const dumped = vi.spyOn(console, "dir").mockImplementation(() => {});
    process.env.LOG_TOKENS = "1";
    process.env.LOG_STREAM = "1";
    try {
      expect(parseNote("Private/plan.md", NOTE).properties.plan).toBe(SECRET);
      process.env.LOG_TOKENS = "1";
      process.env.LOG_STREAM = "1";
      parseDocument(`plan: ${SECRET}\n`).toJS();
    } finally {
      delete process.env.LOG_TOKENS;
      delete process.env.LOG_STREAM;
    }
    expect([...printed.mock.calls, ...dumped.mock.calls, ...seen().map((s) => [s])]).toEqual([]);
  });

  test("parse, parseDocument and its values: silent on warnings, and errors still throw", () => {
    const seen = watch();
    parse(`plan: !unknowntag ${SECRET}\n`);
    parseDocument(`plan: !unknowntag ${SECRET}\n`).toJS();
    parseDocument(KEYED).toJS();
    parse(KEYED, (_k, v) => v);
    expect(seen()).toEqual([]);
    expect(() => parse("a: [unclosed\n")).toThrow();
  });

  test("no file in core imports the yaml package except yaml-quiet.ts", () => {
    const src = import.meta.dirname;
    const bare: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && name !== "yaml-quiet.ts")
          if (
            /from\s+["']yaml["']|require\(["']yaml["']\)|import\(["']yaml["']\)/.test(
              readFileSync(p, "utf8"),
            )
          )
            bare.push(p.slice(src.length + 1));
      }
    };
    walk(src);
    expect(bare).toEqual([]);
  });
});
