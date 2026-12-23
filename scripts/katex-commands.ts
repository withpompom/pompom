// Writes apps/web/src/live/katexCommands.ts: every command the installed KaTeX knows, for the maths
// preview's "did you mean" (docs/code-and-pictures-plan.md, section 4, item 2). Run it again when
// KaTeX is updated: `pnpm exec tsx scripts/katex-commands.ts`. A unit test checks the list still
// matches the installed KaTeX.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const web = join(import.meta.dirname, "..", "apps", "web");
const require = createRequire(join(web, "package.json"));
const katex = require("katex") as typeof import("katex") & {
  __parse(tex: string, settings: object): unknown;
};
const source = readFileSync(
  join(dirname(require.resolve("katex/package.json")), "dist", "katex.js"),
  "utf8",
);

const names = new Set<string>();
for (const m of source.matchAll(/["']\\\\([A-Za-z]+)["']/g)) names.add(m[1] as string);
const known = [...names]
  .filter((name) => {
    try {
      katex.__parse(`\\${name}{a}{b}{c}`, { strict: "ignore" });
      return true;
    } catch (e) {
      return !/Undefined control sequence/.test((e as Error).message);
    }
  })
  .sort();

const lines: string[] = [];
let line = "";
for (const name of known) {
  const word = `${JSON.stringify(name)}, `;
  if (line.length + word.length > 98) {
    lines.push(line.trimEnd());
    line = "";
  }
  line += word;
}
if (line) lines.push(line.trimEnd());

writeFileSync(
  join(web, "src", "live", "katexCommands.ts"),
  `// Every command KaTeX ${katex.version} knows, without its backslash, for the maths preview's "did you
// mean". Written by scripts/katex-commands.ts; run it again when KaTeX is updated.
export const KATEX_VERSION = ${JSON.stringify(katex.version)};
export const KATEX_COMMANDS: readonly string[] = [
${lines.map((l) => `  ${l}`).join("\n")}
];
`,
);
console.log(`${known.length} commands`);
