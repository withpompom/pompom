// Checks a writer's file before labelling, without measuring anything: each case is one eligible
// passage, its lang matches core's passageLang, ids are unique, and intended homes exist.
// Usage: pnpm exec node --import tsx --conditions=source bench/filing-sure/validate.ts <file.json>
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { passageLang } from "../../packages/core/src/filing/meaning.ts";
import { passagesOf } from "../../packages/core/src/filing/passages.ts";
import { parseNoteAlone } from "../../packages/core/src/markdown/parse.ts";

const file = process.argv[2];
if (!file) throw new Error("Give a writer's JSON file.");
const vault = join(import.meta.dirname, "../../fixtures/realistic-vault");
const rows = JSON.parse(readFileSync(file, "utf8")) as {
  id: string;
  lang: string;
  text: string;
  homes?: string[];
}[];
const seen = new Set<string>();
let bad = 0;
for (const r of rows) {
  const problems: string[] = [];
  if (!r.id || seen.has(r.id)) problems.push("missing or repeated id");
  seen.add(r.id);
  const text = `#\n\n${String(r.text).normalize("NFC").replace(/\r\n?/g, "\n").trim()}\n`;
  const found = passagesOf(parseNoteAlone("Daily/2030-01-30.md", text), text).passages;
  if (found.length !== 1) problems.push(`${found.length} passages, need exactly 1`);
  else if (passageLang(found[0]!.text) !== r.lang)
    problems.push(`lang is ${passageLang(found[0]!.text)}, not ${r.lang}`);
  for (const h of r.homes ?? []) if (!existsSync(join(vault, h))) problems.push(`no note ${h}`);
  if (problems.length) {
    bad++;
    console.log(`${r.id}: ${problems.join("; ")}`);
  }
}
console.log(`${rows.length} cases, ${bad} with problems.`);
