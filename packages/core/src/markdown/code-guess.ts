// What an unmarked code block holds, when that is near certain (docs/code-language-guess-plan.md,
// sections 3 and 4; option A, 11 November 2026): a Mermaid diagram by its first word, or a
// language by a rule (JSON, a shebang, `<?php`, `<!DOCTYPE html>`). No detector: none met its
// marks in the spike, so anything less certain is not guessed. The editor's chip and `pompom code
// guess` both ask this module, so they agree.
import { languageOf } from "./code-lines.ts";
import { unsafeMermaid } from "./mermaid-safe.ts";

/** A guess: the word to write after the fence, its name as shown, and which rule found it. */
export interface CodeGuess {
  word: string;
  name: string;
  by: "mermaid" | "json" | "shebang" | "php" | "html";
}

/** Longer than this, a block is not guessed: the rules stay cheap on any block. */
export const MOST_GUESSED = 20_000;

/**
 * The diagram kinds the Mermaid Pompom ships (12) can draw, as a diagram's first word. Checked
 * against Mermaid's own registry by a test in `apps/web` (where Mermaid lives), so an upgrade that
 * adds a kind is noticed. Left out on purpose: `info` (it prints only Mermaid's version), `zenuml`
 * (its plugin is not loaded), and `graph` with no direction (a common word at a line's start).
 */
export const MERMAID_KINDS: readonly string[] = [
  "flowchart",
  "flowchart-elk",
  "sequenceDiagram",
  "classDiagram",
  "classDiagram-v2",
  "stateDiagram",
  "stateDiagram-v2",
  "erDiagram",
  "journey",
  "gantt",
  "pie",
  "quadrantChart",
  "requirementDiagram",
  "gitGraph",
  "C4Context",
  "C4Container",
  "C4Component",
  "C4Dynamic",
  "C4Deployment",
  "mindmap",
  "timeline",
  "sankey",
  "sankey-beta",
  "xychart",
  "xychart-beta",
  "block",
  "block-beta",
  "packet",
  "packet-beta",
  "kanban",
  "architecture",
  "architecture-beta",
  "radar-beta",
  "treemap",
  "treemap-beta",
  "venn-beta",
  "ishikawa",
  "ishikawa-beta",
  "eventmodeling",
  "agentflow-beta",
  "swimlane-beta",
  "treeView-beta",
  "railroad-beta",
  "railroad-ebnf-beta",
  "railroad-abnf-beta",
  "railroad-peg-beta",
  "wardley-beta",
  "cynefin-beta",
  "usecase-beta",
];
const KINDS = new Set(MERMAID_KINDS);
/** `graph` is taken only with its direction: `graph TD`, `graph LR`. */
const GRAPH = /^graph[ \t]+(TB|TD|BT|RL|LR)\b/;

/** The first line that says something: after blank lines, `%%` comments and a `---` front matter. */
function firstWords(lines: readonly string[]): { first: string; more: boolean } | null {
  let i = 0;
  const skip = () => {
    while (i < lines.length && (!lines[i]?.trim() || lines[i]?.trim().startsWith("%%"))) i++;
  };
  skip();
  if (lines[i]?.trim() === "---") {
    for (i++; i < lines.length && lines[i]?.trim() !== "---"; i++);
    if (i >= lines.length) return null;
    i++;
    skip();
  }
  const first = lines[i]?.trim();
  if (!first) return null;
  // A diagram has more than its kind: a lone "pie" or "timeline" is a word, not a chart.
  const more = lines.slice(i + 1).some((l) => l.trim() && !l.trim().startsWith("%%"));
  return { first, more };
}

function mermaid(lines: readonly string[], code: string): CodeGuess | null {
  const found = firstWords(lines);
  if (!found?.more) return null;
  const { first } = found;
  const word = /^[A-Za-z0-9-]+/.exec(first)?.[0] ?? "";
  // The kind as a whole word: "block" is a diagram, "blockchain" is not, and nor is YAML's
  // "timeline:" key.
  const kind =
    KINDS.has(word) && (first.length === word.length || /\s/.test(first[word.length] ?? ""));
  if (!kind && !GRAPH.test(first)) return null;
  // After the kind come words (a direction, a title), never code: `timeline = []` and
  // `packet(...)` are a program's names.
  if (
    /[=()[\]{}]/.test(first.slice(word.length)) ||
    /^\s*[.,:;+\-*/<>!]/.test(first.slice(word.length))
  )
    return null;
  // A diagram the render would keep as code (it loads a picture or changes Mermaid's settings) is
  // not offered as one: the click would leave it code.
  if (unsafeMermaid(code)) return null;
  return { word: "mermaid", name: "Diagram", by: "mermaid" };
}

/** A shebang's program, by the language it runs. */
const SHEBANG: readonly [RegExp, string][] = [
  [/^(?:ba|z|da|k)?sh$/, "bash"],
  [/^python[0-9.]*$/, "python"],
  [/^(?:node|nodejs)$/, "javascript"],
  [/^ruby[0-9.]*$/, "ruby"],
];

function shebang(first: string): string | null {
  const m = /^#!\s*(\S+)(.*)$/.exec(first);
  if (!m) return null;
  let program = (m[1] as string).split("/").pop() as string;
  // `#!/usr/bin/env bash`, `#!/usr/bin/env -S node --flag`.
  if (program === "env") {
    const args = (m[2] as string).trim().split(/\s+/);
    // Only `env name` and `env -S name ...`: any other option may take the next word as its own.
    if (args[0] === "-S") args.shift();
    program = args[0] && !args[0].startsWith("-") && !args[0].includes("=") ? args[0] : "";
  }
  for (const [re, word] of SHEBANG) if (re.test(program)) return word;
  return null;
}

const by = (word: string, rule: CodeGuess["by"]): CodeGuess => ({
  word,
  name: languageOf(word).name,
  by: rule,
});

/**
 * What a code block's text holds, when near certain, or null. The text is the block's lines of
 * code, without its fences; the caller asks only for a closed fence with no word written after it.
 */
export function guessCode(code: string): CodeGuess | null {
  if (code.length > MOST_GUESSED || !code.trim()) return null;
  const lines = code.split(/\r?\n/);
  const diagram = mermaid(lines, code);
  if (diagram) return diagram;
  const text = code.trim();
  const first = (lines.find((l) => l.trim()) ?? "").trim();
  const run = shebang(first);
  if (run) return by(run, "shebang");
  if (/^<\?php\b/i.test(text)) return by("php", "php");
  if (/^<!doctype\s+html\b/i.test(text) || /^<html[\s>]/i.test(text)) return by("html", "html");
  if (text.startsWith("{") || text.startsWith("[")) {
    try {
      const value: unknown = JSON.parse(text);
      if (value !== null && typeof value === "object") return by("json", "json");
    } catch {
      // Not JSON: no guess.
    }
  }
  return null;
}
