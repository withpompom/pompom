// What held the server's event loop: in a CPU profile (from BENCH_SERVER_PROFILE), each stretch
// of at least <min> ms with no idle sample, when it started, and the functions it spent its time
// in (inclusive, so the caller that started the long piece shows near the top).
// Usage: pnpm exec tsx bench/hold-summary.ts <file.cpuprofile> [min=200] [top=14]
import { readFileSync } from "node:fs";

const file = process.argv[2];
if (!file) throw new Error("usage: hold-summary.ts <file.cpuprofile> [min] [top]");
const min = Number(process.argv[3] ?? 200);
const top = Number(process.argv[4] ?? 14);

interface Node {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number };
  children?: number[];
}
const p = JSON.parse(readFileSync(file, "utf8")) as {
  nodes: Node[];
  samples: number[];
  timeDeltas: number[];
  startTime: number;
};
const byId = new Map(p.nodes.map((n) => [n.id, n]));
const parent = new Map<number, number>();
for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const name = (n: Node) => {
  const f = n.callFrame;
  const at = f.url ? ` ${f.url.replace(/^.*\/(packages|apps|node_modules)\//, "$1/")}:${f.lineNumber + 1}` : "";
  return `${f.functionName || "(anonymous)"}${at}`;
};
const idle = (id: number) => {
  const f = byId.get(id)?.callFrame.functionName;
  return f === "(idle)" || f === "(program)" || f === "(garbage collector)" ? f : "";
};

// Sample i lasts until the next one: its time is timeDeltas[i + 1].
let t = p.startTime;
const at: number[] = [];
for (const d of p.timeDeltas) at.push((t += d));
const stretches: { from: number; to: number }[] = [];
let from = -1;
for (let i = 0; i < p.samples.length; i++) {
  const busy = idle(p.samples[i] as number) !== "(idle)";
  if (busy && from < 0) from = i;
  if ((!busy || i === p.samples.length - 1) && from >= 0) {
    if (((at[i] as number) - (at[from] as number)) / 1000 >= min) stretches.push({ from, to: i });
    from = -1;
  }
}
console.log(`${stretches.length} stretches of ${min} ms or more without an idle moment`);
for (const s of stretches) {
  const ms = ((at[s.to] as number) - (at[s.from] as number)) / 1000;
  const since = ((at[s.from] as number) - p.startTime) / 1e6;
  const inclusive = new Map<string, number>();
  for (let i = s.from; i < s.to; i++) {
    const d = ((at[i + 1] as number) - (at[i] as number)) / 1000;
    const seen = new Set<string>();
    for (let id: number | undefined = p.samples[i]; id !== undefined; id = parent.get(id)) {
      const n = byId.get(id) as Node;
      if (n.callFrame.functionName === "(root)") break;
      const k = name(n);
      if (seen.has(k)) continue;
      seen.add(k);
      inclusive.set(k, (inclusive.get(k) ?? 0) + d);
    }
  }
  console.log(`\n${ms.toFixed(0)} ms, ${since.toFixed(1)} s after the start:`);
  for (const [k, v] of [...inclusive].sort((a, b) => b[1] - a[1]).slice(0, top))
    console.log(`  ${v.toFixed(0).padStart(6)} ms  ${k}`);
}
