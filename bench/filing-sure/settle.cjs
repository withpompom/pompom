// Exact agreements only. Every disagreement, including overlapping sets, goes to Claude.
// Run through pnpm exec node; see README.md. No model calls are made here.
const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");

function readArray(file) {
  const rows = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(rows)) throw new Error(`Expected an array: ${file}`);
  return rows;
}

function keyed(rows, name, labels) {
  const result = new Map();
  for (const row of rows) {
    if (!row || typeof row.id !== "string" || !row.id || result.has(row.id))
      throw new Error(`Missing or duplicate id in ${name}`);
    if (
      labels &&
      (!Array.isArray(row.labels) ||
        row.labels.some(
          (p) =>
            typeof p !== "string" ||
            !p.endsWith(".md") ||
            path.isAbsolute(p) ||
            p.split(/[\\/]/).includes(".."),
        ) ||
        new Set(row.labels).size !== row.labels.length)
    )
      throw new Error(`Invalid labels for ${row.id} in ${name}`);
    result.set(row.id, row);
  }
  return result;
}

function settle(passages, first, second, decisions) {
  const texts = keyed(passages, "to-label", false);
  const a = keyed(first, "labels-1", true);
  const b = keyed(second, "labels-2", true);
  const resolved = keyed(decisions, "settled", true);
  for (const [name, labels] of [
    ["labels-1", a],
    ["labels-2", b],
  ]) {
    if (labels.size !== texts.size || [...texts.keys()].some((id) => !labels.has(id)))
      throw new Error(`${name} must label every passage exactly once`);
  }
  for (const id of resolved.keys())
    if (!texts.has(id)) throw new Error(`Unknown settled id: ${id}`);
  const agreed = [];
  const pending = [];
  const cases = [];
  for (const [id, c] of texts) {
    if (
      typeof c.text !== "string" ||
      !c.text.trim() ||
      !["en", "zh", "mixed"].includes(c.lang) ||
      "labels" in c ||
      "example" in c
    )
      throw new Error(`Invalid blind passage: ${id}`);
    const one = [...a.get(id).labels].sort();
    const two = [...b.get(id).labels].sort();
    let labels;
    if (JSON.stringify(one) === JSON.stringify(two)) {
      if (resolved.has(id)) throw new Error(`Unneeded or stale settlement: ${id}`);
      labels = one;
      agreed.push({ id, labels });
    } else if (resolved.has(id)) {
      const decision = resolved.get(id);
      if (typeof decision.why !== "string" || !decision.why.trim())
        throw new Error(`Settlement needs a reason: ${id}`);
      labels = [...decision.labels].sort();
    } else {
      pending.push({
        id,
        lang: c.lang,
        text: c.text,
        labels1: one,
        labels2: two,
        why1: a.get(id).why ?? "",
        why2: b.get(id).why ?? "",
      });
    }
    if (labels) cases.push({ id, lang: c.lang, text: c.text, labels });
  }
  return { agreed, pending, cases };
}

function main() {
  const { values } = parseArgs({ options: { dir: { type: "string" }, vault: { type: "string" } } });
  const dir = path.resolve(values.dir ?? __dirname);
  // Invalidate any previous set before checking new inputs, so a failed settlement cannot
  // leave yesterday's complete set looking ready for today's measurement.
  fs.writeFileSync(path.join(dir, "cases.json"), "[]\n");
  const vault = path.resolve(
    values.vault ?? path.join(__dirname, "../../fixtures/realistic-vault"),
  );
  const names = fs.readdirSync(dir).sort();
  const readParts = (pattern) =>
    names.filter((n) => pattern.test(n)).flatMap((n) => readArray(path.join(dir, n)));
  const result = settle(
    readParts(/^to-label(?:-[\w-]+)?\.json$/),
    readParts(/^labels-1(?:-[\w-]+)?\.json$/),
    readParts(/^labels-2(?:-[\w-]+)?\.json$/),
    readArray(path.join(dir, "settled.json")),
  );
  for (const row of [...result.cases, ...result.pending]) {
    const labels = row.labels ?? [...row.labels1, ...row.labels2];
    for (const label of labels)
      if (!fs.statSync(path.join(vault, label), { throwIfNoEntry: false })?.isFile())
        throw new Error(`Missing fixture note: ${label}`);
  }
  const save = (name, rows) =>
    fs.writeFileSync(path.join(dir, name), `${JSON.stringify(rows, null, 2)}\n`);
  save("agreed.json", result.agreed);
  save("to-settle.json", result.pending);
  // Never leave an old or partially labelled set looking ready for measurement.
  save("cases.json", result.pending.length ? [] : result.cases);
  console.log(
    `${result.agreed.length} agreements; ${result.pending.length} disagreements waiting; ${result.pending.length ? 0 : result.cases.length} cases ready.`,
  );
}

module.exports = { settle };
if (require.main === module) main();
