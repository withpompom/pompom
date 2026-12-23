// Times columnKinds on the bench's wide table (400 rows), warmed, per column and whole.
import { sourceLines } from "../packages/core/src/tables/transform.ts";
import { columnKinds, readTable, tableCells } from "../packages/core/src/tables/index.ts";
const rows = Number(process.env.ROWS ?? 400);
const head = "| Run | Date | Model | Horizon | Pads | Surface | Result | Notes | Done | Cost | Share |";
const rule = "| --- | --- | --- | ---: | --- | --- | --- | --- | --- | --- | --- |";
const body = Array.from({ length: rows }, (_, i) =>
  `| r-${i} | 2026-09-${String((i % 28) + 1).padStart(2, "0")} | latent-small-v${i % 3} | ${i % 90} | silicone | laminate | ${i % 2 ? "held" : "slipped"} | row ${i} | ${i % 3 ? "[x]" : "[ ]"} | €${i * 7}.${String(i % 100).padStart(2, "0")} | ${i % 101}% |`);
const note = `# T\n\n${[head, rule, ...body].join("\n")}\n\nAfter.\n`;
const doc = Object.assign(sourceLines(note), { toString: () => note });
const t = readTable(doc as never, 3)!;
const time = (f: () => unknown, n = 200) => { for (let i = 0; i < 50; i++) f(); const s = performance.now(); for (let i = 0; i < n; i++) f(); return (performance.now() - s) / n; };
console.log("readTable", time(() => readTable(doc as never, 3)).toFixed(3));
console.log("toString", time(() => doc.toString()).toFixed(3));
const cells = tableCells(doc.toString(), t);
console.log("tableCells", time(() => tableCells(doc.toString(), t)).toFixed(3));
console.log("columnKinds", time(() => columnKinds(cells)).toFixed(3));
const kinds = columnKinds(cells);
for (let c = 0; c < cells.header.length; c++) {
  const one = { ...cells, header: cells.header.map((h, i) => (i === c ? h : h)), body: cells.body.map((r) => [r[c] ?? ""]) };
  one.header = [cells.header[c]!];
  console.log(c, kinds[c]!.kind, time(() => columnKinds(one)).toFixed(3));
}
