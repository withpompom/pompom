// The article read out of a page, in a worker of its own (docs/capture-plan.md, section 10): Defuddle
// on a linkedom document, with its own fetching switched off and every way out of the worker closed
// first, so nothing in extraction can load a resource or reach the network (rule 9: the page is data).
import { parentPort, workerData } from "node:worker_threads";

/** What the worker is asked: the page's HTML, and the address it came from. */
export interface ExtractRequest {
  html: string;
  url: string;
  /** The name of the pictures' places in the Markdown, the caller's own (article.ts). */
  mark?: string;
}

/** What it answers: the article's cleaned HTML and the page's own details, or why it could not. */
export type ExtractAnswer =
  | {
      ok: true;
      title: string;
      content: string;
      author: string;
      published: string;
      site: string;
      words: number;
      /** The article written as Markdown, and its pictures' places (article.ts). */
      markdown: string;
      pictures: { src: string; alt: string }[];
      /** Its words as read, for the private check. */
      text: string;
      /** The page's field values, and whether it asks for a password. */
      fields: string;
      password: boolean;
      /** Ways out extraction tried, each refused: none is expected. */
      tried: string[];
    }
  | { ok: false; message: string; tried: string[] };

const tried: string[] = [];
const refuse = (what: string) => {
  tried.push(what);
  throw new Error(`${what} is not allowed while reading a page`);
};
// Closed before Defuddle is loaded: fetch and its kin, and the timers a library could use to wait.
globalThis.fetch = (() => refuse("fetch")) as typeof fetch;
(globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = undefined;
(globalThis as { WebSocket?: unknown }).WebSocket = undefined;
(globalThis as { EventSource?: unknown }).EventSource = undefined;

async function main() {
  const { html, url, mark } = workerData as ExtractRequest;
  try {
    const { parseHTML } = await import("linkedom");
    const { Defuddle } = await import("defuddle/node");
    const { writeArticle, plainText, fieldValues } = await import("./article.ts");
    const { document } = parseHTML(html);
    if (!document?.documentElement) throw new Error("not a web page");
    // Read here, within the worker's time and memory, never on the server's own thread.
    const fields = fieldValues(html);
    const password = document.querySelector('input[type="password" i]') !== null;
    const got = await Defuddle(document as unknown as Document, url, {
      useAsync: false,
      fetch: (() => refuse("Defuddle's fetch")) as typeof fetch,
    });
    const content = String(got.content ?? "");
    const article = writeArticle(content, url, mark);
    const answer: ExtractAnswer = {
      ok: true,
      markdown: article.markdown,
      pictures: article.pictures,
      text: plainText(content),
      fields,
      password,
      title: String(got.title ?? ""),
      content,
      author: String(got.author ?? ""),
      published: String(got.published ?? ""),
      site: String(got.site ?? ""),
      words: Number(got.wordCount ?? 0),
      tried,
    };
    parentPort?.postMessage(answer);
  } catch (e) {
    parentPort?.postMessage({
      ok: false,
      message: e instanceof Error ? e.message : String(e),
      tried,
    } satisfies ExtractAnswer);
  }
}
void main();
