// Code blocks as the editor and the render both draw them (docs/code-and-pictures-plan.md, section
// 3): the language's usual name, whatever alias was written (item 1), and the hanging indent of a
// wrapped line (item 5), whose wrapped part starts two characters past where the line's own words
// start, so it is not read as a line of its own. Both give each line of code the same class.

/** The deepest indent told apart, in characters; deeper lines hang from there. */
export const MOST_HANG = 16;

/** How many characters a line's leading spaces and tabs take, a tab reaching the next fourth. */
export function hangOf(line: string): number {
  let col = 0;
  for (const c of line) {
    if (c === " ") col++;
    else if (c === "\t") col += 4 - (col % 4);
    else break;
  }
  return Math.min(col, MOST_HANG);
}

/** The languages offered: the name shown, and the name written after the fence. */
export const LANGUAGES: readonly { name: string; word: string }[] = [
  { name: "Plain text", word: "" },
  { name: "Bash", word: "bash" },
  { name: "C", word: "c" },
  { name: "C++", word: "cpp" },
  { name: "C#", word: "csharp" },
  { name: "CSS", word: "css" },
  { name: "Go", word: "go" },
  { name: "HTML", word: "html" },
  { name: "Java", word: "java" },
  { name: "JavaScript", word: "javascript" },
  { name: "JSON", word: "json" },
  { name: "Kotlin", word: "kotlin" },
  { name: "Markdown", word: "markdown" },
  // A diagram, drawn once the cursor leaves the block (10 November 2026).
  { name: "Mermaid", word: "mermaid" },
  { name: "PHP", word: "php" },
  { name: "Python", word: "python" },
  { name: "Ruby", word: "ruby" },
  { name: "Rust", word: "rust" },
  { name: "SQL", word: "sql" },
  { name: "Swift", word: "swift" },
  { name: "TypeScript", word: "typescript" },
  { name: "YAML", word: "yaml" },
];

/** Other names people write, by the usual one. */
const ALIASES: Record<string, string> = {
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
  shellsession: "bash",
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  h: "c",
  cs: "csharp",
  "c#": "csharp",
  golang: "go",
  htm: "html",
  xhtml: "html",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  jsonc: "json",
  json5: "json",
  kt: "kotlin",
  kts: "kotlin",
  md: "markdown",
  py: "python",
  python3: "python",
  py3: "python",
  rb: "ruby",
  rs: "rust",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  yml: "yaml",
  text: "",
  txt: "",
  plain: "",
  plaintext: "",
};

/** Names for languages not in the list, as they are usually written. */
const OTHER: Record<string, string> = {
  diff: "Diff",
  dockerfile: "Dockerfile",
  docker: "Dockerfile",
  ini: "INI",
  toml: "TOML",
  xml: "XML",
  svg: "SVG",
  graphql: "GraphQL",
  lua: "Lua",
  perl: "Perl",
  r: "R",
  scala: "Scala",
  dart: "Dart",
  elixir: "Elixir",
  haskell: "Haskell",
  powershell: "PowerShell",
  ps1: "PowerShell",
  objc: "Objective-C",
  "objective-c": "Objective-C",
  latex: "LaTeX",
  tex: "LaTeX",
  makefile: "Makefile",
  make: "Makefile",
  nginx: "Nginx",
  scss: "SCSS",
  less: "Less",
  vue: "Vue",
  svelte: "Svelte",
  zig: "Zig",
  nix: "Nix",
  matlab: "MATLAB",
  julia: "Julia",
  clojure: "Clojure",
  erlang: "Erlang",
  ocaml: "OCaml",
  fsharp: "F#",
  vb: "Visual Basic",
  asm: "Assembly",
  wasm: "WebAssembly",
  csv: "CSV",
  http: "HTTP",
  regex: "Regex",
  protobuf: "Protocol Buffers",
  proto: "Protocol Buffers",
  terraform: "Terraform",
  hcl: "HCL",
};

/** The language word written after a fence, its usual word ("" for plain text), and its name. */
export function languageOf(written: string): { word: string; name: string } {
  const raw = written.trim().toLowerCase();
  const word = Object.hasOwn(ALIASES, raw) ? (ALIASES[raw] as string) : raw;
  const listed = LANGUAGES.find((l) => l.word === word);
  if (listed) return { word, name: listed.name };
  return { word, name: (Object.hasOwn(OTHER, word) ? OTHER[word] : undefined) ?? written.trim() };
}
