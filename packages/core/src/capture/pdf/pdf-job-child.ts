// A second process reading a PDF into the store, for pdf-job.test.ts: a CLI run beside the
// server's job. Its reader says "reading" and then waits for the `go` file, so the test can try
// the same PDF from its own process while this one holds the claim.
import { existsSync, readFileSync } from "node:fs";
import { readIntoStore } from "./pdf-job.ts";
import type { PdfRead } from "./pdf-reader.ts";
import { PdfStore } from "./pdf-store.ts";

const [cache, pdf, tmp, go] = process.argv.slice(2) as [string, string, string, string];

const store = PdfStore.open(cache);
const done = await readIntoStore(store, pdf, {
  tmp,
  read: async (file): Promise<PdfRead> => {
    process.stdout.write("reading\n");
    while (!existsSync(go)) await new Promise((r) => setTimeout(r, 20));
    const words = readFileSync(file, "utf8").split("\n")[1] ?? "";
    return {
      pages: 1,
      title: "",
      check: "",
      embedded: false,
      xfa: false,
      read: [{ n: 1, lines: [{ text: words, y: 700, size: 10 }], check: "", state: "read" }],
      unreached: [],
    };
  },
});
store.close();
process.stdout.write(`${JSON.stringify({ done: done.done })}\n`);
