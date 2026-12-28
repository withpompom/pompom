// The article read out of a page, in a process of its own (docs/capture-plan.md, section 10): Defuddle
// on a linkedom document, with its own fetching switched off and every way out of the process closed
// first, so nothing in extraction can load a resource or reach the network (rule 9: the page is data).
// It reads one request as JSON from its input and writes one answer as a frame on its output
// (pdf/frames.ts), under the PDF processes' guard and sandbox (extract.ts starts it).
import { frame } from "./pdf/frames.ts";

/** What the process is asked: the page's HTML, and the address it came from. */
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
      /** Defuddle's own fetches, each refused: none is expected. Any other way out is refused by the
       * guard and the sandbox, and not listed here. */
      tried: string[];
    }
  | { ok: false; message: string; tried: string[] };

const tried: string[] = [];
const refuse = (what: string) => {
  tried.push(what);
  throw new Error(`${what} is not allowed while reading a page`);
};
// Its output holds the answer only: a word a library logs would be read as a broken frame.
for (const say of ["log", "info", "debug"] as const) console[say] = () => {};

/** The request, once the whole of it has come. */
async function asked(): Promise<ExtractRequest> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as ExtractRequest;
}

async function main(): Promise<ExtractAnswer> {
  try {
    const { html, url, mark } = await asked();
    const { parseHTML } = await import("linkedom");
    const { Defuddle } = await import("defuddle/node");
    const { writeArticle, plainText, fieldValues } = await import("./article.ts");
    const { document } = parseHTML(html);
    if (!document?.documentElement) throw new Error("not a web page");
    // Read here, within this process's time and memory, never on the server's own thread.
    const fields = fieldValues(html);
    const password = document.querySelector('input[type="password" i]') !== null;
    const got = await Defuddle(document as unknown as Document, url, {
      useAsync: false,
      fetch: (() => refuse("Defuddle's fetch")) as typeof fetch,
    });
    const content = String(got.content ?? "");
    const article = writeArticle(content, url, mark);
    return {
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
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e), tried };
  }
}
void main().then((answer) => process.stdout.end(frame(answer), () => process.exit(0)));
