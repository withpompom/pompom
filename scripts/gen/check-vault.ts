// Check fixtures/realistic-vault against its plan, with no model: every planned note is there, every
// planned link is written and points where the plan says, the deliberately missing ones are really
// missing, no file holds a link or tag the plan does not know, file names are safe on macOS, and the
// whole fixture stays under 8 MB.
//
//   pnpm exec tsx scripts/gen/check-vault.ts
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { PlannedNote } from "./plan-vault.ts";

const ROOT = join(import.meta.dirname, "../..");
const VAULT = join(ROOT, "fixtures/realistic-vault");
const plan = JSON.parse(readFileSync(join(ROOT, "fixtures/realistic-vault.plan.json"), "utf8")) as {
  notes: PlannedNote[];
  attachments: string[];
  deliberatelyMissing: Array<{ title: string; from: string }>;
};

const problems: string[] = [];
const problem = (p: string) => {
  if (problems.length < 200) problems.push(p);
};

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}
const files = walk(VAULT).map((f) => relative(VAULT, f));
const fileSet = new Set(files);
const lower = new Map<string, string>();
let bytes = 0;
for (const f of files) {
  bytes += statSync(join(VAULT, f)).size;
  // APFS is case-insensitive by default and ignores Unicode normalisation, so two names that
  // differ only there would be one file.
  const key = f.normalize("NFC").toLowerCase();
  if (lower.has(key)) problem(`Names clash on macOS: ${f} and ${lower.get(key)}`);
  lower.set(key, f);
  for (const part of f.split("/")) {
    if (part.startsWith(".") || /[:\\\0]/.test(part) || Buffer.byteLength(part) > 255) {
      problem(`Unsafe name: ${f}`);
    }
    if (part !== part.normalize("NFC")) problem(`Not NFC: ${f}`);
  }
}

const titles = new Map<string, string>();
for (const f of files) {
  if (f.endsWith(".md")) titles.set(f.slice(f.lastIndexOf("/") + 1, -3).toLowerCase(), f);
}

const WIKILINK = /(!?)\[\[([^\]\n]+?)\]\]/g;
const stripCode = (t: string) => t.replace(/```[\s\S]*?```|`[^`\n]+`/g, "");
let links = 0;
for (const n of plan.notes) {
  if (!fileSet.has(n.path)) {
    problem(`Missing note: ${n.path}`);
    continue;
  }
  const text = readFileSync(join(VAULT, n.path), "utf8");
  const body = stripCode(text);
  const planned = new Set([...n.links.map((l) => l.text), ...n.embeds.map((e) => `![[${e}]]`)]);
  for (const l of n.links) {
    links++;
    if (!text.includes(l.text)) problem(`${n.path}: link not written: ${l.text}`);
    if (l.path === null) {
      if (titles.has(l.target.toLowerCase()))
        problem(`${n.path}: "missing" target exists: ${l.target}`);
    } else if (!fileSet.has(l.path)) {
      problem(`${n.path}: target not found: ${l.path}`);
    } else if (l.heading) {
      const target = readFileSync(join(VAULT, l.path), "utf8");
      const escaped = l.heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (!new RegExp(`^#{1,6} ${escaped}\\s*$`, "m").test(target)) {
        problem(`${n.path}: heading not in ${l.path}: ${l.heading}`);
      }
    }
  }
  for (const m of body.matchAll(WIKILINK)) {
    if (!planned.has(m[0])) problem(`${n.path}: unplanned link ${m[0]}`);
  }
  for (const e of n.embeds) {
    const name = e.replace(/^Attachments\//, "");
    if (!fileSet.has(`Attachments/${name}`)) problem(`${n.path}: picture not found: ${e}`);
  }
  for (const t of n.tags.inline) {
    if (!body.includes(`#${t}`)) problem(`${n.path}: inline tag not written: #${t}`);
  }
  if (n.id && !text.startsWith(`---\nid: ${n.id}\n`))
    problem(`${n.path}: id not first in properties`);
  if (n.id && !/^[0-9a-hjkmnp-tv-z]{10}$/.test(n.id)) problem(`${n.path}: bad id ${n.id}`);
}
const unplannedNotes = files.filter(
  (f) => f.endsWith(".md") && !plan.notes.some((n) => n.path === f),
);
for (const f of unplannedNotes) problem(`Note not in the plan: ${f}`);
for (const m of plan.deliberatelyMissing) {
  if (titles.has(m.title.toLowerCase())) problem(`Deliberately missing note exists: ${m.title}`);
}
if (bytes > 8 * 1024 * 1024) problem(`Fixture is ${bytes} bytes, over 8 MB`);
if (!fileSet.has("pompom.yaml")) problem("No pompom.yaml");

const count = (f: (n: PlannedNote) => boolean) => plan.notes.filter(f).length;
console.log(
  JSON.stringify({
    notes: plan.notes.length,
    en: count((n) => n.lang === "en"),
    zh: count((n) => n.lang === "zh"),
    mixed: count((n) => n.lang === "mixed"),
    private: count((n) => n.private !== false),
    links,
    missingTargets: plan.deliberatelyMissing.length,
    files: files.length,
    megabytes: (bytes / 1024 / 1024).toFixed(2),
  }),
);
if (problems.length > 0) {
  console.log(problems.join("\n"));
  process.exitCode = 1;
} else console.log("All checks pass.");
