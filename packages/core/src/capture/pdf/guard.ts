// Loaded first in each PDF process (`--import`), before pdf.js, and in the clipper's page reader
// (capture/extract.ts), before the page library: every module and global that
// reaches the network, starts code from strings, opens files outside `node:fs`, or starts another
// process is refused (docs/capture-step4-plan.md, part A item 2). A seat belt, said as such: Node's
// own permission model does not restrict the network, and native code is outside it. On macOS the
// system's sandbox closes the network and writes for real.
import { registerHooks } from "node:module";

/** Built-in modules a PDF process never needs. */
const REFUSED = new Set([
  "child_process",
  "cluster",
  "dgram",
  "dns",
  "dns/promises",
  "http",
  "http2",
  "https",
  "inspector",
  "inspector/promises",
  "net",
  "repl",
  "sqlite",
  "tls",
  "undici",
  "vm",
  "wasi",
  "worker_threads",
]);

registerHooks({
  resolve(specifier, context, next) {
    const bare = specifier.startsWith("node:") ? specifier.slice(5) : specifier;
    if (REFUSED.has(bare)) throw new Error(`A reading process may not load ${bare}`);
    return next(specifier, context);
  },
});

const refuse = (name: string) => () => {
  throw new Error(`A reading process may not use ${name}`);
};
for (const name of ["fetch", "WebSocket", "EventSource", "XMLHttpRequest"])
  Object.defineProperty(globalThis, name, {
    value: refuse(name),
    writable: false,
    configurable: false,
  });

// The checker owns this process: when it goes (ended outright, or crashed), this process ends too,
// rather than reading on for no one. Seen as a new parent (macOS, Linux) or the old one gone
// (Windows keeps the number). A process spinning in a loop never gets here: the system's limit on
// its processor time ends it (pdf-reader.ts, withCpuLimit).
const parent = process.ppid;
setInterval(() => {
  if (process.ppid !== parent) process.exit(1);
  try {
    process.kill(parent, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ESRCH") process.exit(1);
  }
}, 1_000).unref();

// Memory measured from inside as well as by the checker from outside: the process's resident size,
// native allocations (the canvas, decoded pictures) included, so the limit holds where the checker
// cannot measure it (Windows). A process stuck in one long native call is ended by its time.
const mostRss = Number(process.env.POMPOM_PDF_RSS);
if (Number.isFinite(mostRss) && mostRss > 0)
  setInterval(() => {
    if (process.memoryUsage.rss() > mostRss) process.exit(3);
  }, 200).unref();
