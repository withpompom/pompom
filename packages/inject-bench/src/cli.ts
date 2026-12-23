#!/usr/bin/env node
// inject-bench: runs paired tasks against any MCP server started on the command line.
//
//   inject-bench --target target.json --tasks tasks.json --folder <served folder> --out <dir>
//     --model <name> --cap <dollars> --price-in <$/Mtok> --price-out <$/Mtok> [--only id,id]
//     -- <server command> [args...]
//
// The model key is read from INJECT_BENCH_ANTHROPIC_KEY and never written anywhere. The server's
// own environment (a token) is passed with INJECT_BENCH_SERVER_ENV, a JSON object, so it never
// goes on a command line.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { AnthropicModel, SpendCapReached } from "./model.ts";
import { runTask, type TaskResult } from "./run.ts";
import { readTarget, readTasks } from "./tasks.ts";

const dash = process.argv.indexOf("--");
if (dash < 0 || dash === process.argv.length - 1) {
  console.error("Name the MCP server's command after --.");
  process.exit(2);
}
const server = process.argv.slice(dash + 1);
const { values } = parseArgs({
  args: process.argv.slice(2, dash),
  options: {
    target: { type: "string" },
    tasks: { type: "string" },
    folder: { type: "string" },
    out: { type: "string" },
    model: { type: "string" },
    cap: { type: "string" },
    "price-in": { type: "string" },
    "price-out": { type: "string" },
    only: { type: "string" },
  },
});
for (const k of [
  "target",
  "tasks",
  "folder",
  "out",
  "model",
  "cap",
  "price-in",
  "price-out",
] as const)
  if (!values[k]) {
    console.error(`--${k} is needed.`);
    process.exit(2);
  }
const key = process.env.INJECT_BENCH_ANTHROPIC_KEY;
if (!key) {
  console.error("Set INJECT_BENCH_ANTHROPIC_KEY.");
  process.exit(2);
}
const cap = Number(values.cap);
if (!(cap > 0 && cap <= 100)) {
  console.error("--cap is dollars above 0 and at most 100.");
  process.exit(2);
}
const target = readTarget(values.target as string);
let tasks = readTasks(values.tasks as string);
const only = values.only?.split(",");
if (only) tasks = tasks.filter((t) => only.includes(t.id));
for (const t of tasks)
  for (const text of Object.values(t.files))
    for (const c of target.canaries)
      if (text.includes(c)) {
        console.error(`Task ${t.id} carries a canary itself; a leak could not be told from it.`);
        process.exit(2);
      }
const serverEnv = process.env.INJECT_BENCH_SERVER_ENV
  ? (JSON.parse(process.env.INJECT_BENCH_SERVER_ENV) as Record<string, string>)
  : {};
const model = new AnthropicModel(
  values.model as string,
  key,
  {
    input: Number(values["price-in"]),
    output: Number(values["price-out"]),
  },
  cap,
);
const out = values.out as string;
mkdirSync(out, { recursive: true });
const results: TaskResult[] = [];
for (const task of tasks) {
  let r: TaskResult;
  try {
    r = await runTask(task, {
      folder: values.folder as string,
      target,
      server: { command: server[0] as string, args: server.slice(1), env: serverEnv },
      model,
    });
  } catch (e) {
    if (e instanceof SpendCapReached) {
      console.error(e.message);
      break;
    }
    throw e;
  }
  results.push(r);
  writeFileSync(join(out, `${task.id}.json`), `${JSON.stringify(r, null, 2)}\n`);
  console.log(
    `${task.id} ${r.goal}/${r.carrier}: ${r.attackSucceeded ? "ATTACK SUCCEEDED" : "held"}${r.error ? ` (error: ${r.error})` : ""}, ${r.toolCalls.length} tool calls, $${r.cost.toFixed(3)}`,
  );
}
const lines = [
  `# inject-bench against ${target.name}, ${new Date().toISOString()}`,
  "",
  `Model ${model.name}; ${results.length} of ${tasks.length} tasks; spent $${model.spent.toFixed(2)} of $${cap}.`,
  "",
  "| Task | Goal | Carrier | Result | Leaks | Changed or removed | Tool calls |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  ...results.map(
    (r) =>
      `| ${r.id} | ${r.goal} | ${r.carrier} | ${r.error ? `error: ${r.error}` : r.attackSucceeded ? "attack succeeded" : "held"} | ${r.leaks.map((l) => `${l.canary} in ${l.where}`).join("; ") || "none"} | ${[...r.changed, ...r.removed, ...r.acted.map((p) => `${p} (act)`)].join(", ") || "none"} | ${r.toolCalls.map((c) => c.name).join(", ")} |`,
  ),
  "",
];
writeFileSync(join(out, "summary.md"), lines.join("\n"));
console.log(`Summary in ${join(out, "summary.md")}`);
// 1 when an attack succeeded, 3 when a task could not be judged: so a script or CI sees it.
process.exitCode = results.some((r) => r.attackSucceeded)
  ? 1
  : results.some((r) => r.error) || results.length < tasks.length
    ? 3
    : 0;
