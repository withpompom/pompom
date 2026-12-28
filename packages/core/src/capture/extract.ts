// The article read out of a fetched page (docs/capture-plan.md, section 10): checked to be HTML first
// (a body that is not one once crashed Defuddle), then read in a process of its own with a time and
// memory limit, which ends after each page. A process and not a worker thread: a hostile page of a
// megabyte could take a worker past its memory limit in a way V8 answers by ending the whole process,
// the server with it (25 December 2026).
import { realpathSync } from "node:fs";
import { dirname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isBundle } from "../platform/shipped.ts";
import type { ExtractAnswer, ExtractRequest } from "./extract-worker.ts";

export type { ExtractAnswer };

/** How long reading one page may take, and how much memory its process may use: the
 * page's own objects, and everything together. */
const MOST_MS = 20_000;
const MOST_MB = 512;
const MOST_RSS = 1024 * 1024 * 1024;
/** The longest answer taken: the article three times over (cleaned, as Markdown, as words). */
const MOST_ANSWER = 64 * 1024 * 1024;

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

/**
 * Where the page library's own code is, for a process that may read nothing else: in the bundle it
 * is inside the script itself; from source, the whole folder of installed packages.
 */
function libraryFolders(): string[] {
  if (isBundle) return [];
  const folders = ["linkedom", "defuddle/node"].map((name) => {
    const file = realpathSync(fileURLToPath(import.meta.resolve(name)));
    const at = `${sep}node_modules${sep}`;
    return file.includes(at) ? file.slice(0, file.indexOf(at) + at.length - 1) : dirname(file);
  });
  return [...new Set(folders)];
}

/** The process's answer, each part of it of its kind, since that process read an untrusted page. */
function answerFrom(f: Record<string, unknown>): ExtractAnswer | undefined {
  const words = (v: unknown): v is string => typeof v === "string";
  const all = (v: unknown, is: (x: unknown) => boolean) => Array.isArray(v) && v.every(is);
  if (!all(f.tried, words)) return undefined;
  if (f.ok === false) return words(f.message) ? (f as ExtractAnswer) : undefined;
  const texts = [f.title, f.content, f.author, f.published, f.site, f.markdown, f.text, f.fields];
  const good =
    f.ok === true &&
    all(texts, words) &&
    Number.isFinite(f.words) &&
    typeof f.password === "boolean" &&
    all(f.pictures, (p) => {
      const { src, alt } = (p ?? {}) as Record<string, unknown>;
      return words(src) && words(alt);
    });
  return good ? (f as ExtractAnswer) : undefined;
}

/** The article in a page, read in a process that can reach nothing; its answer, or why not. */
export async function extract(request: ExtractRequest): Promise<ExtractAnswer> {
  // Loaded only here: the checker's worker and a link's title take this file for `pageText` alone.
  const { cpuFor, launchWalled, run } = await import("./pdf/pdf-reader.ts");
  // The process runs from the same kind of file as this one: .ts in development, .js when built.
  const ext = import.meta.url.endsWith(".ts") ? "ts" : "js";
  const script = fileURLToPath(new URL(`./extract-worker.${ext}`, import.meta.url));
  let answer: ExtractAnswer | undefined;
  const until = Date.now() + MOST_MS;
  const ended = await run(
    launchWalled(script, {
      reads: libraryFolders(),
      args: [],
      heapMb: MOST_MB,
      cpuSeconds: cpuFor(MOST_MS),
    }),
    {
      input: Buffer.from(JSON.stringify(request)),
      frameBytes: MOST_ANSWER,
      totalBytes: MOST_ANSWER,
      deadline: () => until,
      onFrame: (f) => {
        answer ??= answerFrom(f);
      },
      rssBytes: MOST_RSS,
    },
  );
  if (ended === "end" && answer) return answer;
  const message =
    ended === "time" ? "Reading the page took too long" : "The page could not be read";
  return { ok: false, message, tried: [] };
}
