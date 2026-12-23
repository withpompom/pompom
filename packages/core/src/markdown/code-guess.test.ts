import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { guessCode, MERMAID_KINDS, MOST_GUESSED } from "./code-guess.ts";

const word = (code: string) => guessCode(code)?.word ?? null;

describe("code guess: Mermaid by its first word (docs/code-language-guess-plan.md, section 3)", () => {
  test("each kind Pompom lists, with something after it, is a diagram", () => {
    for (const kind of MERMAID_KINDS) {
      expect(guessCode(`${kind}\n  a --> b\n`), kind).toEqual({
        word: "mermaid",
        name: "Diagram",
        by: "mermaid",
      });
    }
  });

  test("after blank lines, %% comments and a --- front matter", () => {
    expect(word("\n\n%% the flow\nflowchart LR\n  a --> b")).toBe("mermaid");
    expect(word("---\ntitle: Steps\n---\n\nsequenceDiagram\n  A->>B: hi")).toBe("mermaid");
    // Front matter never closed: not read as a diagram.
    expect(word("---\ntitle: Steps\nsequenceDiagram\n  A->>B: hi")).toBeNull();
  });

  test("graph only with its direction; info, zenuml and a lone kind are not offered", () => {
    expect(word("graph TD\n  a --> b")).toBe("mermaid");
    expect(word("graph LR;\n  a --> b")).toBe("mermaid");
    expect(word("graph\n  a --> b")).toBeNull();
    expect(word("graph of the week\nmore")).toBeNull();
    expect(word("info\nshowInfo")).toBeNull();
    expect(word("zenuml\n  A.method()")).toBeNull();
    expect(word("pie")).toBeNull();
    expect(word("timeline\n%% nothing more")).toBeNull();
  });

  test("the kind is a whole word: blockchain and pies are not diagrams", () => {
    expect(word("blockchain\n  height: 10")).toBeNull();
    expect(word("pies are good\nyes")).toBe(null);
    expect(word('pie title Pets\n  "Dogs" : 386')).toBe("mermaid");
    // A program's names are code: assignments and calls.
    expect(word("timeline = []\ntimeline.append(2026)")).toBeNull();
    expect(word('packet = IP(dst="example.com")\nsend(packet)')).toBeNull();
    expect(word("block.height\nmore")).toBeNull();
    expect(word("graph TD;\n  a --> b")).toBe("mermaid");
    // A YAML key named like a kind is YAML.
    expect(word("timeline:\n  - start: 2024")).toBeNull();
    expect(word("block: 3\npacket: 4")).toBeNull();
  });

  test("a diagram the render would keep as code is not offered", () => {
    expect(word('flowchart LR\n  a --> b\n  click a href "https://example.com"')).toBeNull();
    expect(word("%%{init: {'theme':'dark'}}%%\nflowchart LR\n  a --> b")).toBeNull();
    expect(word("---\nconfig:\n  maxEdges: 9999\n---\nflowchart LR\n  a --> b")).toBeNull();
  });
});

describe("code guess: the near-certain rules", () => {
  test("JSON that is an object or an array", () => {
    expect(guessCode('{\n  "a": 1,\n  "b": [true, null]\n}')).toEqual({
      word: "json",
      name: "JSON",
      by: "json",
    });
    expect(word("[1, 2, 3]")).toBe("json");
    expect(word('"just a string"')).toBeNull();
    expect(word("42")).toBeNull();
    expect(word("{ not: json }")).toBeNull();
    expect(word("[a link](https://example.com)")).toBeNull();
  });

  test("a shebang names the language it runs", () => {
    expect(word("#!/bin/bash\necho hi")).toBe("bash");
    expect(word("#!/bin/sh\necho hi")).toBe("bash");
    expect(word("#!/usr/bin/env zsh\necho hi")).toBe("bash");
    expect(word("#!/usr/bin/env python3\nprint(1)")).toBe("python");
    expect(word("#!/usr/bin/env -S node --no-warnings\nconsole.log(1)")).toBe("javascript");
    expect(word("#!/usr/bin/ruby\nputs 1")).toBe("ruby");
    expect(word("#!/usr/bin/env lua\nprint(1)")).toBeNull();
    expect(word("#!/usr/bin/perl\nprint 1")).toBeNull();
    // An env option that takes the next word: no guess.
    expect(word("#!/usr/bin/env -S -u python3 ruby\nputs 1")).toBeNull();
    expect(word("#!/usr/bin/env FOO=1 python3\nprint(1)")).toBeNull();
    // fish and csh are shells, but not Bash.
    expect(word("#!/usr/bin/env fish\necho hi")).toBeNull();
    expect(word("#!/bin/tcsh\necho hi")).toBeNull();
  });

  test("<?php and an HTML page", () => {
    expect(guessCode("<?php\necho 'hi';")?.name).toBe("PHP");
    expect(word("<!DOCTYPE html>\n<html><body></body></html>")).toBe("html");
    expect(word('<html lang="en">\n<body></body>\n</html>')).toBe("html");
    expect(word("<div>alone</div>")).toBeNull();
  });

  test("empty, blank and longer than the limit: no guess", () => {
    expect(word("")).toBeNull();
    expect(word("  \n\t\n")).toBeNull();
    expect(word(`[${"1,".repeat(MOST_GUESSED / 2)}1]`)).toBeNull();
  });
});

describe("code guess: the regression set (fixtures/code-guess)", () => {
  const root = join(import.meta.dirname, "../../../../fixtures/code-guess");

  test("never a wrong word on the 380 snippets of known languages", () => {
    let right = 0;
    for (const lang of readdirSync(join(root, "guess")))
      for (const f of readdirSync(join(root, "guess", lang))) {
        const g = word(readFileSync(join(root, "guess", lang, f), "utf8"));
        if (g === null) continue;
        expect(g, `${lang}/${f}`).toBe(lang);
        right++;
      }
    // The rules find some (JSON, HTML, PHP, shebangs): the spike counted 22.
    expect(right).toBeGreaterThanOrEqual(15);
  });

  test("never a guess on the 300 blocks that must stay unmarked", () => {
    const given = readdirSync(join(root, "none")).filter(
      (f) => word(readFileSync(join(root, "none", f), "utf8")) !== null,
    );
    expect(given).toEqual([]);
  });
});
