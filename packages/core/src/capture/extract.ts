// The article read out of a fetched page (docs/capture-plan.md, section 10): checked to be HTML first
// (a body that is not one once crashed Defuddle), then read in a worker of its own with a time and
// memory limit, which is ended after each page.
import { Worker } from "node:worker_threads";
import { stopPlainWorker, watchLoaded } from "../platform/worker-end.ts";
import type { ExtractAnswer, ExtractRequest } from "./extract-worker.ts";

export type { ExtractAnswer };

/** How long reading one page may take, and how much memory its worker may use. */
const MOST_MS = 20_000;
const MOST_MB = 512;

/** Whether what came back is a web page Pompom reads: by its type and by its first bytes. */
export function isPage(type: string, body: Buffer): boolean {
  if (!/^(text\/html|application\/xhtml\+xml)\b/i.test(type.trim())) return false;
  const head = body.subarray(0, 2048).toString("utf8").trimStart().toLowerCase();
  return (
    head.startsWith("<") && /<(!doctype html|html|head|body|title|meta|div|p|article)\b/.test(head)
  );
}

/** The page's text as UTF-8, from its type's charset or its own meta, else UTF-8. */
export function pageText(type: string, body: Buffer): string {
  const fromType = /charset\s*=\s*"?([\w-]+)/i.exec(type)?.[1];
  const fromMeta = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(
    body.subarray(0, 4096).toString("latin1"),
  )?.[1];
  const charset = (fromType ?? fromMeta ?? "utf-8").toLowerCase();
  try {
    return new TextDecoder(charset === "gb2312" ? "gbk" : charset).decode(body);
  } catch {
    return new TextDecoder("utf-8").decode(body);
  }
}

/** The article in a page, read in a worker that can reach nothing; its answer, or why not. */
export function extract(request: ExtractRequest): Promise<ExtractAnswer> {
  // The worker runs from the same kind of file as this one: .ts in development, .js when built.
  const ext = import.meta.url.endsWith(".ts") ? "ts" : "js";
  const worker = new Worker(new URL(`./extract-worker.${ext}`, import.meta.url), {
    workerData: request,
    resourceLimits: { maxOldGenerationSizeMb: MOST_MB },
  });
  watchLoaded(worker);
  return new Promise<ExtractAnswer>((resolve) => {
    let done = false;
    const finish = (answer: ExtractAnswer) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void stopPlainWorker(worker);
      resolve(answer);
    };
    const timer = setTimeout(
      () => finish({ ok: false, message: "Reading the page took too long", tried: [] }),
      MOST_MS,
    );
    worker.on("message", (m: ExtractAnswer) => finish(m));
    worker.on("error", (e) => finish({ ok: false, message: String(e), tried: [] }));
    worker.on("exit", () =>
      finish({ ok: false, message: "The page could not be read", tried: [] }),
    );
  });
}
