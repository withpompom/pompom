// A measurement only. No model, no acceptance, no writes outside this bench's copy and report.
// See filing-sure/README.md for what it measures and the test sets.
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { LOOK_BACK_DAYS } from "../packages/core/src/filing/feature.ts";
import { passageLang } from "../packages/core/src/filing/meaning.ts";
import { type Passage, passagesOf } from "../packages/core/src/filing/passages.ts";
import { addDays, planFiling, receivers, topicsOf } from "../packages/core/src/filing/plan.ts";
import { destinationsOf, type Evidence } from "../packages/core/src/filing/signals.ts";
import { FilingStore } from "../packages/core/src/filing/store.ts";
import { parseNoteAlone } from "../packages/core/src/markdown/parse.ts";
import { classifyNote, readPolicy } from "../packages/core/src/privacy/classify.ts";
import { SearchIndex } from "../packages/core/src/search/store.ts";
import { Vault } from "../packages/core/src/vault/vault.ts";
import { VaultWriter } from "../packages/core/src/write/writer.ts";
import {
  DIRECTIONS,
  type Direction,
  directionOf,
  KINDS,
  type Kind,
  kindOf,
  LANGS,
  type Lang,
  verdict,
} from "./filing-sure/measure.ts";

interface Case {
  id: string;
  lang: "en" | "zh" | "mixed";
  text: string;
  labels: string[];
  example?: true;
}

function readCases(path: string): Case[] {
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(raw) || !raw.length)
    throw new Error(
      "No settled cases. Use --cases bench/filing-sure/examples.json for the smoke run.",
    );
  const ids = new Set<string>();
  for (const c of raw) {
    if (
      !c ||
      typeof c.id !== "string" ||
      !c.id ||
      ids.has(c.id) ||
      typeof c.text !== "string" ||
      !c.text.trim() ||
      !["en", "zh", "mixed"].includes(c.lang) ||
      !Array.isArray(c.labels) ||
      c.labels.some(
        (p: unknown) =>
          typeof p !== "string" ||
          !p.endsWith(".md") ||
          isAbsolute(p) ||
          p.split(/[\\/]/).includes(".."),
      ) ||
      new Set(c.labels).size !== c.labels.length ||
      (c.example !== undefined && c.example !== true)
    )
      throw new Error("Invalid case, duplicate id or invalid label path.");
    ids.add(c.id);
  }
  if (raw.some((c) => c.example) && !raw.every((c) => c.example))
    throw new Error("Examples must stay separate from the measured set.");
  return raw as Case[];
}

/** No links out of the fixture copy, hidden caches or git history. */
function fixtureFiles(root: string): string[] {
  const files: string[] = [];
  function walk(dir: string) {
    for (const entry of readdirSync(dir).sort()) {
      if (entry.startsWith(".")) continue;
      const path = join(dir, entry);
      const st = lstatSync(path);
      if (st.isSymbolicLink()) throw new Error(`Fixture contains a symbolic link: ${path}`);
      if (st.isDirectory()) walk(path);
      else if (st.isFile()) files.push(relative(root, path));
    }
  }
  walk(root);
  return files;
}

interface Placed {
  c: Case;
  from: string;
  p: Passage;
}
interface Measured {
  caseId: string;
  from: string;
  to: string;
  also: boolean;
  kind: Kind;
  lang: Lang;
  direction: Direction;
  right: boolean;
  evidence: Evidence[];
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      cases: { type: "string" },
      small: { type: "boolean" },
      work: { type: "string" },
      json: { type: "string" },
    },
  });
  if (positionals.length > 1) throw new Error("Give at most one synthetic fixture vault.");
  const source = realpathSync(
    positionals[0] ?? join(import.meta.dirname, "../fixtures/realistic-vault"),
  );
  const casesPath = resolve(values.cases ?? join(import.meta.dirname, "filing-sure/cases.json"));
  const original = readCases(casesPath);
  const files = fixtureFiles(source);
  const notes = files.filter((p) => p.endsWith(".md") && !p.startsWith(`Daily${sep}`));
  for (const c of original)
    for (const label of c.labels)
      if (!notes.includes(label)) throw new Error(`Missing destination for ${c.id}: ${label}`);
  // Never overwrite a supplied folder. Each retained run gets a new child of --work.
  // Resolve through the nearest existing ancestor before creating anything: even a refused
  // --work inside the source must leave that source unchanged.
  const requested = resolve(values.work ?? tmpdir());
  let ancestor = requested;
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  const parent = resolve(realpathSync(ancestor), relative(ancestor, requested));
  if (parent === source || parent.startsWith(source + sep))
    throw new Error("--work must be outside the source fixture.");
  const output = values.json ? resolve(values.json) : undefined;
  if (
    output &&
    (existsSync(output) ||
      realpathSync(dirname(output)) === source ||
      realpathSync(dirname(output)).startsWith(source + sep))
  )
    throw new Error("--json needs a new file outside the source fixture.");
  if (values.work) mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, "pompom-filing-sure-"));
  const root = join(dir, "vault");
  const cache = join(dir, "cache");
  let index: SearchIndex | undefined;
  let writer: VaultWriter | undefined;
  try {
    const counts = new Map<string, number>();
    for (const c of original)
      for (const label of c.labels) counts.set(label, (counts.get(label) ?? 0) + 1);
    const ranked = [...notes].sort(
      (a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || (a < b ? -1 : 1),
    );
    const kept = new Set(values.small ? ranked.slice(0, 30) : notes);
    const cases = original.map((c) => ({ ...c, labels: c.labels.filter((p) => kept.has(p)) }));
    mkdirSync(root);
    mkdirSync(cache);
    for (const file of files) {
      // The source's historical days are not part of this experiment.
      if (file.startsWith(`Daily${sep}`) || (file.endsWith(".md") && !kept.has(file))) continue;
      mkdirSync(dirname(join(root, file)), { recursive: true });
      cpSync(join(source, file), join(root, file), { errorOnExist: true, force: false });
    }
    mkdirSync(join(root, "Daily"));
    const today = "2030-01-30";
    const dayCount = Math.min(LOOK_BACK_DAYS, Math.max(1, Math.ceil(cases.length / 10)));
    const groups: Case[][] = Array.from({ length: dayCount }, () => []);
    for (const [i, c] of cases.entries()) groups[i % dayCount]?.push(c);
    const placed = new Map<string, Placed>();
    for (const [i, group] of groups.entries()) {
      const offset = dayCount === 1 ? 0 : Math.round((i * (LOOK_BACK_DAYS - 1)) / (dayCount - 1));
      const from = `Daily/${addDays(today, -offset)}.md`;
      let text = "";
      const spans = group.map((c) => {
        // An empty level-one heading resets the previous case's heading context.
        text += "#\n\n";
        const start = text.length;
        text += c.text.normalize("NFC").replace(/\r\n?/g, "\n").trim();
        const end = text.length;
        text += "\n\n";
        return { c, start, end };
      });
      const parsed = passagesOf(parseNoteAlone(from, text), text);
      if (parsed.duplicateIds.length) throw new Error(`Duplicate block ids in ${from}`);
      for (const { c, start, end } of spans) {
        const found = parsed.passages.filter((p) => p.start >= start && p.end <= end);
        if (found.length !== 1)
          throw new Error(
            `${c.id}: expected one eligible passage, found ${found.length}; split the case or repair its Markdown.`,
          );
        const p = found[0] as Passage;
        if (p.blockId) throw new Error(`${c.id}: bench cases must not supply block ids.`);
        if (passageLang(p.text) !== c.lang)
          throw new Error(`${c.id}: lang must be ${passageLang(p.text)} for its parsed passage.`);
        placed.set(`${from}:${p.pos}`, { c, from, p });
      }
      if (parsed.passages.length !== group.length) throw new Error(`Unmatched passages in ${from}`);
      writeFileSync(join(root, from), text, { flag: "wx" });
    }
    const vault = new Vault(root);
    const policy = readPolicy(vault);
    if (policy.tags === null)
      throw new Error("The fixture needs valid pompom.yaml privacy settings.");
    index = new SearchIndex(vault, cache, { emoji: false });
    index.sync();
    writer = new VaultWriter(vault, cache);
    const store = new FilingStore(writer.records.db);
    // Intentionally no meaning dependency: no finder, embedder or model is constructed.
    const plan = planFiling(
      { index, writer, store, policy },
      { today, now: Date.UTC(2030, 0, 30, 12), lookBack: LOOK_BACK_DAYS },
    );
    const topics = topicsOf(index, (path) => {
      try {
        return readFileSync(join(root, path), "utf8");
      } catch {
        return undefined;
      }
    });
    const receive = receivers(
      index,
      (path) => parseNoteAlone(path, readFileSync(join(root, path), "utf8")).properties,
    );
    const measured: Measured[] = [];
    // Offers that need their own answer (a link with too little support): not sure, so outside the
    // bar and the false offers, reported beside them for information.
    const oneByOne: Measured[] = [];
    for (const suggestion of plan.suggestions) {
      if (suggestion.maybe) throw new Error("Meaning unexpectedly offered a suggestion.");
      const match = placed.get(`${suggestion.from}:${suggestion.pos}`);
      if (!match) throw new Error("The planner offered an unlabelled passage.");
      const { c, p, from } = match;
      const privateDay =
        classifyNote(from, readFileSync(join(root, from), "utf8"), policy) !== "public" ||
        index.privacyOf(from) !== "public";
      // Recover structured evidence, not the card's prose. Fresh days have no prior answers or embeds.
      const found = destinationsOf(
        p,
        from,
        topics,
        (path) => {
          const r = receive(path);
          return r.ok && (!privateDay || r.privacy === "private");
        },
        (path) => {
          const r = receive(path);
          return r.ok && (!privateDay || r.privacy === "private");
        },
      );
      if (!found.to || found.tied.length)
        throw new Error("A tied passage unexpectedly became sure.");
      const candidates = [found.to, ...found.also];
      for (const [n, offer] of [suggestion, ...suggestion.also].entries()) {
        const candidate = candidates.find((c) => c.path === offer.to);
        if (!candidate)
          throw new Error("The planner offered a destination without signal evidence.");
        if (candidate.sure === Boolean(offer.oneByOne))
          throw new Error("The planner's one-by-one mark disagrees with the signals.");
        (offer.oneByOne ? oneByOne : measured).push({
          caseId: c.id,
          from,
          to: offer.to,
          also: n > 0,
          kind: kindOf(candidate),
          lang: c.lang,
          direction: directionOf(p.text, readFileSync(join(root, offer.to), "utf8")),
          right: c.labels.includes(offer.to),
          evidence: candidate.evidence,
        });
      }
    }
    // The bar is judged per kind and passage language (nine cells, Day-first plan item 13); the
    // exact directions (passage > note) are reported beside them for information only.
    const cells = KINDS.flatMap((kind) =>
      LANGS.map((lang) => {
        const rows = measured.filter((r) => r.kind === kind && r.lang === lang);
        return { kind, lang, ...verdict(kind, rows.filter((r) => r.right).length, rows.length) };
      }),
    );
    const byDirection = KINDS.flatMap((kind) =>
      DIRECTIONS.map((direction) => {
        const rows = measured.filter((r) => r.kind === kind && r.direction === direction);
        return {
          kind,
          direction,
          ...verdict(kind, rows.filter((r) => r.right).length, rows.length),
        };
      }),
    );
    const offered = new Set(measured.map((r) => r.caseId));
    const falseOffers = cases.filter((c) => !c.labels.length && offered.has(c.id)).map((c) => c.id);
    const missed = cases.filter((c) => c.labels.length && !offered.has(c.id)).map((c) => c.id);
    const report = {
      examples: cases.every((c) => c.example),
      source,
      casesPath,
      small: Boolean(values.small),
      meaning: false,
      confidence: 0.9,
      interval: "two-sided Wilson",
      today,
      lookBack: LOOK_BACK_DAYS,
      destinationNotes: kept.size,
      passages: cases.length,
      days: plan.days,
      labelsRemovedBySmall: original.reduce(
        (n, c, i) => n + c.labels.length - (cases[i]?.labels.length ?? 0),
        0,
      ),
      cells,
      byDirection,
      suggestions: measured,
      falseOffers,
      oneByOne,
      missed,
      nowherePassages: cases.filter((c) => !c.labels.length).length,
      labelledPassages: cases.filter((c) => c.labels.length).length,
      tiedPassages: plan.questions.length,
      ...(values.work ? { work: dir } : {}),
    };
    const pct = (n: number | null) => (n === null ? "-" : `${(100 * n).toFixed(2)}%`);
    console.log(
      `${report.examples ? "EXAMPLES ONLY, not release evidence. " : ""}${cases.length} passages, ${kept.size} destination notes, ${plan.days.length} days; meaning off.`,
    );
    console.log(
      "| Kind | Passage language | Made | Right | Rate | Lower 90% | Bar | Minimum n | Result |\n| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
    );
    for (const c of cells)
      console.log(
        `| ${c.kind} | ${c.lang} | ${c.made} | ${c.right} | ${pct(c.rate)} | ${pct(c.lower90)} | ${pct(c.bar)} | ${c.minimum} | ${c.status} |`,
      );
    console.log(
      `False offers: ${falseOffers.length}/${report.nowherePassages} nowhere passages. Missed (informational): ${missed.length}/${report.labelledPassages} labelled passages. Tied: ${plan.questions.length}.`,
    );
    console.log(
      `One by one (not sure, informational): ${oneByOne.length} offers, ${oneByOne.filter((r) => r.right).length} right; on nowhere passages ${new Set(oneByOne.filter((r) => !cases.find((c) => c.id === r.caseId)?.labels.length).map((r) => r.caseId)).size}.`,
    );
    // Echoes' short names (24 November 2026): a short title or a heading found on its own.
    const short = oneByOne.filter((r) =>
      r.evidence.some((e) => (e.kind === "mention" || e.kind === "heading") && e.short),
    );
    for (const [label, rows] of [
      ["short title", short.filter((r) => r.evidence.some((e) => e.kind === "mention" && e.short))],
      ["heading", short.filter((r) => r.evidence.some((e) => e.kind === "heading" && e.short))],
    ] as const)
      console.log(
        `Short names, ${label} (one by one): ${rows.length} offers, ${rows.filter((r) => r.right).length} right.`,
      );
    if (values.small)
      console.log(
        `Small vault: ${report.labelsRemovedBySmall} labels removed with their notes; this is a smoke measurement only.`,
      );
    if (values.work) console.log(`Copy kept at ${dir}`);
    if (output) writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
  } finally {
    writer?.close();
    index?.close();
    if (!values.work) rmSync(dir, { recursive: true, force: true });
  }
}

// Measurement failures never gate a build. Invalid input is clearly reported, also with exit 0.
try {
  main();
} catch (error) {
  console.error(`No measurement: ${error instanceof Error ? error.message : String(error)}`);
}
