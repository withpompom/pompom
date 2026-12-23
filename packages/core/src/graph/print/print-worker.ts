// The printout made in a worker thread, never on the server's main loop (graph print plan, section
// 6): placing the names and writing the page, and for any route but Pompom's own screen the map laid
// out afresh from the notes the route may see.
import { parentPort, workerData } from "node:worker_threads";
import type { discover } from "../compute.ts";
import type { GInput } from "../types.ts";
import type { PModel } from "./collect.ts";
import type { Printed, PrintOptions } from "./render.ts";

export type PrintRequest = { pompomPrint: true } & (
  | { kind: "page"; model: PModel; options: PrintOptions }
  | { kind: "layout"; input: GInput }
);

export type PrintAnswer =
  | { ok: true; kind: "page"; printed: Printed }
  | {
      ok: true;
      kind: "layout";
      structure: ReturnType<typeof discover>;
      places: Map<string, { x: number; y: number }>;
    }
  | { ok: false; message: string };

// Each kind loads only what it needs: laying out the map (graphology and its layouts) took about
// 650 ms to load and the page's writing about 120 ms, and a worker starts afresh every request, so a
// page loaded both for nothing (bench, 11 November 2026).
async function answerOf(req: PrintRequest): Promise<PrintAnswer> {
  try {
    if (req.kind === "page") {
      const { printPage } = await import("./render.ts");
      return { ok: true, kind: "page", printed: printPage(req.model, req.options) };
    }
    const { layoutAfresh } = await import("./afresh.ts");
    return { ok: true, kind: "layout", ...layoutAfresh(req.input) };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

if (parentPort && (workerData as { pompomPrint?: unknown } | null)?.pompomPrint === true) {
  const port = parentPort;
  void answerOf(workerData as PrintRequest).then((answer) => port.postMessage(answer));
}
